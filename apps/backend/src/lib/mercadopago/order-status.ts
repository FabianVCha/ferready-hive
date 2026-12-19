const orderId = /^ORD[A-Za-z0-9]{1,125}$/i;
const paymentId = /^PAY[A-Za-z0-9]{1,125}$/;
const reference = /^[A-Za-z0-9_-]{1,64}$/;
const wholeCop = /^[1-9]\d{0,15}(?:\.0{1,2})?$/;

export const isSellerId = (value: unknown): value is string => typeof value === "string" && /^[1-9]\d{0,31}$/.test(value);
export const isReconcilableOrderId = (id: string) => orderId.test(id) && !id.toUpperCase().startsWith("ORDTST");
const object = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

export type ExpectedOrder = {
  external_reference: string;
  provider_order_id: string | null; // Stored using only the Orders signature case normalization.
  expected_seller: string;
  expected_amount: string; // Integer COP stored as a PostgreSQL bigint.
  currency: "COP";
};

type CanonicalOrder = {
  id: string; reference: string; seller: string; amount: string; status: string; detail: string;
  currency: unknown; currencyId: unknown; country: unknown; totalPaid: unknown; payments: unknown;
};

type MismatchCode = "order_id_mismatch" | "order_type_mismatch" | "order_test_resource" | "reference_mismatch" |
  "seller_mismatch" | "amount_mismatch" | "currency_mismatch" | "currency_unverifiable" | "binding_mismatch" |
  "attempt_not_found" | "canonical_status_unknown" | "payment_unverifiable" | "paid_amount_mismatch";
export type Decision =
  | { code: MismatchCode }
  | { code: "attempt_unbound"; retry: true }
  | { state: "pending"; code: "pending" }
  | { state: "rejected"; code: "order_failed" | "order_canceled" | "order_expired" | "order_refunded" | "order_charged_back" }
  | { state: "approved"; code: "approved"; paymentId: string };

export function inspectOrder(data: unknown, requestedId: string): { order: CanonicalOrder } |
  { code: "canonical_invalid" | "order_id_mismatch" | "order_type_mismatch" | "order_test_resource" } {
  const result = object(data);
  if (!result || typeof result.id !== "string" || !/^[A-Za-z0-9]{1,128}$/.test(result.id)) return { code: "canonical_invalid" };
  // The path uses the original signed query ID; comparison uses exactly the signature's ASCII lowercase convention.
  const id = result.id.toLowerCase();
  if (id !== requestedId.toLowerCase()) return { code: "order_id_mismatch" };
  if (typeof result.type !== "string") return { code: "canonical_invalid" };
  if (result.type !== "online") return { code: "order_type_mismatch" };
  if (!orderId.test(id)) return { code: "canonical_invalid" };
  if (!isReconcilableOrderId(id)) return { code: "order_test_resource" };
  const { external_reference, user_id, total_amount, status, status_detail } = result;
  if (typeof external_reference !== "string" || !reference.test(external_reference) || !isSellerId(user_id) ||
      typeof total_amount !== "string" || !/^\d{1,18}(?:\.\d{1,2})?$/.test(total_amount) ||
      typeof status !== "string" || !status || typeof status_detail !== "string" || !status_detail) return { code: "canonical_invalid" };
  return { order: { id, reference: external_reference, seller: user_id, amount: total_amount, status, detail: status_detail,
    currency: result.currency, currencyId: result.currency_id, country: result.country_code,
    totalPaid: result.total_paid_amount, payments: object(result.transactions)?.payments } };
}

const matchesCop = (amount: unknown, expected: string) =>
  typeof amount === "string" && wholeCop.test(amount) && amount.split(".")[0] === expected;

export function decideOrder(order: CanonicalOrder, attempt: ExpectedOrder | null, configuredSeller: string): Decision {
  if (!attempt) return { code: "attempt_not_found" };
  if (order.reference !== attempt.external_reference) return { code: "reference_mismatch" };
  if (order.seller !== attempt.expected_seller || order.seller !== configuredSeller) return { code: "seller_mismatch" };
  if (!matchesCop(order.amount, attempt.expected_amount)) return { code: "amount_mismatch" };
  // In Checkout Pro Orders, the seller's country determines the transaction currency; COL maps to COP.
  if ((order.country !== undefined && order.country !== "COL") ||
      [order.currency, order.currencyId].some(value => value !== undefined && value !== attempt.currency))
    return { code: "currency_mismatch" };
  if (order.currency === undefined && order.currencyId === undefined && order.country !== "COL") return { code: "currency_unverifiable" };
  if (!attempt.provider_order_id) return { code: "attempt_unbound", retry: true };
  if (order.id !== attempt.provider_order_id) return { code: "binding_mismatch" };

  const { status, detail } = order;
  if (status === "expired" || ((status === "canceled" || status === "failed") && detail === "expired"))
    return { state: "rejected", code: "order_expired" };
  if (status === "failed") return { state: "rejected", code: "order_failed" };
  if (status === "canceled") return { state: "rejected", code: "order_canceled" };
  if (status === "refunded" || (status === "processed" && detail === "partially_refunded"))
    return { state: "rejected", code: "order_refunded" };
  if (status === "charged_back") return { state: "rejected", code: "order_charged_back" };
  if (status === "created" || status === "processing" || status === "action_required") return { state: "pending", code: "pending" };
  if (status !== "processed" || detail !== "accredited") return { code: "canonical_status_unknown" };

  const payments = order.payments;
  const purchase = Array.isArray(payments) && payments.length === 1 ? object(payments[0]) : undefined;
  if (!purchase || typeof purchase.id !== "string" || !paymentId.test(purchase.id) ||
      purchase.status !== "processed" || purchase.status_detail !== "accredited" || typeof order.totalPaid !== "string")
    return { code: "payment_unverifiable" };
  if (!matchesCop(order.totalPaid, attempt.expected_amount) || !matchesCop(purchase.amount, attempt.expected_amount) ||
      (purchase.paid_amount !== undefined && !matchesCop(purchase.paid_amount, attempt.expected_amount)))
    return { code: "paid_amount_mismatch" };
  return { state: "approved", code: "approved", paymentId: purchase.id };
}
