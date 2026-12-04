import { createHmac } from "node:crypto";
import { POST as start } from "../../../api/checkout-test/start/route";
import { GET as status } from "../../../api/checkout-test/sessions/[checkout_id]/route";
import { POST as notify } from "../../../api/checkout-test/notifications/route";
import { GET as catalog } from "../../../api/checkout-test/catalog/route";
import { repository } from "../repository";
import { commerce } from "../../../workflows/checkout-test/commerce";
jest.mock("../repository");
jest.mock("../../../workflows/checkout-test/commerce");

describe("checkout-test public routes", () => {
  let rows: any[];
  let native: any;
  let fetchMock: jest.Mock;
  let claim: jest.Mock;
  let lookup: jest.Mock;
  const token = "ab".repeat(32);
  const input = {
    items: [{ sku: "checkout-test-104412", quantity: 1 }], email: "guest@example.test",
    delivery_option_id: "ship_1", shipping_address: {
      first_name: "Test", last_name: "Buyer", address_1: "Test street 1", city: "Bogota",
      postal_code: "110111", country_code: "co", phone: "3001234567",
    },
  };
  const summary = { items: [{ sku: input.items[0].sku, title: "Test tool", quantity: 1,
    unit_amount: 1000000, subtotal: 1000000 }], shipping: 500000, tax: 0, total: 1500000, currency_code: "cop" };
  let previous: NodeJS.ProcessEnv;
  beforeEach(() => {
    previous = { ...process.env };
    Object.assign(process.env, {
      CHECKOUT_TEST_ENABLED: "1", DATABASE_URL: "postgres://test:test@localhost/ferready_checkout_test",
      MERCADOPAGO_ACCESS_TOKEN: "opaque", MERCADOPAGO_WEBHOOK_SECRET: "secret", MERCADOPAGO_TEST_SELLER_ID: "123",
      CHECKOUT_TEST_BACKEND_PUBLIC_URL: "https://sandbox.example.test", CHECKOUT_TEST_STOREFRONT_URL: "http://localhost:3000",
    });
    rows = [];
    claim = jest.fn(async (row: any) => { const existing = rows.find(r => r.owner_hash === row.owner_hash && r.key_hash === row.key_hash);
      if (!existing) rows.push(row); return existing || row; });
    lookup = jest.fn((table: string) => ({ where: (filter: any) => ({ first: async () => {
      expect(table).toBe("checkout_test_attempt");
      expect(Object.keys(filter).sort()).toEqual(["key_hash", "owner_hash"]);
      return rows.find(r => r.owner_hash === filter.owner_hash && r.key_hash === filter.key_hash);
    } }) }));
    (repository as jest.Mock).mockReturnValue({
      claim,
      get: jest.fn(async (id: string) => {
        const row = rows.find(r => r.id === id);
        return row ? structuredClone(row) : undefined;
      }),
      save: jest.fn(async (id: string, change: any) => Object.assign(rows.find(r => r.id === id), change)),
      locked: jest.fn(async (_id: string, work: () => Promise<any>) => work()),
    });
    native = {
      catalog: jest.fn(async () => ({ items: [{ sku: input.items[0].sku, title: "Test tool", unit_amount: 1000000, available_quantity: 10, initial_stock: 10 }],
        delivery_options: [{ id: "ship_1", label: "Sandbox shipping", amount: 500000 }] })),
      createCart: jest.fn(async () => ({ cart_id: "cart_1", summary })),
      createSession: jest.fn(async () => ({ session_id: "ps_1", redirect_url: "https://sandbox.mercadopago.com.co/checkout/v1/redirect?pref_id=1" })),
      complete: jest.fn(async () => ({ order_id: "order_1", reference: "1", ...summary })),
    };
    (commerce as jest.Mock).mockReturnValue(native);
    fetchMock = jest.fn(async (url: string) => ({ ok: true, json: async () => url.endsWith("/users/me") ?
      { id: 123, tags: ["test_user"], site_id: "MCO" } : {
        id: 42, status: "approved", live_mode: false, collector_id: 123,
        external_reference: rows[0]?.id, currency_id: "COP", transaction_amount: 15000,
      } }));
    global.fetch = fetchMock;
  });
  afterEach(() => { process.env = previous; jest.clearAllMocks(); });
  async function call(handler: any, body = input, headers: any = {}, params: any = {}, query: any = {}) {
    const res: any = { statusCode: 200, status: jest.fn(function(this: any, code) { this.statusCode = code; return this; }),
      json: jest.fn(function(this: any, value) { this.body = value; return this; }), setHeader: jest.fn() };
    await handler({ body, headers: { "x-checkout-test-token": token, "idempotency-key": "attempt-1", ...headers },
      params, query, scope: { resolve: jest.fn(() => lookup) } }, res);
    return res;
  }
  async function signedNotify(id = "42") {
    const ts = String(Date.now());
    const signature = createHmac("sha256", "secret").update(`id:${id};request-id:r1;ts:${ts};`).digest("hex");
    return call(notify, { type: "payment", data: { id } } as any,
      { "x-request-id": "r1", "x-signature": `ts=${ts},v1=${signature}` }, {}, { "data.id": id });
  }
  it("returns the isolated catalog without altering native commerce", async () => {
    const result = await call(catalog);
    expect(result.statusCode).toBe(200);
    expect(result.body).toMatchObject({ environment: "test", currency_code: "cop", items: [{ unit_amount: 1000000 }] });
    expect(native.createCart).not.toHaveBeenCalled();
  });
  it("reuses the same owner/key/payload without duplicate native sessions", async () => {
    const first = await call(start);
    const second = await call(start);
    expect(first.statusCode).toBe(200);
    expect(second.body).toEqual(first.body);
    expect(native.createCart).toHaveBeenCalledTimes(1);
    expect(native.createSession).toHaveBeenCalledTimes(1);
    expect(rows).toHaveLength(1);
  });
  function availability(quantity: number) {
    native.catalog.mockResolvedValue({ items: [{ sku: input.items[0].sku, title: "Test tool", unit_amount: 500000,
      available_quantity: quantity, initial_stock: 10 }], delivery_options: [{ id: "ship_1", label: "Sandbox shipping", amount: 500000 }] });
  }
  it("rejects a new out-of-stock attempt before stored data or native counters change", async () => {
    availability(0);
    const before = JSON.stringify(rows);
    const result = await call(start);
    expect(result.statusCode).toBe(400);
    expect(result.body).toEqual({ error: { code: "invalid_input", message: "Requested sandbox quantity is unavailable.", retryable: false } });
    expect(JSON.stringify(rows)).toBe(before);
    expect(claim).not.toHaveBeenCalled();
    expect(native.createCart).not.toHaveBeenCalled();
    expect(native.createSession).not.toHaveBeenCalled();
  });
  it("allows corrected quantity with the same key after definitive availability rejection", async () => {
    availability(1);
    const rejected = await call(start, { ...input, items: [{ sku: input.items[0].sku, quantity: 2 }] });
    expect(rejected.statusCode).toBe(400);
    expect(rejected.body).toEqual({ error: { code: "invalid_input", message: "Requested sandbox quantity is unavailable.", retryable: false } });
    expect(rows).toEqual([]);
    expect(claim).not.toHaveBeenCalled();
    expect(native.createCart).not.toHaveBeenCalled();
    expect(native.createSession).not.toHaveBeenCalled();
    expect((await call(start)).statusCode).toBe(200);
    expect(rows).toHaveLength(1);
    expect(native.createCart).toHaveBeenCalledTimes(1);
    expect(native.createSession).toHaveBeenCalledTimes(1);
  });
  it.each(["pending", "paid"])("replays an owned %s attempt after stock is exhausted without revalidating catalog", async state => {
    const first = await call(start);
    if (state === "paid") await signedNotify();
    const before = JSON.stringify(rows);
    const expected = state === "paid" ? { ...first.body, status: "paid", receipt: { order_id: "order_1", reference: "1", ...summary } } : first.body;
    availability(0);
    native.catalog.mockClear();
    const replay = await call(start);
    expect(replay.statusCode).toBe(200);
    expect(replay.body).toEqual(expected);
    expect(JSON.stringify(rows)).toBe(before);
    expect(native.catalog).not.toHaveBeenCalled();
    expect(claim).toHaveBeenCalledTimes(1);
    expect(native.createCart).toHaveBeenCalledTimes(1);
    expect(native.createSession).toHaveBeenCalledTimes(1);
    expect(native.complete).toHaveBeenCalledTimes(state === "paid" ? 1 : 0);
  });
  it("does not treat another owner's matching key as a stock-exhausted replay", async () => {
    await call(start);
    availability(0);
    const before = JSON.stringify(rows);
    const result = await call(start, input, { "x-checkout-test-token": "cd".repeat(32) });
    expect(result.statusCode).toBe(400);
    expect(result.body.error.code).toBe("invalid_input");
    expect(JSON.stringify(rows)).toBe(before);
    expect(claim).toHaveBeenCalledTimes(1);
    expect(native.createSession).toHaveBeenCalledTimes(1);
  });
  it("prioritizes owned key conflict over current stock without mutations", async () => {
    await call(start);
    availability(0);
    native.catalog.mockClear();
    const before = JSON.stringify(rows);
    const result = await call(start, { ...input, email: "other@example.test" });
    expect(result.statusCode).toBe(409);
    expect(result.body.error.code).toBe("key_conflict");
    expect(JSON.stringify(rows)).toBe(before);
    expect(native.catalog).not.toHaveBeenCalled();
    expect(claim).toHaveBeenCalledTimes(1);
    expect(native.createSession).toHaveBeenCalledTimes(1);
  });
  it("does not create a preference when native inventory rejects after the preflight", async () => {
    native.createCart.mockRejectedValueOnce(new Error("Not enough stock available"));
    const result = await call(start);
    expect(result.statusCode).toBe(503);
    expect(result.body.error.code).toBe("unavailable");
    expect(native.createSession).not.toHaveBeenCalled();
    expect(native.complete).not.toHaveBeenCalled();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ preference_sent: false });
    expect(rows[0].cart_id).toBeUndefined();
  });
  it("conflicts on changed payload without touching data or counters", async () => {
    await call(start);
    const before = JSON.stringify(rows);
    const result = await call(start, { ...input, email: "other@example.test" });
    expect(result.statusCode).toBe(409);
    expect(result.body.error.code).toBe("key_conflict");
    expect(JSON.stringify(rows)).toBe(before);
    expect(native.createCart).toHaveBeenCalledTimes(1);
  });
  it.each([
    { ...input, total: 1 }, { ...input, redirect_url: "https://evil.test" },
    { ...input, items: [{ sku: input.items[0].sku, quantity: 0 }] },
    { ...input, items: [{ sku: input.items[0].sku, quantity: 11 }] },
    { ...input, items: [{ sku: "unknown", quantity: 1 }] },
    { ...input, items: [{ sku: input.items[0].sku, quantity: 1, unit_price: 1 }] },
    { ...input, delivery_option_id: "unknown" },
    { ...input, shipping_address: { ...input.shipping_address, country_code: "us" } },
  ])("rejects invalid/tampered input without creating commerce: %j", async (body) => {
    const result = await call(start, body as any);
    expect(result.statusCode).toBe(400);
    expect(result.body.error.code).toBe("invalid_input");
    expect(rows).toHaveLength(0);
    expect(native.createCart).not.toHaveBeenCalled();
    expect(native.createSession).not.toHaveBeenCalled();
  });
  it("rejects missing ownership before side effects", async () => {
    const result = await call(start, input, { "x-checkout-test-token": "" });
    expect(result.statusCode).toBe(401);
    expect(rows).toHaveLength(0);
  });
  it("does not disclose another guest checkout", async () => {
    const first = await call(start);
    const before = JSON.stringify(rows);
    const result = await call(status, input, { "x-checkout-test-token": "cd".repeat(32) }, { checkout_id: first.body.checkout_id });
    expect(result.statusCode).toBe(404);
    expect(result.body.error.code).toBe("not_found");
    expect(JSON.stringify(rows)).toBe(before);
  });
  it("ignores return-only paid claims and survives status reload", async () => {
    const first = await call(start);
    const result = await call(status, input, {}, { checkout_id: first.body.checkout_id }, { status: "approved", payment_id: "42" });
    expect(result.statusCode).toBe(200);
    expect(result.body.status).toBe("pending");
    expect(result.body.receipt).toBeNull();
    expect(native.complete).not.toHaveBeenCalled();
  });
  it("rejects invalid signatures without modifying checkout state", async () => {
    await call(start);
    const before = JSON.stringify(rows);
    const result = await call(notify, { type: "payment", data: { id: "42" } } as any, { "x-signature": "invalid" }, {}, { "data.id": "42" });
    expect(result.statusCode).toBe(401);
    expect(JSON.stringify(rows)).toBe(before);
    expect(native.complete).not.toHaveBeenCalled();
  });
  it("completes native order exactly once across duplicate notifications and reloads", async () => {
    const first = await call(start);
    expect((await signedNotify()).statusCode).toBe(200);
    expect((await signedNotify()).statusCode).toBe(200);
    const result = await call(status, input, {}, { checkout_id: first.body.checkout_id });
    expect(result.body).toMatchObject({ status: "paid", receipt: { order_id: "order_1", total: 1500000 } });
    expect(native.complete).toHaveBeenCalledTimes(1);
  });
  it.each([{ live_mode: true }, { collector_id: 999 }, { external_reference: "missing" },
    { currency_id: "USD" }, { transaction_amount: 1 }])("rejects authoritative mismatch %j", async change => {
    await call(start);
    fetchMock.mockImplementation(async (url: string) => ({ ok: true, json: async () => url.endsWith("/users/me") ?
      { id: 123, tags: ["test_user"], site_id: "MCO" } : { id: 42, status: "approved", live_mode: false,
        collector_id: 123, external_reference: rows[0].id, currency_id: "COP", transaction_amount: 15000, ...change } }));
    const before = JSON.stringify(rows);
    expect([400, 404]).toContain((await signedNotify()).statusCode);
    expect(JSON.stringify(rows)).toBe(before);
    expect(native.complete).not.toHaveBeenCalled();
  });
  it("persists an uncertain preference attempt and does not retry POST", async () => {
    native.createSession.mockRejectedValue(new Error("timeout"));
    const first = await call(start);
    expect(first.statusCode).toBe(503);
    const before = JSON.stringify(rows);
    availability(0);
    native.catalog.mockClear();
    const second = await call(start);
    expect(second.statusCode).toBe(409);
    expect(second.body.error.code).toBe("in_progress");
    expect(JSON.stringify(rows)).toBe(before);
    expect(native.catalog).not.toHaveBeenCalled();
    expect(claim).toHaveBeenCalledTimes(1);
    expect(native.createSession).toHaveBeenCalledTimes(1);
    expect(rows[0].status).toBe("processing");
  });
  it("maps pending, failed, refunded and disputed using current payment truth", async () => {
    const first = await call(start);
    let remoteStatus = "pending";
    fetchMock.mockImplementation(async (url: string) => ({ ok: true, json: async () => url.endsWith("/users/me") ?
      { id: 123, tags: ["test_user"], site_id: "MCO" } : { id: 42, status: remoteStatus, live_mode: false,
        collector_id: 123, external_reference: first.body.checkout_id, currency_id: "COP", transaction_amount: 15000 } }));
    for (const [remote, expected] of [["pending", "pending"], ["rejected", "failed"], ["approved", "paid"],
      ["refunded", "refunded"], ["in_mediation", "disputed"], ["charged_back", "disputed"]]) {
      remoteStatus = remote;
      expect((await signedNotify()).statusCode).toBe(200);
      const result = await call(status, input, {}, { checkout_id: first.body.checkout_id });
      expect(result.body.status).toBe(expected);
      expect(result.body.receipt === null).toBe(["pending", "failed"].includes(expected));
    }
    expect(native.complete).toHaveBeenCalledTimes(1);
    // A delayed older notification is not trusted; current remote truth wins.
    expect((await signedNotify()).statusCode).toBe(200);
    expect(native.complete).toHaveBeenCalledTimes(1);
  });
  it("recovers native completion after a transient failure without another preference", async () => {
    const first = await call(start);
    native.complete.mockRejectedValueOnce(new Error("interrupted"));
    expect((await signedNotify()).statusCode).toBe(503);
    const result = await call(status, input, {}, { checkout_id: first.body.checkout_id });
    expect(result.body).toMatchObject({ status: "paid", receipt: { order_id: "order_1" } });
    expect(native.createSession).toHaveBeenCalledTimes(1);
    expect(native.complete).toHaveBeenCalledTimes(2);
  });
  function paymentAttempts(states: Record<string, string>) {
    fetchMock.mockImplementation(async (url: string) => ({ ok: true, json: async () => {
      if (url.endsWith('/users/me')) return { id: 123, tags: ['test_user'], site_id: 'MCO' };
      const id = url.split('/').pop()!;
      return { id, status: states[id], live_mode: false, collector_id: 123,
        external_reference: rows[0].id, currency_id: 'COP', transaction_amount: 15000 };
    } }));
  }
  it('completes a later approved payment after rejection and ignores old rejected events', async () => {
    await call(start);
    paymentAttempts({ '41': 'rejected', '42': 'approved' });
    expect((await signedNotify('41')).statusCode).toBe(200);
    expect(rows[0].status).toBe('failed');
    expect((await signedNotify('42')).statusCode).toBe(200);
    expect(rows[0]).toMatchObject({ status: 'paid', payment_id: '42', approved_payment_id: '42' });
    expect(native.complete).toHaveBeenCalledWith(expect.objectContaining({ payment_id: '42' }), '42');
    expect((await signedNotify('41')).statusCode).toBe(200);
    expect((await signedNotify('42')).statusCode).toBe(200);
    expect(rows[0].payment_id).toBe('42');
    expect(native.complete).toHaveBeenCalledTimes(1);
  });
  it('pins approved payment before interrupted completion and prevents replacement', async () => {
    const first = await call(start);
    const states = { '41': 'rejected', '42': 'approved', '43': 'approved' };
    paymentAttempts(states);
    await signedNotify('41');
    native.complete.mockRejectedValueOnce(new Error('interrupted'));
    expect((await signedNotify('42')).statusCode).toBe(503);
    expect(rows[0]).toMatchObject({ status: 'processing', payment_id: '42', approved_payment_id: '42' });
    expect((await signedNotify('41')).statusCode).toBe(200);
    states['42'] = 'rejected';
    expect((await signedNotify('42')).statusCode).toBe(200);
    expect(rows[0].status).toBe('processing');
    expect((await signedNotify('43')).statusCode).toBe(400);
    states['42'] = 'approved';
    const recovered = await call(status, input, {}, { checkout_id: first.body.checkout_id });
    expect(recovered.body).toMatchObject({ status: 'paid', receipt: { order_id: 'order_1' } });
    expect(native.createSession).toHaveBeenCalledTimes(1);
  });
  it("returns disabled without touching commerce", async () => {
    process.env.CHECKOUT_TEST_ENABLED = "0";
    const result = await call(start);
    expect(result.statusCode).toBe(404);
    expect(result.body.error.code).toBe("not_found");
    expect(rows).toHaveLength(0);
    expect(native.createCart).not.toHaveBeenCalled();
  });
});
