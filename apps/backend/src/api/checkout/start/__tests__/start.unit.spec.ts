import { createHash } from "node:crypto";
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { BigNumber } from "@medusajs/framework/utils";
import { MercadoPagoClient } from "../../../../lib/mercadopago/client";
import { HANDLES } from "../../../../scripts/ferready-first15-plan";
import { GET, POST } from "../route";

const token = "a".repeat(64);
const hash = createHash("sha256").update(token).digest("hex");
const handle = HANDLES[0];
const reference = handle.split("-")[0];
const testUrl = "https://www.mercadopago.com.co/checkout/fixture";
const originalEnv = process.env;
let send: jest.SpyInstance<ReturnType<typeof fetch>, Parameters<typeof fetch>>;

beforeEach(() => {
  process.env = {
    NODE_ENV: "development", FERREADY_LOCAL_COMMERCE: "1", FERREADY_LOCAL_CATALOG: "1",
    FERREADY_CHECKOUT_MODE: "preview", DATABASE_URL: "postgres://127.0.0.1:55433/ferready_hive",
  };
  send = jest.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected transport"));
});
afterEach(() => {
  jest.restoreAllMocks();
  process.env = originalEnv;
});

function harness() {
  const binding = { id: `cbs_${hash}`, session_hash: hash, cart_id: "cart-owned", pending_items: { items: [] as unknown[] } };
  const item = { id: "line-owned", product_id: "product", variant_id: "variant", product_handle: handle,
    product_title: "Approved product", quantity: 2, unit_price: 10_000 as number | BigNumber, total: 20_000 as number | BigNumber };
  const cart = { id: "cart-owned", currency_code: "cop", region_id: "region", sales_channel_id: "channel",
    completed_at: null as null | string, metadata: { unrelated: "keep" } as Record<string, unknown>,
    items: [item], subtotal: 20_000 as number | BigNumber, total: 20_000 as number | BigNumber,
    tax_total: 0 as number | BigNumber, shipping_total: 0 as number | BigNumber };
  const product = { id: "product", handle, status: "published", metadata: { reference, approved_by: "reviewer" },
    variants: [{ id: "variant", sku: reference }], sales_channels: [{ id: "channel" }] };
  const listCartSessions = jest.fn(async (filter: { id: string; session_hash: string }) =>
    filter.id === binding.id && filter.session_hash === binding.session_hash ? [binding] : []);
  const graph = jest.fn(async ({ entity }: { entity: string }) => ({ data: entity === "cart" ? [cart] : [product] }));
  const updateCarts = jest.fn(async (_id: string, { metadata }: { metadata: typeof cart.metadata }) => {
    cart.metadata = structuredClone(metadata);
  });
  let queue: Promise<unknown> = Promise.resolve();
  const execute = jest.fn((_key: string, job: () => Promise<unknown>) => {
    const result = queue.then(job);
    queue = result.catch(() => {});
    return result;
  });
  const services = {
    query: { graph }, cart: { updateCarts }, locking: { execute }, selectionCart: { listCartSessions },
    store: { listStores: async () => [{ default_sales_channel_id: "channel" }] },
    region: { listRegions: async () => [{ id: "region", currency_code: "cop" }] },
  };
  const resolve = jest.fn((key: keyof typeof services) => services[key]);
  async function request(method = POST, body: unknown = undefined, session: unknown = token, headers = {}) {
    const req = { headers: { "x-selection-token": session, "x-ferready-checkout-mode": process.env.FERREADY_CHECKOUT_MODE, ...headers }, body, scope: { resolve } } as unknown as MedusaRequest;
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn(), setHeader: jest.fn() };
    await method(req, res as unknown as MedusaResponse);
    expect(res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
    return [res.status.mock.calls[0]?.[0], res.json.mock.calls[0]?.[0]];
  }
  return { binding, cart, item, product, graph, listCartSessions, execute, updateCarts, request, resolve };
}

