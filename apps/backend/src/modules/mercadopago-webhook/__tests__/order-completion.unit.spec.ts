import { completeApprovedAttempt, type CompletionPort } from "../order-completion";
import type { PaymentAttempt } from "../attempts";

const attempt: PaymentAttempt = {
  external_reference: "217c8233-e69d-47cb-a145-ebe5d27947ab",
  cart_id: "cart_fixture", state: "approved", approved_at: new Date(0),
  provider_order_id: "ord_fixture", provider_order_id_raw: "ORD_FIXTURE",
  provider_payment_id: "pay_fixture", expected_amount: "15000", expected_seller: "12345", currency: "COP",
  fingerprint: "fixture", state_code: null,
  cart_snapshot: {
    region_id: "reg_fixture", sales_channel_id: "sc_fixture",
    lines: [{ id: "item_fixture", product_id: "prod_fixture", variant: "variant_fixture", handle: "fixture", title: "Fixture", quantity: 1, unitPrice: 15000 }],
    contact: { email: "buyer@example.test", address: { state: "Bogota", city: "Bogota" } },
  },
};

function fixture() {
  const port: jest.Mocked<CompletionPort> = {
    preflight: jest.fn().mockResolvedValue({ code: "preflight_checks_passed" }),
    arm: jest.fn().mockResolvedValue("order_fixture"),
    place: jest.fn().mockResolvedValue(undefined),
    placement: jest.fn().mockResolvedValue("ready"),
    armAccounting: jest.fn().mockResolvedValue(true),
    account: jest.fn().mockResolvedValue(undefined),
    prove: jest.fn().mockResolvedValue({ code: "native_paid", orderId: "order_fixture" }),
  };
  return port;
}

describe("verified native order completion", () => {
  it.each(["pending", "rejected", "reserved"] as const)("does not use native APIs for a %s attempt", async state => {
    const port = fixture();
    expect(await completeApprovedAttempt({ ...attempt, state }, undefined, port)).toEqual({ code: "attempt_not_approved" });
    expect(Object.values(port).every(operation => operation.mock.calls.length === 0)).toBe(true);
  });

  it("records a native paid order only after a durable write intent and native paid evidence", async () => {
    const port = fixture();
    expect(await completeApprovedAttempt(attempt, undefined, port)).toEqual({ code: "native_paid", orderId: "order_fixture" });
    expect(port.arm).toHaveBeenCalledTimes(1);
    expect(port.place).toHaveBeenCalledTimes(1);
    expect(port.prove).toHaveBeenCalledTimes(1);
    expect(port.arm.mock.invocationCallOrder[0]).toBeLessThan(port.place.mock.invocationCallOrder[0]);
    expect(port.place.mock.invocationCallOrder[0]).toBeLessThan(port.prove.mock.invocationCallOrder[0]);
    expect(port.placement.mock.invocationCallOrder[0]).toBeLessThan(port.armAccounting.mock.invocationCallOrder[0]);
    expect(port.armAccounting.mock.invocationCallOrder[0]).toBeLessThan(port.account.mock.invocationCallOrder[0]);
  });

  it.each(["cart_snapshot_mismatch", "shipping_method_missing", "shipping_profile_mismatch", "native_order_exists"] as const)(
    "does not write if preflight reports %s", async code => {
      const port = fixture();
      port.preflight.mockResolvedValue({ code });
      expect(await completeApprovedAttempt(attempt, undefined, port)).toEqual({ code });
      expect(port.arm).not.toHaveBeenCalled();
      expect(port.place).not.toHaveBeenCalled();
    });

  it("cannot run a second writer when it loses the durable intent compare-and-set", async () => {
    const port = fixture();
    port.arm.mockResolvedValue(undefined);
    expect(await completeApprovedAttempt(attempt, undefined, port)).toEqual({ code: "completion_claim_lost" });
    expect(port.place).not.toHaveBeenCalled();
  });

  it("recovers a completed accounting write after restart without rerunning the placement", async () => {
    const port = fixture();
    expect(await completeApprovedAttempt(attempt, { orderId: "order_fixture", accounting: true }, port))
      .toEqual({ code: "native_paid", orderId: "order_fixture" });
    expect(port.preflight).not.toHaveBeenCalled();
    expect(port.arm).not.toHaveBeenCalled();
    expect(port.place).not.toHaveBeenCalled();
    expect(port.account).not.toHaveBeenCalled();
  });

  it.each(["native_order_unproven", "native_order_unlinked", "native_placement_unproven"] as const)("fails closed after %s", async code => {
    const port = fixture();
    port.place.mockRejectedValue(new Error("synthetic native error"));
    port.placement.mockResolvedValue(code);
    expect(await completeApprovedAttempt(attempt, undefined, port)).toEqual({ code });
    expect(await completeApprovedAttempt(attempt, { orderId: "order_fixture", accounting: false }, port)).toEqual({ code });
    expect(port.place).toHaveBeenCalledTimes(1);
    expect(port.account).not.toHaveBeenCalled();
  });

  it("resumes accounting after a durably proved placement but will never capture twice", async () => {
    const port = fixture();
    port.account.mockRejectedValue(new Error("interrupted before order transaction"));
    port.prove.mockResolvedValue({ code: "native_transaction_unproven" });
    expect(await completeApprovedAttempt(attempt, { orderId: "order_fixture", accounting: false }, port))
      .toEqual({ code: "native_transaction_unproven" });
    expect(await completeApprovedAttempt(attempt, { orderId: "order_fixture", accounting: true }, port))
      .toEqual({ code: "native_transaction_unproven" });
    expect(port.place).not.toHaveBeenCalled();
    expect(port.account).toHaveBeenCalledTimes(1);
  });

  it("cannot run accounting when another worker won its compare-and-set", async () => {
    const port = fixture();
    port.armAccounting.mockResolvedValue(false);
    expect(await completeApprovedAttempt(attempt, { orderId: "order_fixture", accounting: false }, port))
      .toEqual({ code: "completion_claim_lost" });
    expect(port.account).not.toHaveBeenCalled();
  });
});
