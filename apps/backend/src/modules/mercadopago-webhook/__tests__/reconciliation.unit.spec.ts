import { MercadoPagoClient } from "../../../lib/mercadopago/client";
import { planAttemptWrite, planReceiptWrite } from "../inbox";
import { drainInbox, type FinishCheck, type DeliveryClaim } from "../reconciliation";

const claim: DeliveryClaim = { delivery_id: "a".repeat(64), provider_order_id: "ordSynthetic", lease_id: "lease-fixture", retry_count: 0 };
const seller = "900000001";
const externalReference = "beebd969-71ae-49f0-abd1-110e24d162cd";
const canonical = { id: "ORDSYNTHETIC", type: "online", external_reference: externalReference,
  user_id: seller, country_code: "COL", currency: "COP", total_amount: "20000", total_paid_amount: "20000.00",
  status: "processed", status_detail: "accredited",
  transactions: { payments: [{ id: "PAYSYNTHETIC", amount: "20000", status: "processed", status_detail: "accredited" }] } };

const success = { state: "approved", code: "approved", paymentId: "PAYSYNTHETIC" } as const;
const failed = { state: "rejected", code: "order_failed" } as const;
const pending = { state: "pending", code: "pending" } as const;

test.each([
  ["reserved", pending, "pending", true], ["pending", failed, "order_failed", true],
  ["pending", success, "approved", true], ["approved", failed, "order_failed", false],
  ["approved", pending, "pending", false], ["approved", success, "already_approved", false],
  ["approved", { ...success, paymentId: "PAYDIFFERENT" }, "payment_identity_conflict", false],
  ["rejected", success, "terminal_conflict", false], ["rejected", pending, "pending", false],
] as const)("plans a single durable transition from %s with %j", (state, input, code, write) => {
  expect(planAttemptWrite({ state, provider_payment_id: state === "approved" ? success.paymentId : null }, input))
    .toEqual({ code, write });
});

test("retry planning is finite and never treats an exhausted provider failure as a canonical status", () => {
  const unavailable = { code: "provider_unavailable", retry: true } as const;
  expect(planReceiptWrite(unavailable, 0)).toEqual({ disposition: "retry", retries: 1 });
  expect(planReceiptWrite(unavailable, 4)).toEqual({ disposition: "retry", retries: 5 });
  expect(planReceiptWrite(unavailable, 5)).toEqual({ disposition: "exhausted", retries: 6 });
  expect(planReceiptWrite(success, 5)).toEqual({ disposition: "done", retries: 5 });
  expect(planReceiptWrite(failed, 0)).toEqual({ disposition: "done", retries: 0 });
});

function fixture(response: Response, delivery = claim, options: { bound?: boolean; failFinish?: boolean } = {}) {
  const send = jest.fn(async () => response);
  const client = new MercadoPagoClient("synthetic-fixture-token", send);
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const reserve = { provider_order_id: options.bound === false ? null : "ordsynthetic", external_reference: externalReference,
    expected_seller: seller, expected_amount: "20000", currency: "COP" as const };
  const checks: unknown[] = [];
  const repository = { claim: jest.fn().mockResolvedValueOnce(delivery).mockResolvedValue(null),
    finish: jest.fn(async (_claim: DeliveryClaim, check: FinishCheck) => {
      if (options.failFinish) throw new Error("private synthetic DB error");
      const result = "evaluate" in check ? check.evaluate(reserve) : check.outcome;
      checks.push(result);
      return { code: result.code, disposition: "done" as const, retries: delivery.retry_count };
    }) };
  return { send, logger, repository, checks, run: () => drainInbox(repository, id => client.getOrder(id), seller, logger) };
}

test("an early delivery uses only canonical external_reference, and waits for create binding", async () => {
  const h = fixture(Response.json(canonical), claim, { bound: false });
  await h.run();
  expect(h.send).toHaveBeenCalledWith("https://api.mercadopago.com/v1/orders/ordSynthetic", expect.objectContaining({ method: "GET" }));
  expect(h.repository.finish).toHaveBeenCalledWith(claim, expect.objectContaining({ id: "ordsynthetic", reference: externalReference }));
  expect(h.checks).toEqual([{ code: "attempt_unbound", retry: true }]);
});

test.each([
  [404, "provider_not_found", true], [401, "provider_auth", true], [403, "provider_auth", true],
  [429, "provider_rate_limited", true], [500, "provider_unavailable", true], [400, "provider_http_error", false],
])("keeps HTTP %i distinct from rejected or paid state and redacts errors", async (status, code, retry) => {
  const h = fixture(new Response("private synthetic provider error", { status }));
  await h.run();
  expect(h.checks).toEqual([{ code, ...(retry ? { retry: true } : {}) }]);
  expect(JSON.stringify(h.logger.error.mock.calls)).toContain(code);
  expect(JSON.stringify(h.logger.error.mock.calls)).not.toMatch(/private|ordSynthetic|token/);
});

test("DB finish failure is logged separately, leaving the delivery for lease recovery", async () => {
  const h = fixture(Response.json(canonical), claim, { failFinish: true });
  await h.run();
  expect(h.repository.finish).toHaveBeenCalledTimes(1);
  expect(h.checks).toEqual([]);
  expect(JSON.stringify(h.logger.error.mock.calls)).toContain("db_finish_failed");
  expect(JSON.stringify(h.logger.error.mock.calls)).not.toMatch(/private|PAYSYNTHETIC/);
});

test("an accredited bound order passes stable proof to the repository, not payment payloads to the logger", async () => {
  const h = fixture(Response.json({ ...canonical, payer: { email: "private-fixture@example.test" } }));
  await h.run();
  expect(h.checks).toEqual([{ state: "approved", code: "approved", paymentId: "PAYSYNTHETIC" }]);
  expect(h.logger.info).toHaveBeenCalledWith(expect.stringContaining('"code":"approved"'));
  expect(JSON.stringify(h.logger.info.mock.calls)).not.toMatch(/private|PAYSYNTHETIC|ordSynthetic/);
});

test("a reclaimed lease cannot acknowledge or report the stale result as success", async () => {
  const h = fixture(Response.json(canonical));
  h.repository.finish.mockImplementationOnce(async () => null as never);
  await h.run();
  expect(h.logger.info).not.toHaveBeenCalled();
  expect(h.logger.warn).toHaveBeenCalledWith(expect.stringContaining('"code":"lease_lost"'));
});