test.each([
  { FERREADY_CHECKOUT_MODE: "off" }, { NODE_ENV: "production", FERREADY_CHECKOUT_MODE: "test" },
  { FERREADY_LOCAL_COMMERCE: "0", FERREADY_CHECKOUT_MODE: "test" },
  { DATABASE_URL: "postgres://remote.invalid:55433/ferready_hive", FERREADY_CHECKOUT_MODE: "test" },
])("disabled checkout touches neither cart, transport nor credentials: %j", async (overrides) => {
  Object.assign(process.env, overrides);
  const credential = jest.fn();
  Object.defineProperty(process.env, "FERREADY_MERCADOPAGO_TEST_ACCESS_TOKEN", { get: credential });
  const h = harness();
  expect(await h.request(GET)).toEqual([200, { enabled: false }]);
  expect(await h.request()).toEqual([503, { message: "Checkout is unavailable" }]);
  expect(h.resolve).not.toHaveBeenCalled();
  expect(credential).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

test.each([undefined, "preview"])("test backend rejects checkout from expected mode %p before accessing the cart", async mode => {
  enableTest();
  const h = harness();
  const before = JSON.stringify(h.cart.metadata);
  const headers = { "x-ferready-checkout-mode": mode };
  expect(await h.request(GET, undefined, token, headers)).toEqual([200, { enabled: false }]);
  expect(await h.request(POST, undefined, token, headers)).toEqual([503, { message: "Checkout is unavailable" }]);
  expect(h.resolve).not.toHaveBeenCalled();
  expect(h.updateCarts).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  expect(JSON.stringify(h.cart.metadata)).toBe(before);
});

test("only the existing owner can start and the browser cannot send order data", async () => {
  const h = harness();
  expect(await h.request(POST, {}, token.toUpperCase())).toEqual([401, { message: "Session required" }]);
  expect(await h.request(POST, {}, `${token.slice(1)}\n`)).toEqual([401, { message: "Session required" }]);
  for (const body of [null, [], "", { total: 1 }, { cart_id: "cart-owned" }]) {
    expect(await h.request(POST, body)).toEqual([400, { message: "Expected an empty checkout request" }]);
  }
  expect(await h.request(POST, {}, token, { "content-length": "5", "content-type": "application/octet-stream" }))
    .toEqual([400, { message: "Expected an empty checkout request" }]);
  expect(h.resolve).not.toHaveBeenCalled();
  expect(await h.request(POST, {}, "b".repeat(64))).toEqual([404, { message: "Cart not found" }]);
  expect(h.graph).not.toHaveBeenCalled();
  expect(h.updateCarts).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

test("preview builds and validates the real order contract from native prices without network or writes", async () => {
  const credential = jest.fn();
  Object.defineProperty(process.env, "FERREADY_MERCADOPAGO_TEST_ACCESS_TOKEN", { get: credential });
  const createOrder = jest.spyOn(MercadoPagoClient.prototype, "createOrder");
  const h = harness();
  expect(await h.request(GET)).toEqual([200, { enabled: true }]);
  expect(h.resolve).not.toHaveBeenCalled();
  expect(await h.request()).toEqual([200, { mode: "preview", checkout_url: "/checkout/prueba", total: 20_000, currency: "COP" }]);
  expect(h.listCartSessions).toHaveBeenCalledWith({ id: `cbs_${hash}`, session_hash: hash });
  expect(h.execute).toHaveBeenCalledWith(`ferready-cart-session:${hash}`, expect.any(Function), expect.any(Object));
  expect(h.graph).toHaveBeenCalledWith(expect.objectContaining({ entity: "cart", filters: { id: "cart-owned" },
    fields: expect.arrayContaining(["total", "subtotal", "tax_total", "shipping_total", "items.*"]) }));
  expect(createOrder).toHaveBeenCalledWith({
    type: "online", processing_mode: "manual", total_amount: "20000.00", external_reference: expect.any(String),
    items: [{ title: "Approved product", quantity: 2, unit_price: "10000.00" }],
  }, expect.any(String));
  h.item.unit_price = 11_000;
  h.item.total = h.cart.subtotal = h.cart.total = 22_000;
  expect(await h.request(POST, {}, token, { "content-length": "2", "content-type": "application/json" }))
    .toEqual([200, { mode: "preview", checkout_url: "/checkout/prueba", total: 22_000, currency: "COP" }]);
  expect(createOrder).toHaveBeenLastCalledWith(expect.objectContaining({ total_amount: "22000.00",
    items: [{ title: "Approved product", quantity: 2, unit_price: "11000.00" }] }), expect.any(String));
  expect(credential).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  expect(h.updateCarts).not.toHaveBeenCalled();
});

test("accepts Medusa BigNumber totals but does not round a residual tax to zero", async () => {
  const h = harness();
  h.item.unit_price = new BigNumber(10_000);
  h.item.total = h.cart.subtotal = h.cart.total = new BigNumber(20_000);
  h.cart.tax_total = h.cart.shipping_total = new BigNumber(0);
  expect(await h.request()).toEqual([200, { mode: "preview", checkout_url: "/checkout/prueba", total: 20_000, currency: "COP" }]);
  h.cart.tax_total = new BigNumber("0.0000001");
  expect(await h.request()).toEqual([409, { message: "Cart is not ready for checkout" }]);
  expect(send).not.toHaveBeenCalled();
});

const invalidCarts: [string, (fixture: ReturnType<typeof harness>) => void][] = [
  ["pending line", ({ binding }) => binding.pending_items.items.push({ slug: handle, quantity: 1 })],
  ["completed cart", ({ cart }) => { cart.completed_at = "completed"; }],
  ["different currency", ({ cart }) => { cart.currency_code = "usd"; }],
  ["different region", ({ cart }) => { cart.region_id = "another"; }],
  ["nonzero tax", ({ cart }) => { cart.tax_total = 1; }],
  ["nonzero shipping", ({ cart }) => { cart.shipping_total = 1; }],
  ["nonpositive total", ({ cart }) => { cart.total = 0; }],
  ["fractional price", ({ item }) => { item.unit_price = 9_999.5; }],
  ["mismatched line total", ({ item }) => { item.total = 1; }],
  ["unapproved handle", ({ item }) => { item.product_handle = "not-approved"; }],
  ["withdrawn approval", ({ product }) => { product.metadata.approved_by = ""; }],
];
test.each(invalidCarts)("rejects a %s without creating an attempt", async (_label, invalidate) => {
  const createOrder = jest.spyOn(MercadoPagoClient.prototype, "createOrder");
  const h = harness();
  invalidate(h);
  expect(await h.request()).toEqual([409, { message: "Cart is not ready for checkout" }]);
  expect(createOrder).not.toHaveBeenCalled();
  expect(h.updateCarts).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

test.each([undefined, "APP_USR-fixture", "TEST-", "TEST-fixture\n"])("test mode rejects a non-test credential", async (accessToken) => {
  Object.assign(process.env, { FERREADY_CHECKOUT_MODE: "test", FERREADY_MERCADOPAGO_TEST_ACCESS_TOKEN: accessToken });
  const h = harness();
  expect(await h.request(GET)).toEqual([200, { enabled: false }]);
  expect(await h.request()).toEqual([503, { message: "Checkout is unavailable" }]);
  expect(h.resolve).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

function enableTest() {
  Object.assign(process.env, { FERREADY_CHECKOUT_MODE: "test", FERREADY_MERCADOPAGO_TEST_ACCESS_TOKEN: "TEST-fixture" });
}

function providerResponse(init?: RequestInit, id = "ORDTSTFIXTURE") {
  const order = JSON.parse(String(init?.body));
  return Response.json({ id, status: "created", checkout_url: testUrl,
    external_reference: order.external_reference, total_amount: order.total_amount, currency: "COP" });
}

test("test mode durably reserves the attempt, retries the same UUID, reuses the URL and refuses a changed snapshot", async () => {
  enableTest();
  const h = harness();
  let metadataAtTransport: Record<string, unknown> | undefined;
  send.mockImplementationOnce(async () => {
    metadataAtTransport = h.cart.metadata;
    throw new Error("Synthetic lost response with private details");
  }).mockImplementation(async (_input, init) => providerResponse(init));
  expect(await h.request()).toEqual([503, { message: "Checkout is unavailable" }]);
  const success = [200, { mode: "test", checkout_url: testUrl, total: 20_000, currency: "COP" }];
  expect(await Promise.all([h.request(), h.request()])).toEqual([success, success]);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1][1]).toMatchObject({ headers: { Authorization: "Bearer TEST-fixture", "X-Idempotency-Key": expect.any(String) } });
  const sent = (index: number) => new Headers(send.mock.calls[index][1]?.headers).get("X-Idempotency-Key");
  expect(sent(0)).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  expect(metadataAtTransport).toEqual({ unrelated: "keep", ferready_checkout_test_attempt: {
    key: sent(0), fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
  } });
  expect(sent(1)).toBe(sent(0));
  expect(send.mock.calls[1][1]?.body).toBe(send.mock.calls[0][1]?.body);
  expect(h.updateCarts).toHaveBeenCalledTimes(2);
  process.env.FERREADY_MERCADOPAGO_TEST_ACCESS_TOKEN = "TEST-other-fixture";
  expect(await h.request()).toEqual([409, { message: "Cart is not ready for checkout" }]);
  enableTest();
  h.item.quantity = 3;
  h.item.total = h.cart.subtotal = h.cart.total = 30_000;
  expect(await h.request()).toEqual([409, { message: "Cart is not ready for checkout" }]);
  expect(send).toHaveBeenCalledTimes(2);
  expect(h.updateCarts).toHaveBeenCalledTimes(2);
});

test("test mode never returns a live order response or starts another attempt after an ambiguous result", async () => {
  enableTest();
  const h = harness();
  send.mockImplementation(async (_input, init) => providerResponse(init, "ORDLIVEFIXTURE"));
  expect(await h.request()).toEqual([503, { message: "Checkout is unavailable" }]);
  h.item.product_title = "Changed title at the same price";
  expect(await h.request()).toEqual([409, { message: "Cart is not ready for checkout" }]);
  expect(send).toHaveBeenCalledTimes(1);
  expect(h.updateCarts).toHaveBeenCalledTimes(1);
});

test("does not start test transport unless the attempt was saved", async () => {
  enableTest();
  const h = harness();
  h.updateCarts.mockRejectedValueOnce(new Error("Synthetic write failure"));
  expect(await h.request()).toEqual([503, { message: "Checkout is unavailable" }]);
  expect(h.cart.metadata).toEqual({ unrelated: "keep" });
  expect(send).not.toHaveBeenCalled();
});
