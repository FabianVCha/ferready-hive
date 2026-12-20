import { checkNativeAccounting } from "../native-completion";

function paidOrder() {
  return {
    payment_collections: [{ id: "paycol_fixture", status: "completed", currency_code: "cop", amount: "80000",
      captured_amount: "80000", payments: [{ id: "pay_fixture", amount: "80000", currency_code: "cop",
        provider_id: "pp_system_default", captured_at: new Date(0), captures: [{ id: "capt_fixture", amount: "80000" }],
      }],
    }],
    transactions: [{ id: "ordtrx_fixture", currency_code: "cop", amount: "80000", reference: "capture", reference_id: "capt_fixture" }],
  };
}

describe("native Medusa receipt proof", () => {
  it("matches exactly one completed local capture and its exact order transaction", () => {
    expect(checkNativeAccounting(paidOrder(), 80000)).toBe("native_paid");
  });

  it.each([
    ["unrelated provider", (order: ReturnType<typeof paidOrder>) => { order.payment_collections[0].payments[0].provider_id = "pp_external"; }],
    ["authorization only", (order: ReturnType<typeof paidOrder>) => { order.payment_collections[0].status = "authorized"; }],
    ["incorrect capture amount", (order: ReturnType<typeof paidOrder>) => { order.payment_collections[0].payments[0].captures[0].amount = "79999"; }],
  ] as const)("does not claim a paid order with %s", (_reason, edit) => {
    const order = paidOrder();
    edit(order);
    expect(checkNativeAccounting(order, 80000)).toBe("native_accounting_unproven");
  });

  it.each([
    ["no order transaction", (order: ReturnType<typeof paidOrder>) => { order.transactions = []; }],
    ["duplicate order transactions", (order: ReturnType<typeof paidOrder>) => { order.transactions.push(order.transactions[0]); }],
    ["another capture's order transaction", (order: ReturnType<typeof paidOrder>) => { order.transactions[0].reference_id = "capt_other"; }],
  ] as const)("does not claim a paid order with %s", (_reason, edit) => {
    const order = paidOrder();
    edit(order);
    expect(checkNativeAccounting(order, 80000)).toBe("native_transaction_unproven");
  });
});
