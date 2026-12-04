import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import { createHash, randomUUID } from "node:crypto";
import { sandboxConfig, CheckoutError } from "../../modules/checkout-test/config";
import { parseInput } from "../../modules/checkout-test/input";
import { repository, Attempt } from "../../modules/checkout-test/repository";
import { commerce } from "../../workflows/checkout-test/commerce";
import { MercadoPagoClient, verifySignature } from "../../modules/mercadopago/client";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
function owner(req: MedusaRequest) {
  const token = req.headers["x-checkout-test-token"];
  if (typeof token !== "string" || !/^(?:[a-f0-9]{64}|[A-Za-z0-9_-]{43})$/.test(token)) {
    throw new CheckoutError("unauthorized", 401, "A separate guest token is required.");
  }
  return hash(token);
}
function view(attempt: Attempt, start = false) {
  return { environment: "test", currency_code: "cop", checkout_id: attempt.id, status: attempt.status,
    summary: attempt.summary || null, ...(start ? { redirect_url: attempt.redirect_url || null } : {}), receipt: attempt.receipt || null };
}
export function endpoint(handler: (req: MedusaRequest) => Promise<unknown>) {
  return async (req: MedusaRequest, res: MedusaResponse) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      sandboxConfig();
      res.json(await handler(req));
    } catch (error) {
      const known = error instanceof CheckoutError ? error : new CheckoutError("unavailable", 503, "Sandbox checkout is unavailable.", true);
      res.status(known.status).json({ error: { code: known.code, message: known.message, retryable: known.retryable } });
    }
  };
}
export const catalog = endpoint(async req => {
  await new MercadoPagoClient().verifySeller();
  const result = await commerce(req.scope).catalog();
  return { environment: "test", currency_code: "cop", ...result };
});
export const start = endpoint(async req => {
  const ownerHash = owner(req);
  const key = req.headers["idempotency-key"];
  if (typeof key !== "string" || !/^[\w-]{8,128}$/.test(key)) throw new CheckoutError("invalid_input", 400, "A valid Idempotency-Key is required.");
  const input = parseInput(req.body);
  await new MercadoPagoClient().verifySeller();
  const native = commerce(req.scope);
  const store = repository(req.scope);
  const payloadHash = hash(JSON.stringify(input));
  const keyHash = hash(key);
  // Narrow read-only lookup: claim would persist a row even for rejected stock.
  // Scope both hashes so another guest's key never acts as an owned replay.
  const db = req.scope.resolve(ContainerRegistrationKeys.PG_CONNECTION);
  let attempt = await db<Attempt>("checkout_test_attempt").where({ owner_hash: ownerHash, key_hash: keyHash }).first();
  if (!attempt) {
    const available = await native.catalog();
    if (!available.delivery_options.some(option => option.id === input.delivery_option_id)) {
      throw new CheckoutError("invalid_input", 400, "Unknown sandbox delivery option.");
    }
    const selected = available.items.find(item => item.sku === input.items[0].sku);
    if (!selected || !Number.isSafeInteger(selected.available_quantity) || selected.available_quantity < 0 ||
        input.items[0].quantity > Math.min(10, selected.initial_stock, selected.available_quantity)) {
      throw new CheckoutError("invalid_input", 400, "Requested sandbox quantity is unavailable.");
    }
    // Native cart inventory validation remains authoritative if stock races this
    // preflight. A competing same-key claim is still resolved by DB uniqueness.
    attempt = await store.claim({ id: `ct_${randomUUID()}`, owner_hash: ownerHash, key_hash: keyHash,
      payload_hash: payloadHash, status: "processing", preference_sent: false });
  }
  if (attempt.payload_hash !== payloadHash) throw new CheckoutError("key_conflict", 409, "Idempotency key was used with different input.");
  const attemptId = attempt.id;
  return store.locked(attemptId, async () => {
    const current = (await store.get(attemptId))!;
    if (current.redirect_url) return view(current, true);
    if (current.preference_sent) throw new CheckoutError("in_progress", 409, "Preference outcome is unresolved; do not create another payment.", false);
    if (!current.cart_id) {
      const cart = await native.createCart(input);
      Object.assign(current, cart);
      await store.save(current.id, cart);
    }
    // This marker commits BEFORE a non-idempotent remote POST, including when
    // the process dies or native session creation later compensates.
    await store.save(current.id, { preference_sent: true });
    const session = await native.createSession(current);
    Object.assign(current, session, { status: "pending" });
    await store.save(current.id, { ...session, status: "pending" });
    return view(current, true);
  });
});

