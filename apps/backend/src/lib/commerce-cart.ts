import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Knex } from "@medusajs/framework/mikro-orm/knex";
import type { MedusaContainer } from "@medusajs/framework/types";
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils";
import { z } from "@medusajs/framework/zod";
import { createCartWorkflow } from "@medusajs/medusa/core-flows";
import { commerceReference } from "./approved-commerce-references";
import { CommerceQuoteError, positiveCopMinor, quoteCommerce, referenceSelection, referenceSelectionShape } from "./commerce-quote";

const TABLE = "commerce_cart_access";
const MARKER = "ferready_commerce_guest";
const CLAIM_MARKER = "ferready_commerce_claim";
const READY_MARKER = "ferready_commerce_ready";
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const money = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const expectedQuote = z.strictObject({
  items_amount_minor: money,
  items: z.array(z.strictObject({
    reference: commerceReference,
    quantity: z.number().int().min(1).max(100),
    unit_amount_minor: money,
    is_tax_inclusive: z.boolean(),
  })).min(1).max(20),
}).refine(({ items }) => new Set(items.map(({ reference }) => reference)).size === items.length);
export const cartSelection = z.strictObject({
  ...referenceSelectionShape,
  expected_quote: expectedQuote.optional(),
}).refine(({ items }) => new Set(items.map(({ reference }) => reference)).size === items.length);
type ExpectedQuote = z.infer<typeof expectedQuote>;
type CartSelection = z.infer<typeof referenceSelection>;
const selectionHash = ({ region_id, items }: CartSelection) => hash(JSON.stringify({ region_id, items }));

function quoteHash(quote: ExpectedQuote) {
  return hash(JSON.stringify({
    items_amount_minor: quote.items_amount_minor,
    items: [...quote.items].sort((left, right) => left.reference.localeCompare(right.reference))
      .map(({ reference, quantity, unit_amount_minor, is_tax_inclusive }) =>
        ({ reference, quantity, unit_amount_minor, is_tax_inclusive })),
  }));
}

type Access = {
  id: string;
  owner_hash: string;
  sales_channel_id: string;
  key_hash: string;
  input_hash: string;
  native_cart_id: string | null;
  expected_quote_hash: string | null;
  recovery_token: string | null;
};

function database(scope: MedusaContainer) {
  return scope.resolve<Knex>(ContainerRegistrationKeys.PG_CONNECTION);
}

function commerceCartAccess(scope: MedusaContainer) {
  return database(scope)<Access>(TABLE);
}

export async function nativeCommerceCart(scope: MedusaContainer, id: string) {
  const query = scope.resolve(ContainerRegistrationKeys.QUERY);
  const { data: [cart] } = await query.graph({
    entity: "cart", fields: ["id", "metadata"], filters: { id },
  });
  return cart?.metadata?.[MARKER] === true;
}

function cartChanged() {
  return new CommerceQuoteError(409, "cart_changed", "The native cart no longer matches the current commercial selection.");
}

function quoteChanged() {
  return new CommerceQuoteError(409, "quote_changed", "The price or tax treatment differs from the confirmed quote.");
}

function matchesConfirmation(quote: Awaited<ReturnType<typeof quoteCommerce>>, expected: string | null) {
  if (expected === null) return true;
  const snapshot = expectedQuote.safeParse({
    items_amount_minor: quote.items_amount_minor,
    items: quote.items.map(({ reference, quantity, unit_amount_minor, is_tax_inclusive }) =>
      ({ reference, quantity, unit_amount_minor, is_tax_inclusive })),
  });
  return snapshot.success && quoteHash(snapshot.data) === expected;
}

function unresolved() {
  return new CommerceQuoteError(409, "cart_unresolved", "No completed native cart could be verified for this key.");
}

function reconciliationRequired() {
  return new CommerceQuoteError(409, "cart_reconciliation_required", "The cart operation requires reconciliation.");
}

async function cartView(scope: MedusaContainer, access: Access, nativeId: string, confirming = false) {
  const query = scope.resolve(ContainerRegistrationKeys.QUERY);
  const { data: [cart] } = await query.graph({
    entity: "cart",
    fields: ["id", "metadata", "currency_code", "region_id", "sales_channel_id", "completed_at",
      "items.variant_id", "items.variant_sku", "items.quantity", "items.raw_unit_price", "items.is_tax_inclusive"],
    filters: { id: nativeId },
  });
  if (!cart || cart.completed_at || cart.metadata?.[MARKER] !== true ||
      (access.recovery_token && (cart.metadata[CLAIM_MARKER] !== access.recovery_token || cart.metadata[READY_MARKER] !== true)) ||
      cart.currency_code !== "cop" || cart.sales_channel_id !== access.sales_channel_id) {
    throw cartChanged();
  }

  const lines = (cart.items ?? []).filter((line) => line != null)
    .sort((left, right) => String(left.variant_sku).localeCompare(String(right.variant_sku)));
  const input = referenceSelection.safeParse({
    region_id: cart.region_id,
    items: lines.map((line) => ({ reference: line.variant_sku, quantity: line.quantity })),
  });
  if (!input.success || selectionHash(input.data) !== access.input_hash) throw cartChanged();
  const quote = await quoteCommerce(scope, access.sales_channel_id, input.data);
  if (!matchesConfirmation(quote, access.expected_quote_hash)) throw confirming ? quoteChanged() : cartChanged();
  if (!quote.items.every((item, index) => {
    const line = lines[index];
    return item.variant_id === line.variant_id &&
      item.unit_amount_minor === positiveCopMinor(line.raw_unit_price?.value) &&
      item.is_tax_inclusive === line.is_tax_inclusive;
  })) throw confirming && access.expected_quote_hash ? quoteChanged() : cartChanged();
  return { cart_id: access.id, ...quote };
}

