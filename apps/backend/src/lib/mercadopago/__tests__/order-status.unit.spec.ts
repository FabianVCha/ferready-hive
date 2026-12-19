import { inspectOrder, decideOrder } from "../order-status";

const id = "ORDSYNTHETIC";
const canonical = {
  id, type: "online", external_reference: "beebd969-71ae-49f0-abd1-110e24d162cd", user_id: "900000001",
  country_code: "COL", currency: "COP", total_amount: "20000.00", total_paid_amount: "20000.00",
  status: "processed", status_detail: "accredited",
  transactions: { payments: [{ id: "PAYSYNTHETIC", status: "processed", status_detail: "accredited", amount: "20000.00" }] },
};
const expected = { external_reference: canonical.external_reference, provider_order_id: id.toLowerCase(),
  expected_seller: canonical.user_id, expected_amount: "20000", currency: "COP" as const };

const check = (changes = {}, attempt: Parameters<typeof decideOrder>[1] = expected) => {
  const proof = inspectOrder({ ...canonical, ...changes }, id.toLowerCase());
  return "order" in proof ? decideOrder(proof.order, attempt, canonical.user_id) : proof;
};

test("only a full accredited online canonical Order and its single payment can approve", () => {
  expect(check()).toEqual({ state: "approved", code: "approved", paymentId: "PAYSYNTHETIC" });
  expect(check({ currency: undefined, currency_id: "COP" })).toMatchObject({ code: "approved" });
  expect(check({ currency: undefined })).toMatchObject({ code: "approved" });
});

test.each([
  [{ id: "ORDOTHER" }, "order_id_mismatch"], [{ id: `${id} ` }, "canonical_invalid"],
  [{ type: "point", live_mode: true }, "order_type_mismatch"],
  [{ external_reference: "another-reference" }, "reference_mismatch"],
  [{ user_id: "900000002" }, "seller_mismatch"], [{ user_id: undefined }, "canonical_invalid"],
  [{ total_amount: "20000.01" }, "amount_mismatch"], [{ total_amount: 20000 }, "canonical_invalid"],
  [{ total_paid_amount: "19999.00" }, "paid_amount_mismatch"], [{ total_paid_amount: undefined }, "payment_unverifiable"],
  [{ currency: "USD" }, "currency_mismatch"], [{ currency_id: "USD" }, "currency_mismatch"],
  [{ currency: undefined, country_code: undefined }, "currency_unverifiable"],
  [{ country_code: "MEX" }, "currency_mismatch"], [{ status_detail: "accredit" }, "canonical_status_unknown"],
  [{ status: "garbage" }, "canonical_status_unknown"], [{ transactions: { payments: [] } }, "payment_unverifiable"],
  [{ transactions: { payments: [{ ...canonical.transactions.payments[0], amount: "19999" }] } }, "paid_amount_mismatch"],
  [{ transactions: { payments: [{ ...canonical.transactions.payments[0], paid_amount: "19999" }] } }, "paid_amount_mismatch"],
  [{ transactions: { payments: [{ ...canonical.transactions.payments[0], status_detail: "waiting_capture" }] } }, "payment_unverifiable"],
])("fails closed with no paid state: %j", (changes, code) => {
  const result = check(changes);
  expect(result).toMatchObject({ code });
  expect(result).not.toHaveProperty("state", "approved");
});

test.each([
  ["created", "created", "pending", "pending"], ["processing", "in_process", "pending", "pending"],
  ["action_required", "waiting_capture", "pending", "pending"],
  ["failed", "failed", "rejected", "order_failed"], ["canceled", "canceled", "rejected", "order_canceled"],
  ["failed", "expired", "rejected", "order_expired"], ["canceled", "expired", "rejected", "order_expired"],
  ["expired", "expired", "rejected", "order_expired"], ["refunded", "refunded", "rejected", "order_refunded"],
  ["processed", "partially_refunded", "rejected", "order_refunded"],
  ["charged_back", "in_process", "rejected", "order_charged_back"],
])("classifies canonical %s/%s without requiring paid amount or transactions", (status, status_detail, state, code) => {
  expect(check({ status, status_detail, total_paid_amount: undefined, transactions: undefined })).toEqual({ state, code });
});

test("will neither attach an early delivery nor settle an attempt without the matching creation binding", () => {
  expect(check({}, null)).toMatchObject({ code: "attempt_not_found" });
  expect(check({}, { ...expected, provider_order_id: null })).toMatchObject({ code: "attempt_unbound", retry: true });
  expect(check({}, { ...expected, provider_order_id: "ordother" })).toMatchObject({ code: "binding_mismatch" });
});

test("keeps documented test-resource IDs out of reconciliation", () => {
  expect(inspectOrder({ ...canonical, id: "ORDTSTSYNTHETIC" }, "ordtstsynthetic")).toEqual({ code: "order_test_resource" });
});
