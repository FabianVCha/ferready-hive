import { randomUUID } from "node:crypto";
import type { Knex } from "@medusajs/framework/mikro-orm/knex";
import { ATTEMPTS, type PaymentAttempt } from "./attempts";
import type { DeliveryClaim, FinishCheck, FinishResult, InboxRepository, Outcome } from "./reconciliation";

const INBOX = "mercadopago_webhook_inbox";
const MAX_RETRIES = 6;

export async function recordDelivery(db: Knex, deliveryId: string, providerOrderId: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Webhook inbox timed out")), 6_000);
    });
    // A single autocommitted insert. A conflict on the signed delivery identity
    // does not update the original order ID, receipt time, or processing state.
    const write = db(INBOX)
      .insert({ delivery_id: deliveryId, provider_order_id: providerOrderId })
      .onConflict("delivery_id").ignore().returning("delivery_id");
    const [inserted] = await Promise.race([write, deadline]);
    return Boolean(inserted);
  } finally {
    clearTimeout(timer);
  }
}

export function reconciliationInbox(db: Knex): InboxRepository {
  return {
    claim: () => db.transaction(async trx => {
      const due = await trx<DeliveryClaim>(INBOX).select("delivery_id", "provider_order_id", "retry_count")
        .whereNull("processed_at").where("next_attempt_at", "<=", trx.fn.now())
        .orderBy(["next_attempt_at", "received_at", "delivery_id"]).forUpdate().skipLocked().first();
      if (!due) return null;
      const lease_id = randomUUID();
      await trx(INBOX).where({ delivery_id: due.delivery_id }).update({ lease_id, next_attempt_at: trx.raw("clock_timestamp() + interval '30 seconds'") });
      return { ...due, lease_id };
    }),
    finish: (claim, check) => finishCheck(db, claim, check),
  };
}

export function planAttemptWrite(attempt: Pick<PaymentAttempt, "state" | "provider_payment_id">,
  result: Extract<Outcome, { state: string }>): { code: FinishResult["code"]; write: boolean } {
  if (attempt.state === "approved") {
    if (result.state !== "approved") return { code: result.code, write: false };
    return { code: attempt.provider_payment_id === result.paymentId ? "already_approved" : "payment_identity_conflict", write: false };
  }
  if (attempt.state === "rejected") return { code: result.state === "approved" ? "terminal_conflict" : result.code, write: false };
  return { code: result.code, write: true };
}

export function planReceiptWrite(result: Outcome, previousRetries: number): Omit<FinishResult, "code"> {
  if (!("retry" in result) || !result.retry) return { disposition: "done", retries: previousRetries };
  const retries = previousRetries + 1;
  return { disposition: retries >= MAX_RETRIES ? "exhausted" : "retry", retries };
}

async function finishCheck(db: Knex, claim: DeliveryClaim, check: FinishCheck): Promise<FinishResult | null> {
  return db.transaction(async trx => {
    const receipt = trx(INBOX).where({ delivery_id: claim.delivery_id, lease_id: claim.lease_id }).whereNull("processed_at");
    // The fencing token and a short row lock cover both the attempt mutation and receipt acknowledgement.
    const held = await receipt.clone().whereRaw("next_attempt_at > clock_timestamp()").select<{ retry_count: number }[]>("retry_count").forUpdate().first();
    if (!held) return null;
    const find = (filter: Partial<PaymentAttempt>) => trx<PaymentAttempt>(ATTEMPTS).where(filter).forUpdate().first();
    const attempt = "evaluate" in check
      ? (await find({ provider_order_id: check.id })) ?? (await find({ external_reference: check.reference })) ?? null
      : null;
    const result = "evaluate" in check ? check.evaluate(attempt) : check.outcome;
    let code: FinishResult["code"] = result.code;
    if (attempt && "state" in result) {
      const transition = planAttemptWrite(attempt, result);
      code = transition.code;
      const attemptQuery = (tx: Knex) => tx<PaymentAttempt>(ATTEMPTS).where({ external_reference: attempt.external_reference });
      if (transition.write) {
        const state = { state: result.state, state_code: result.code };
        if (result.state === "approved") {
          // A different order racing for the same payment ID loses the unique constraint, not its inbox acknowledgement.
          try {
            await trx.transaction(async savepoint => {
              await attemptQuery(savepoint).update({ ...state, provider_payment_id: result.paymentId, approved_at: savepoint.fn.now() });
            });
          } catch (error) {
            if (!(error && typeof error === "object" && "constraint" in error && error.constraint === "mercadopago_attempt_payment_unique" &&
                "code" in error && error.code === "23505")) throw error;
            code = "payment_identity_conflict";
          }
        } else await attemptQuery(trx).update(state);
      }
    }

    const { disposition, retries } = planReceiptWrite(result, held.retry_count);
    if (disposition === "retry") {
      const backoff = 60 * 2 ** (retries - 1) + Math.floor(Math.random() * 16);
      const seconds = Math.max(backoff, "retryAfterSeconds" in result ? result.retryAfterSeconds ?? 0 : 0);
      await receipt.update({ last_code: code, lease_id: null, retry_count: retries,
        next_attempt_at: trx.raw("clock_timestamp() + ?::integer * interval '1 second'", [seconds]) });
    } else await receipt.update({ last_code: code, lease_id: null, retry_count: retries, exhausted: disposition === "exhausted", processed_at: trx.fn.now() });
    return { code, disposition, retries };
  });
}
