import type { Knex } from "@medusajs/framework/mikro-orm/knex";
import type { ExpectedOrder } from "../../lib/mercadopago/order-status";
import type { CheckoutContact } from "../../api/checkout/start/contact";

export const ATTEMPTS = "mercadopago_payment_attempt";

export type PaidCartSnapshot = {
  region_id: string;
  sales_channel_id: string;
  lines: { id: string; product_id: string; variant: string; handle: string; title: string; quantity: number; unitPrice: number }[];
  contact: CheckoutContact;
};

export type AttemptReservation = Omit<ExpectedOrder, "provider_order_id"> & {
  cart_id: string;
  fingerprint: string;
  cart_snapshot: PaidCartSnapshot;
};

export type PaymentAttempt = AttemptReservation & ExpectedOrder & {
  provider_order_id_raw: string | null;
  provider_payment_id: string | null;
  state: "reserved" | "pending" | "rejected" | "approved";
  state_code: string | null;
  approved_at: Date | null;
};

export async function reserveAttempt(db: Knex, attempt: AttemptReservation, cachedOrderId?: string): Promise<boolean> {
  if (!cachedOrderId) await db<PaymentAttempt>(ATTEMPTS).insert(attempt).onConflict().ignore();
  const row = await db<PaymentAttempt>(ATTEMPTS).where({ external_reference: attempt.external_reference }).first();
  return !!row && row.cart_id === attempt.cart_id && row.fingerprint === attempt.fingerprint &&
    row.expected_seller === attempt.expected_seller && row.expected_amount === attempt.expected_amount && row.currency === attempt.currency &&
    (!cachedOrderId || row.provider_order_id_raw === cachedOrderId);
}

export async function bindCreatedOrder(db: Knex, externalReference: string, id: string): Promise<boolean> {
  // Do not let an authenticated create retry overwrite a previous binding or any reconciled state.
  try {
    const updated = await db<PaymentAttempt>(ATTEMPTS).where({ external_reference: externalReference })
      .whereNull("provider_order_id").update({ provider_order_id: id.toLowerCase(), provider_order_id_raw: id });
    if (updated === 1) return true;
  } catch (error) {
    if (error && typeof error === "object" && "constraint" in error && error.constraint === "mercadopago_attempt_order_unique" &&
        "code" in error && error.code === "23505") return false;
    throw error;
  }
  const row = await db<PaymentAttempt>(ATTEMPTS).where({ external_reference: externalReference }).first();
  return row?.provider_order_id_raw === id;
}