async function attachNativeCart(scope: MedusaContainer, access: Access, nativeId: string, confirming: boolean) {
  const view = await cartView(scope, access, nativeId, confirming);
  const identity = { id: access.id, owner_hash: access.owner_hash, sales_channel_id: access.sales_channel_id };
  const updated = await commerceCartAccess(scope).where(identity).whereNull("native_cart_id").update({ native_cart_id: nativeId });
  if (!updated && !(await commerceCartAccess(scope).where({ ...identity, native_cart_id: nativeId }).first("id"))) {
    throw reconciliationRequired();
  }
  return view;
}

async function ownedCartView(scope: MedusaContainer, access: Access, confirming = false) {
  if (access.native_cart_id) return cartView(scope, access, access.native_cart_id, confirming);
  if (!access.recovery_token) throw reconciliationRequired();
  // Query does not filter JSON metadata. The private token is independent of
  // the public cart ID; proof of workflow completion is recorded separately.
  const matches = await database(scope)<{ id: string; sales_channel_id: string; metadata: Record<string, unknown> }>("cart")
    .select("id", "sales_channel_id", "metadata").whereNull("deleted_at")
    .whereRaw("metadata->>?::text = ?", [CLAIM_MARKER, access.recovery_token]).limit(2);
  if (!matches.length) throw unresolved();
  const [native] = matches;
  if (matches.length !== 1 || native.sales_channel_id !== access.sales_channel_id || native.metadata[MARKER] !== true) {
    throw reconciliationRequired();
  }
  if (native.metadata[READY_MARKER] !== true) throw unresolved();
  return attachNativeCart(scope, access, native.id, confirming);
}

export async function readCommerceCart(scope: MedusaContainer, channelId: string, token: string, id: string) {
  const access = await commerceCartAccess(scope).where({
    id, owner_hash: hash(token), sales_channel_id: channelId,
  }).first();
  if (!access) throw new CommerceQuoteError(404, "cart_not_found", "The guest cart was not found.");
  return ownedCartView(scope, access);
}

export async function createCommerceCart(scope: MedusaContainer, channelId: string, token: string, key: string,
  input: z.infer<typeof cartSelection>) {
  const items = [...input.items].sort((left, right) => left.reference.localeCompare(right.reference));
  const identity = { owner_hash: hash(token), sales_channel_id: channelId, key_hash: hash(key) };
  const inputHash = selectionHash({ region_id: input.region_id, items });
  const expectedHash = input.expected_quote ? quoteHash(input.expected_quote) : null;
  const replay = (access: Access) => {
    if (inputHash !== access.input_hash || expectedHash !== access.expected_quote_hash) {
      throw new CommerceQuoteError(409, "idempotency_conflict", "This idempotency key was used for different cart input.");
    }
    return ownedCartView(scope, access, true);
  };
  const existing = await commerceCartAccess(scope).where(identity).first();
  if (existing) return replay(existing);

  const quote = await quoteCommerce(scope, channelId, { region_id: input.region_id, items });
  if (!matchesConfirmation(quote, expectedHash)) throw quoteChanged();
  const recoveryToken = randomBytes(32).toString("hex");
  const [claimed] = await commerceCartAccess(scope).insert({
    id: `gc_${randomUUID()}`, ...identity, input_hash: inputHash, native_cart_id: null,
    expected_quote_hash: expectedHash, recovery_token: recoveryToken,
  }).onConflict(["owner_hash", "sales_channel_id", "key_hash"]).ignore().returning("*");
  if (!claimed) {
    const winner = await commerceCartAccess(scope).where(identity).first();
    if (!winner) throw new CommerceQuoteError(503, "cart_unavailable", "The guest cart is temporarily unavailable.");
    return replay(winner);
  }

  const { result } = await createCartWorkflow(scope).run({
    input: {
      region_id: quote.region_id, sales_channel_id: channelId, currency_code: "cop",
      items: quote.items.map(({ variant_id, quantity }) => ({ variant_id, quantity })),
      metadata: { [MARKER]: true, [CLAIM_MARKER]: recoveryToken },
    },
  });
  // A native cart row can exist before its workflow has finished. Record proof
  // after a successful return so recovery cannot attach a partial cart.
  await scope.resolve(Modules.CART).updateCarts(result.id, { metadata: { [READY_MARKER]: true } });
  return attachNativeCart(scope, claimed, result.id, true);
}
