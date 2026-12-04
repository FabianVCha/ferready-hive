import Provider from "../service";
import { createHmac } from "node:crypto";
import { verifySignature } from "../client";

const env = {
  CHECKOUT_TEST_ENABLED: "1",
  DATABASE_URL: "postgres://test:test@localhost/ferready_checkout_test",
  MERCADOPAGO_ACCESS_TOKEN: "opaque-test-token",
  MERCADOPAGO_WEBHOOK_SECRET: "unit-secret",
  MERCADOPAGO_TEST_SELLER_ID: "123",
  CHECKOUT_TEST_BACKEND_PUBLIC_URL: "https://sandbox.example.test",
  CHECKOUT_TEST_STOREFRONT_URL: "http://localhost:3000",
};
const payment = {
  id: 42, status: "approved", live_mode: false, collector_id: 123,
  external_reference: "ct_1", currency_id: "COP", transaction_amount: 10000,
};
describe("native Mercado Pago provider", () => {
  let previous: NodeJS.ProcessEnv;
  let fetchMock: jest.Mock;
  let dispatched: boolean;
  const provider = () => {
    const db = jest.fn(() => ({ where: jest.fn(() => ({
      first: async () => ({ id: "ct_1", summary: { total: 1000000 }, cart_id: "cart_1", session_id: "ps_1", preference_sent: true }),
      update: () => ({ returning: async () => { if (dispatched) return []; dispatched = true; return [{ id: "ct_1" }]; } }),
    })) }));
    return new Provider({ __pg_connection__: db }, {});
  };
  beforeEach(() => {
    previous = { ...process.env };
    Object.assign(process.env, env);
    dispatched = false;
    fetchMock = jest.fn(async (url: string) => ({ ok: true, json: async () =>
      url.endsWith("/users/me") ? { id: 123, tags: ["test_user"], site_id: "MCO" } :
      url.includes("/preferences") ? { id: "pref_1", init_point: "https://www.mercadopago.com.co/checkout/v1/redirect?pref_id=pref_1" } : payment,
    }));
    global.fetch = fetchMock;
  });
  afterEach(() => { process.env = previous; jest.restoreAllMocks(); });
  const data = { checkout_id: "ct_1", amount_minor: 1000000, currency_code: "cop", payment_id: "42", session_id: "ps_1" };
  it("creates a preference in major COP units after verifying the test seller", async () => {
    const result = await provider().initiatePayment({ amount: 10000, currency_code: "cop", data });
    expect(result.id).toBe("pref_1");
    expect(result.data?.redirect_url).toBe("https://www.mercadopago.com.co/checkout/v1/redirect?pref_id=pref_1");
    const body = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(body.items[0].unit_price).toBe(10000);
    expect(body.external_reference).toBe("ct_1");
    expect(body.notification_url).toBe("https://sandbox.example.test/checkout-test/notifications");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it.each([
    { live_mode: true }, { collector_id: 999 }, { external_reference: "another" },
    { transaction_amount: 9999 }, { currency_id: "USD" },
  ])("never authorizes a mismatched payment: %j", async (change) => {
    fetchMock.mockImplementation(async (url: string) => ({ ok: true, json: async () =>
      url.endsWith("/users/me") ? { id: 123, tags: ["test_user"], site_id: "MCO" } : { ...payment, ...change },
    }));
    await expect(provider().authorizePayment({ data })).rejects.toThrow();
  });
  it("only returns captured after authoritative lookup", async () => {
    await expect(provider().authorizePayment({ data })).resolves.toMatchObject({ status: "captured" });
    expect(fetchMock.mock.calls.some(([url]) => url.endsWith("/v1/payments/42"))).toBe(true);
  });
  it("does not authorize browser-return data without a payment lookup identifier", async () => {
    await expect(provider().authorizePayment({ data: { ...data, payment_id: undefined } })).rejects.toThrow();
  });
  it("rejects production databases before any network call", async () => {
    process.env.DATABASE_URL = "postgres://test:test@db.example.test/production";
    await expect(provider().initiatePayment({ amount: 10000, currency_code: "cop", data })).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("never retries an uncertain preference POST", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/users/me")) return { ok: true, json: async () => ({ id: 123, tags: ["test_user"], site_id: "MCO" }) };
      throw new Error("timeout");
    });
    await expect(provider().initiatePayment({ amount: 10000, currency_code: "cop", data })).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it("verifies the signed query ID rather than trusting the JSON body", () => {
    const ts = String(Date.now());
    const digest = createHmac("sha256", "unit-secret").update(`id:42;request-id:req-1;ts:${ts};`).digest("hex");
    expect(() => verifySignature("42", "req-1", `ts=${ts},v1=${digest}`)).not.toThrow();
    expect(() => verifySignature("43", "req-1", `ts=${ts},v1=${digest}`)).toThrow();
    expect(() => verifySignature("42", "req-1", "ts=1,v1=00")).toThrow();
  });
  it("rejects a different native session before any remote authorization", async () => {
    await expect(provider().authorizePayment({ data: { ...data, session_id: "ps_other" } })).rejects.toThrow("binding mismatch");
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("atomically prevents a second preference dispatch", async () => {
    const service = provider();
    await service.initiatePayment({ amount: 10000, currency_code: "cop", data });
    await expect(service.initiatePayment({ amount: 10000, currency_code: "cop", data })).rejects.toThrow("already attempted");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it("refuses a real seller even when the token has no distinguishing prefix", async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ id: 123, tags: [], site_id: "MCO" }) });
    await expect(provider().initiatePayment({ amount: 10000, currency_code: "cop", data })).rejects.toThrow("test seller");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