const states: Record<string, string> = { approved: "paid", pending: "pending", in_process: "processing",
  authorized: "processing", rejected: "failed", cancelled: "cancelled", refunded: "refunded",
  charged_back: "disputed", in_mediation: "disputed" };

async function reconcile(req: MedusaRequest, id: string) {
  const client = new MercadoPagoClient();
  const initial = await client.getPayment(id);
  const store = repository(req.scope);
  const initialAttempt = await store.get(initial.external_reference);
  if (!initialAttempt) throw new CheckoutError("not_found", 404, "Sandbox checkout not found.");
  return store.locked(initialAttempt.id, async () => {
    const attempt = (await store.get(initialAttempt.id))!;
    // Fetch INSIDE the serialization boundary too: delayed/reordered webhooks
    // never overwrite newer truth using the event body or a stale lookup.
    const payment = client.verifyPayment(await client.getPayment(id), {
      checkout_id: attempt.id, amount_minor: attempt.summary!.total, currency_code: "cop",
    });
    const approvedId = attempt.approved_payment_id || (attempt.receipt ? attempt.payment_id : undefined);
    if (attempt.payment_id && attempt.payment_id !== id) {
      // A rejected hosted-checkout attempt may be followed by a new payment. Once
      // approval enters native completion, that binding cannot be replaced.
      if (approvedId) {
        if (payment.status === 'approved') throw new CheckoutError('invalid', 400, 'Checkout already has an approved payment.');
        return view(attempt);
      }
      if (!(attempt.status === 'failed' && payment.status === 'approved' && !attempt.receipt)) {
        throw new CheckoutError('invalid', 400, 'Checkout is associated with another payment.');
      }
    }
    if (!attempt.session_id || !attempt.cart_id) throw new CheckoutError("unavailable", 503, "Native payment session requires operator reconciliation.");
    let status = states[payment.status] || "processing";
    if ((approvedId || ["paid", "refunded", "disputed"].includes(attempt.status)) && ["pending", "processing", "failed", "cancelled"].includes(status)) {
      return view(attempt);
    }
    let receipt = attempt.receipt;
    if (payment.status === "approved" && !receipt) {
      await store.save(attempt.id, { payment_id: id, approved_payment_id: id, status: "processing" });
      receipt = await commerce(req.scope).complete({ ...attempt, payment_id: id, approved_payment_id: id }, id);
    }
    if (status === "paid" && !receipt) status = "processing";
    await store.save(attempt.id, { payment_id: id, status, ...(receipt ? { receipt } : {}) });
    return view({ ...attempt, payment_id: id, status, receipt });
  });
}

export const status = endpoint(async req => {
  const ownerHash = owner(req);
  const attempt = await repository(req.scope).get(req.params.checkout_id);
  if (!attempt || attempt.owner_hash !== ownerHash) throw new CheckoutError("not_found", 404, "Sandbox checkout not found.");
  // Browser return values are intentionally ignored. Only a previously verified
  // payment ID may trigger recovery of interrupted native completion.
  if (attempt.payment_id) return reconcile(req, attempt.payment_id);
  return view(attempt);
});
export const notifications = endpoint(async req => {
  const id = req.query["data.id"];
  const requestId = req.headers["x-request-id"];
  const signature = req.headers["x-signature"];
  if (typeof id !== "string" || typeof requestId !== "string" || typeof signature !== "string") {
    throw new CheckoutError("invalid_signature", 401, "Invalid notification signature.");
  }
  verifySignature(id, requestId, signature);
  const body = req.body as { type?: unknown; data?: { id?: unknown } };
  if (body?.type !== "payment" || String(body.data?.id) !== id) throw new CheckoutError("invalid", 400, "Invalid payment notification.");
  await reconcile(req, id);
  return { received: true };
});
