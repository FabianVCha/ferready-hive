import { createHash } from "node:crypto";
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import type { UpdateCartDataDTO } from "@medusajs/framework/types";
import { BigNumber, ContainerRegistrationKeys } from "@medusajs/framework/utils";
import { MercadoPagoClient } from "../../../../lib/mercadopago/client";
import { ATTEMPTS, type PaymentAttempt } from "../../../../modules/mercadopago-webhook/attempts";
import { HANDLES } from "../../../../scripts/ferready-first15-plan";
import { GET, POST } from "../route";
import middlewares from "../../../middlewares";

test.each([['entity.parse.failed', 400], ['entity.too.large', 413]])(
  'rejects checkout body parser errors without echoing contact data (%s)', (type, status) => {
    const error = Object.assign(new Error("private checkout input"), { type });
    const req = { method: "POST", path: "/checkout/start" } as MedusaRequest;
    const res = { setHeader: jest.fn(), status: jest.fn().mockReturnThis(), json: jest.fn() };
    if (!middlewares.errorHandler) throw new Error("Expected checkout error handler");
    middlewares.errorHandler(error, req, res as unknown as MedusaResponse, jest.fn());
    expect(res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
    expect(res.status).toHaveBeenCalledWith(status);
    expect(res.json).toHaveBeenCalledWith({ message: "Invalid checkout contact" });
  },
);

const token = "a".repeat(64);
const hash = createHash("sha256").update(token).digest("hex");
const handle = HANDLES[0];
const reference = handle.split("-")[0];
const checkoutUrl = "https://www.mercadopago.com.co/checkout/fixture";
const accessToken = "fixture.v1+opaque/part=";
const localOrderConfig = {
  payment_method: { max_installments: 1 },
  online: {
    success_url: "http://localhost:8000/pago/exito", failure_url: "http://localhost:8000/pago/error",
    pending_url: "http://localhost:8000/pago/pendiente", auto_return: "approved",
  },
};
const attemptKey = "ferready_checkout_test_attempt";
const address = { state: "Bogotá D.C.", city: "Bogotá", street_name: "Calle de Ejemplo", street_number: "# 12-34",
  neighborhood: "Barrio de Prueba", zip_code: "110111", complement: "Interior 5" };
const contact = { email: "payer.fixture@example.com", address };
const shippingAddress = { province: address.state, city: address.city, address_1: "Calle de Ejemplo # 12-34",
  address_2: "Barrio de Prueba, Interior 5", postal_code: address.zip_code, country_code: "co" };
const badRequest = [400, { message: "Invalid checkout contact" }];
const conflict = [409, { message: "Cart is not ready for checkout" }];
const originalEnv = process.env;
let send: jest.SpyInstance<ReturnType<typeof fetch>, Parameters<typeof fetch>>;
let log: jest.SpyInstance;

beforeEach(() => {
  process.env = {
    NODE_ENV: "development", FERREADY_LOCAL_COMMERCE: "1", FERREADY_LOCAL_CATALOG: "1",
    FERREADY_CHECKOUT_MODE: "mercadopago", DATABASE_URL: "postgres://127.0.0.1:55433/ferready_hive",
    MERCADOPAGO_ACCESS_TOKEN: accessToken, STOREFRONT_ORIGIN: "http://localhost:8000",
  };
  send = jest.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected transport"));
  log = jest.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => {
  jest.restoreAllMocks();
  process.env = originalEnv;
});

function harness(db?: (table: string) => unknown) {
  const binding = { id: `cbs_${hash}`, session_hash: hash, cart_id: "cart-owned", pending_items: { items: [] as unknown[] } };
  const item = { id: "line-owned", product_id: "product", variant_id: "variant", product_handle: handle,
    product_title: "Approved product", quantity: 2, unit_price: 10_000 as number | BigNumber, total: 20_000 as number | BigNumber };
  const cart = { id: "cart-owned", currency_code: "cop", region_id: "region", sales_channel_id: "channel",
    email: null as string | null, shipping_address: null as UpdateCartDataDTO["shipping_address"],
    completed_at: null as null | string, metadata: { unrelated: "keep" } as Record<string, unknown>,
    items: [item], subtotal: 20_000 as number | BigNumber, total: 20_000 as number | BigNumber,
    tax_total: 0 as number | BigNumber, shipping_total: 0 as number | BigNumber };
  const product = { id: "product", handle, status: "published", metadata: { reference, approved_by: "reviewer" },
    variants: [{ id: "variant", sku: reference }], sales_channels: [{ id: "channel" }] };
  const listCartSessions = jest.fn(async (filter: { id: string; session_hash: string }) =>
    filter.id === binding.id && filter.session_hash === binding.session_hash ? [binding] : []);
  const graph = jest.fn(async ({ entity }: { entity: string }) => ({ data: entity === "cart" ? [cart] : [product] }));
  let queue: Promise<unknown> = Promise.resolve();
  let locked = false;
  const updateCarts = jest.fn(async (_id: string, update: UpdateCartDataDTO) => {
    if (!locked) throw new Error("Cart write outside the session lock");
    if (update.metadata) cart.metadata = structuredClone(update.metadata);
    if (update.email !== undefined) cart.email = update.email;
    if (update.shipping_address !== undefined) cart.shipping_address = structuredClone(update.shipping_address);
  });
  const execute = jest.fn((_key: string, job: () => Promise<unknown>) => {
    const result = queue.then(async () => {
      locked = true;
      try { return await job(); } finally { locked = false; }
    });
    queue = result.catch(() => {});
    return result;
  });
  const services = {
    query: { graph }, cart: { updateCarts }, locking: { execute }, selectionCart: { listCartSessions },
    store: { listStores: async () => [{ default_sales_channel_id: "channel" }] },
    region: { listRegions: async () => [{ id: "region", currency_code: "cop" }] },
    [ContainerRegistrationKeys.PG_CONNECTION]: db,
  };
  const resolve = jest.fn((key: keyof typeof services) => services[key]);
  async function request(method = POST, body: unknown = contact, session: unknown = token, headers = {}) {
    const req = { headers: { "x-selection-token": session, "content-type": "application/json", ...headers },
      body, scope: { resolve } } as unknown as MedusaRequest;
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn(), setHeader: jest.fn() };
    await method(req, res as unknown as MedusaResponse);
    expect(res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
    return [res.status.mock.calls[0]?.[0], res.json.mock.calls[0]?.[0]];
  }
  return { binding, cart, item, product, graph, listCartSessions, execute, updateCarts, request, resolve };
}

test.each([
  { FERREADY_CHECKOUT_MODE: "preview" }, { FERREADY_CHECKOUT_MODE: "test" }, { FERREADY_CHECKOUT_MODE: "off" },
  { NODE_ENV: "production" }, { NODE_ENV: "test" }, { FERREADY_LOCAL_COMMERCE: "0" }, { FERREADY_LOCAL_CATALOG: "0" },
  { DATABASE_URL: "postgres://remote.invalid:55433/ferready_hive" },
  { STOREFRONT_ORIGIN: undefined }, { STOREFRONT_ORIGIN: "" },
  { STOREFRONT_ORIGIN: "http://storefront.example.test" },
  { STOREFRONT_ORIGIN: "https://user:secret@storefront.example.test/path?x=1#fragment" },
])("disabled checkout touches neither cart, transport nor credentials: %j", async (overrides) => {
  Object.assign(process.env, overrides);
  const credential = jest.fn(() => accessToken);
  const legacyCredential = jest.fn(() => "TEST-fixture");
  Object.defineProperty(process.env, "MERCADOPAGO_ACCESS_TOKEN", { get: credential });
  Object.defineProperty(process.env, "FERREADY_MERCADOPAGO_TEST_ACCESS_TOKEN", { get: legacyCredential });
  const createOrder = jest.spyOn(MercadoPagoClient.prototype, "createOrder");
  const h = harness();
  expect(await h.request(GET)).toEqual([200, { enabled: false }]);
  expect(await h.request()).toEqual([503, { message: "Checkout is unavailable" }]);
  expect(h.resolve).not.toHaveBeenCalled();
  expect(credential).not.toHaveBeenCalled();
  expect(legacyCredential).not.toHaveBeenCalled();
  expect(h.updateCarts).not.toHaveBeenCalled();
  expect(h.cart.metadata).toEqual({ unrelated: "keep" });
  expect(createOrder).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

test.each([{}, { "x-ferready-checkout-mode": "off" }])("only server configuration controls availability: %j", async headers => {
  const h = harness();
  expect(await h.request(GET, undefined, undefined, headers)).toEqual([200, { enabled: true }]);
  expect(await h.request(POST, undefined, null, headers)).toEqual([401, { message: "Session required" }]);
  process.env.FERREADY_CHECKOUT_MODE = "off";
  const staleHeaders = { "x-ferready-checkout-mode": "mercadopago" };
  expect(await h.request(GET, undefined, undefined, staleHeaders)).toEqual([200, { enabled: false }]);
  expect(await h.request(POST, undefined, token, staleHeaders)).toEqual([503, { message: "Checkout is unavailable" }]);
  expect(h.resolve).not.toHaveBeenCalled();
  expect(h.updateCarts).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  expect(h.cart.metadata).toEqual({ unrelated: "keep" });
});

test("local diagnostics distinguish availability and provider failures without logging provider bodies or secrets", async () => {
  const secret = "private-provider-fixture";
  const cases = [
    {
      response: Response.json({ errors: [{ code: "required_properties", details: secret }, { code: secret }] }, { status: 400 }),
      code: "http_error", providerStatus: 400, providerCodes: ["required_properties"],
    },
    { response: new Response(secret, { status: 422 }), code: "http_error", providerStatus: 422 },
    { response: Response.json({ detail: secret }, { status: 201 }), code: "invalid_response", providerStatus: 201 },
    { response: null, code: "unavailable", providerStatus: undefined },
  ];
  const h = harness();
  expect(await h.request(GET)).toEqual([200, { enabled: true }]);
  expect(send).not.toHaveBeenCalled();
  expect(log.mock.calls).toEqual([["[checkout:medusa]", { method: "GET", stage: "availability", status: 200, enabled: true }]]);
  for (const { response, code, providerStatus, providerCodes } of cases) {
    log.mockClear();
    if (response) send.mockImplementationOnce(async () => {
      expect(h.cart.email).toBe(contact.email);
      expect(h.cart.shipping_address).toEqual(shippingAddress);
      return response;
    });
    else send.mockRejectedValueOnce(new Error(secret));
    expect(await h.request()).toEqual([503, { message: "Checkout is unavailable" }]);
    expect(log.mock.calls).toEqual([
      ["[checkout:mercadopago] POST /v1/orders body (redacted)", JSON.stringify({
        type: "online", processing_mode: "manual", total_amount: "20000", external_reference: "[redacted]",
        payer: { email: "[redacted]", address: "[redacted]" },
        config: localOrderConfig,
        items: [{ title: "[redacted]", quantity: 2, unit_price: "10000" }],
      })],
      ["[checkout:medusa]", {
        method: "POST", stage: "mercadopago", status: 503, code, providerStatus,
        ...(providerCodes !== undefined ? { providerCodes } : {}),
      }],
    ]);
  }
  log.mockClear();
  process.env.NODE_ENV = "production";
  expect(await h.request(GET)).toEqual([200, { enabled: false }]);
  expect(log).not.toHaveBeenCalled();
});

test("only the existing owner can start and the browser cannot send order data", async () => {
  const h = harness();
  expect(await h.request(POST, contact, token.toUpperCase())).toEqual([401, { message: "Session required" }]);
  expect(await h.request(POST, contact, `${token.slice(1)}\n`)).toEqual([401, { message: "Session required" }]);
  expect(h.resolve).not.toHaveBeenCalled();
  expect(await h.request(POST, contact, "b".repeat(64))).toEqual([404, { message: "Cart not found" }]);
  expect(h.graph).not.toHaveBeenCalled();
  expect(h.updateCarts).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

test("stores department and city and sends a hosted order without missing street details", async () => {
  const h = harness();
  const locality = { state: address.state, city: address.city };
  send.mockImplementationOnce(async (_url, init) => {
    expect(h.cart.email).toBe(contact.email);
    expect(h.cart.shipping_address).toEqual({ country_code: "co", province: locality.state, city: locality.city });
    expect(JSON.parse(String(init?.body)).payer).toEqual({ email: contact.email, address: locality });
    return providerResponse(init);
  });
  expect(await h.request(POST, { email: contact.email, address: locality }))
    .toEqual([200, { mode: "mercadopago", checkout_url: checkoutUrl, total: 20_000, currency: "COP" }]);
  expect(send).toHaveBeenCalledTimes(1);
});

test("rejects invalid contact or media type before resolving any services and logs no values", async () => {
  const h = harness();
  const invalid = [null, [], "", "{", {}, { email: contact.email }, { address },
    { ...contact, cart_id: "cart-owned" }, { ...contact, total: 1 }, { ...contact, region_id: "region" },
    { ...contact, email: "first..last@example.com" }, { ...contact, email: "payer@example" },
    { ...contact, email: `\n${contact.email}` }, { ...contact, email: `${"a".repeat(250)}@example.com` },
    ...["state", "city"].map(key =>
      ({ ...contact, address: Object.fromEntries(Object.entries(address).filter(([name]) => name !== key)) }),
    ),
    ...Object.keys(address).flatMap(key => [
      { ...contact, address: { ...address, [key]: " " } },
      { ...contact, address: { ...address, [key]: 42 } },
    ]),
    ...[{ country_code: "co" }, { zip_code: "11011" }, { zip_code: "1101111" }, { zip_code: "11A111" },
      { state: "State\u2028another line" }, { street_name: "Street\0name" }, { neighborhood: "n".repeat(512) },
      { complement: null }, { complement: "  " }, { complement: "Floor\nRoom" },
    ].map(overrides => ({ ...contact, address: { ...address, ...overrides } })),
  ];
  for (const body of invalid) expect(await h.request(POST, body)).toEqual(badRequest);
  for (const type of [undefined, "application/octet-stream", "application/x-www-form-urlencoded", "application/problem+json"]) {
    expect(await h.request(POST, contact, token, { "content-type": type })).toEqual(badRequest);
  }
  expect(h.resolve).not.toHaveBeenCalled();
  expect(h.updateCarts).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  expect(log.mock.calls).toEqual(Array.from({ length: invalid.length + 4 }, () =>
    ["[checkout:medusa]", { method: "POST", stage: "request_payload", status: 400 }]));
});

test.each([
  { id: "ORDFIXTURE", url: checkoutUrl, unitPrice: 10_000 },
  { id: "ORDTSTFIXTURE", url: "https://sandbox.mercadopago.com.co/checkout/fixture", unitPrice: 11_000 },
])("uses the opaque token and Medusa prices, and caches $id", async ({ id, url, unitPrice }) => {
  const legacyCredential = jest.fn(() => "TEST-fixture");
  Object.defineProperty(process.env, "FERREADY_MERCADOPAGO_TEST_ACCESS_TOKEN", { get: legacyCredential });
  const h = harness();
  const total = unitPrice * h.item.quantity;
  h.item.unit_price = unitPrice;
  h.item.total = h.cart.subtotal = h.cart.total = total;
  send.mockImplementation(async (_input, init) => providerResponse(init, { id, url }));
  expect(await h.request(GET)).toEqual([200, { enabled: true }]);
  expect(h.resolve).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  const success = [200, { mode: "mercadopago", checkout_url: url, total, currency: "COP" }];
  const padded = { email: ` ${contact.email} `, address: Object.fromEntries(
    Object.entries(address).reverse().map(([key, value]) => [key, ` ${value} `])) };
  expect(await h.request(POST, padded, token, { "content-type": "application/json; charset=utf-8" })).toEqual(success);
  expect(h.listCartSessions).toHaveBeenCalledWith({ id: `cbs_${hash}`, session_hash: hash });
  expect(h.execute).toHaveBeenCalledWith(`ferready-cart-session:${hash}`, expect.any(Function), expect.any(Object));
  expect(h.graph).toHaveBeenCalledWith(expect.objectContaining({ entity: "cart", filters: { id: "cart-owned" },
    fields: expect.arrayContaining(["total", "subtotal", "tax_total", "shipping_total", "items.*"]) }));
  const init = send.mock.calls[0][1];
  const headers = new Headers(init?.headers);
  expect(headers.get("Authorization")).toBe(`Bearer ${accessToken}`);
  expect(JSON.parse(String(init?.body))).toEqual({
    type: "online", processing_mode: "manual", total_amount: `${total}`, external_reference: headers.get("X-Idempotency-Key"),
    payer: contact,
    config: localOrderConfig,
    items: [{ title: "Approved product", quantity: 2, unit_price: `${unitPrice}` }],
  });
  expect(h.updateCarts).toHaveBeenNthCalledWith(1, "cart-owned", {
    email: contact.email, shipping_address: shippingAddress,
    metadata: { unrelated: "keep", [attemptKey]: { key: headers.get("X-Idempotency-Key"), fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/) } },
  });
  expect(h.cart.metadata[attemptKey]).toMatchObject({ destination: { id, url } });
  expect(await h.request()).toEqual(success);
  expect(send).toHaveBeenCalledTimes(1);
  expect(h.updateCarts).toHaveBeenCalledTimes(2);
  expect(legacyCredential).not.toHaveBeenCalled();
});

test("accepts an omitted complement, still saves the neighborhood and reads decimal provider totals", async () => {
  const h = harness();
  const { complement: _complement, ...addressWithoutComplement } = address;
  send.mockImplementation(async (_input, init) => providerResponse(init, { amount: "20000.00" }));
  expect(await h.request(POST, { email: contact.email, address: addressWithoutComplement }))
    .toEqual([200, { mode: "mercadopago", checkout_url: checkoutUrl, total: 20_000, currency: "COP" }]);
  expect(h.cart.shipping_address).toEqual({ ...shippingAddress, address_2: address.neighborhood });
  expect(JSON.parse(String(send.mock.calls[0][1]?.body)).payer).toEqual({ email: contact.email, address: addressWithoutComplement });
});

test("accepts Medusa BigNumber totals but does not round a residual tax to zero", async () => {
  const h = harness();
  h.item.unit_price = new BigNumber(10_000);
  h.item.total = h.cart.subtotal = h.cart.total = new BigNumber(20_000);
  h.cart.tax_total = h.cart.shipping_total = new BigNumber(0);
  send.mockImplementation(async (_input, init) => providerResponse(init));
  expect(await h.request()).toEqual([200, { mode: "mercadopago", checkout_url: checkoutUrl, total: 20_000, currency: "COP" }]);
  h.cart.tax_total = new BigNumber("0.0000001");
  expect(await h.request()).toEqual([409, { message: "Cart is not ready for checkout" }]);
  expect(send).toHaveBeenCalledTimes(1);
  expect(h.updateCarts).toHaveBeenCalledTimes(2);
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

test.each([undefined, "", "with space", "with\ttab", "with\r\nnewline", "with\0control", "with\u0100nonbyte"])("rejects missing, empty or header-unsafe tokens: %p", async (value) => {
  process.env.MERCADOPAGO_ACCESS_TOKEN = value;
  const legacyCredential = jest.fn(() => "TEST-fixture");
  Object.defineProperty(process.env, "FERREADY_MERCADOPAGO_TEST_ACCESS_TOKEN", { get: legacyCredential });
  const h = harness();
  expect(await h.request(GET)).toEqual([200, { enabled: false }]);
  expect(await h.request()).toEqual([503, { message: "Checkout is unavailable" }]);
  expect(h.resolve).not.toHaveBeenCalled();
  expect(legacyCredential).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

function providerResponse(init?: RequestInit, { id = "ORDTSTFIXTURE", url = checkoutUrl, amount }: { id?: string; url?: string; amount?: string } = {}) {
  const order = JSON.parse(String(init?.body));
  return Response.json({ id, status: "created", checkout_url: url,
    external_reference: order.external_reference, total_amount: amount ?? order.total_amount, currency: "COP" });
}

test.each([
  { id: "NOTANORDER", url: checkoutUrl },
  { id: "ORDFIXTURE", url: "http://www.mercadopago.com.co/fixture" },
  { id: "ORDFIXTURE", url: "https://www.mercadopago.com.co.invalid/fixture" },
  { id: "ORDFIXTURE", url: "https://user@www.mercadopago.com.co/fixture" },
  { id: "ORDFIXTURE", url: "https://www.mercadopago.com.co:444/fixture" },
])("refuses an invalid cached destination %j without transport or writes", async destination => {
  const h = harness();
  send.mockImplementation(async (_input, init) => providerResponse(init));
  expect(await h.request()).toEqual([200, { mode: "mercadopago", checkout_url: checkoutUrl, total: 20_000, currency: "COP" }]);
  h.cart.metadata[attemptKey] = { ...(h.cart.metadata[attemptKey] as object), destination };
  expect(await h.request()).toEqual([409, { message: "Cart is not ready for checkout" }]);
  expect(send).toHaveBeenCalledTimes(1);
  expect(h.updateCarts).toHaveBeenCalledTimes(2);
  expect(h.cart.metadata[attemptKey]).toMatchObject({ destination });
});

test.each([false, true])("refuses buyer changes to any frozen field, cached: %p", async cached => {
  const h = harness();
  if (cached) send.mockImplementationOnce(async (_input, init) => providerResponse(init));
  else send.mockResolvedValueOnce(Response.json({ errors: [{ code: "required_properties" }] }, { status: 400 }));
  expect((await h.request())[0]).toBe(cached ? 200 : 503);
  const original = structuredClone(h.cart.metadata);
  h.updateCarts.mockClear();
  expect(await h.request(POST, { ...contact, email: "other-fixture@example.com" })).toEqual(conflict);
  for (const key of Object.keys(address)) {
    const value = key === "zip_code" ? "110112" : "Changed";
    expect(await h.request(POST, { ...contact, address: { ...address, [key]: value } })).toEqual(conflict);
  }
  const { complement: _complement, ...addressWithoutComplement } = address;
  expect(await h.request(POST, { ...contact, address: addressWithoutComplement })).toEqual(conflict);
  expect(send).toHaveBeenCalledTimes(1);
  expect(h.updateCarts).not.toHaveBeenCalled();
  expect(h.cart).toMatchObject({ metadata: original, email: contact.email, shipping_address: shippingAddress });
});

test.each([undefined, { id: "ORDFIXTURE", url: checkoutUrl }])("never re-keys a v1 attempt: %p", async destination => {
  const h = harness();
  const digest = (value: string) => createHash("sha256").update(value).digest("hex");
  const fingerprint = digest(JSON.stringify(["v1", "cart-owned", "region", "channel", digest(accessToken), {
    total: 20_000, lines: [{ id: "line-owned", handle, variant: "variant", title: "Approved product", quantity: 2, unitPrice: 10_000 }],
  }]));
  const legacy = { key: "362134f7-e3a7-4c57-9f11-51050fcc5c68", fingerprint, destination };
  h.cart.metadata[attemptKey] = legacy;
  expect(await h.request()).toEqual(conflict);
  expect(h.updateCarts).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  expect(h.cart).toMatchObject({ metadata: { [attemptKey]: legacy }, email: null, shipping_address: null });
});

test.each([
  ["v2", undefined], ["v2", { id: "ORDFIXTURE", url: checkoutUrl }],
  ["v3", undefined], ["v3", { id: "ORDFIXTURE", url: checkoutUrl }],
] as const)("does not reuse a %s attempt without return URLs: %p", async (version, destination) => {
  const h = harness();
  const digest = (value: string) => createHash("sha256").update(value).digest("hex");
  const fingerprint = digest(JSON.stringify([version, "cart-owned", "region", "channel", digest(accessToken), {
    total: 20_000, lines: [{ id: "line-owned", handle, variant: "variant", title: "Approved product", quantity: 2, unitPrice: 10_000 }],
    payerEmail: contact.email, payerAddress: address,
  }]));
  const previous = { key: "362134f7-e3a7-4c57-9f11-51050fcc5c68", fingerprint, destination };
  h.cart.metadata[attemptKey] = previous;
  h.cart.email = contact.email;
  h.cart.shipping_address = shippingAddress;
  expect(await h.request()).toEqual(conflict);
  expect(h.updateCarts).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  expect(h.cart).toMatchObject({ metadata: { [attemptKey]: previous }, email: contact.email, shipping_address: shippingAddress });
});

test("uses the configured HTTPS origin and never reuses an attempt with a different origin", async () => {
  const origin = "https://ferready.odelza.com";
  process.env.STOREFRONT_ORIGIN = `${origin}/`;
  const h = harness();
  send.mockImplementationOnce(async (_input, init) => providerResponse(init));
  expect((await h.request())[0]).toBe(200);
  expect(JSON.parse(String(send.mock.calls[0][1]?.body)).config.online).toEqual({
    success_url: `${origin}/pago/exito`, failure_url: `${origin}/pago/error`,
    pending_url: `${origin}/pago/pendiente`, auto_return: "approved",
  });
  process.env.STOREFRONT_ORIGIN = origin;
  expect((await h.request())[0]).toBe(200);
  process.env.STOREFRONT_ORIGIN = "http://localhost:8000";
  expect(await h.request()).toEqual(conflict);
  expect(send).toHaveBeenCalledTimes(1);
  expect(h.updateCarts).toHaveBeenCalledTimes(2);
});

test("durably reserves one attempt, retries the same UUID, reuses the URL and refuses a changed token or snapshot", async () => {
  process.env.MERCADOPAGO_ACCESS_TOKEN = "TEST-fixture";
  const h = harness();
  let metadataAtTransport: Record<string, unknown> | undefined;
  send.mockImplementationOnce(async () => {
    metadataAtTransport = h.cart.metadata;
    throw new Error("Synthetic lost response with private details");
  }).mockImplementation(async (_input, init) => providerResponse(init));
  expect(await h.request()).toEqual([503, { message: "Checkout is unavailable" }]);
  const success = [200, { mode: "mercadopago", checkout_url: checkoutUrl, total: 20_000, currency: "COP" }];
  expect(await Promise.all([h.request(), h.request()])).toEqual([success, success]);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1][1]).toMatchObject({ headers: { Authorization: "Bearer TEST-fixture", "X-Idempotency-Key": expect.any(String) } });
  const sent = (index: number) => new Headers(send.mock.calls[index][1]?.headers).get("X-Idempotency-Key");
  expect(sent(0)).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  expect(metadataAtTransport).toEqual({ unrelated: "keep", [attemptKey]: {
    key: sent(0), fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
  } });
  expect(sent(1)).toBe(sent(0));
  expect(send.mock.calls[1][1]?.body).toBe(send.mock.calls[0][1]?.body);
  expect(JSON.parse(String(send.mock.calls[1][1]?.body)).config).toEqual(localOrderConfig);
  expect(h.updateCarts).toHaveBeenCalledTimes(2);
  process.env.MERCADOPAGO_ACCESS_TOKEN = "TEST-other-fixture";
  expect(await h.request()).toEqual([409, { message: "Cart is not ready for checkout" }]);
  process.env.MERCADOPAGO_ACCESS_TOKEN = "TEST-fixture";
  h.item.quantity = 3;
  h.item.total = h.cart.subtotal = h.cart.total = 30_000;
  expect(await h.request()).toEqual([409, { message: "Cart is not ready for checkout" }]);
  expect(send).toHaveBeenCalledTimes(2);
  expect(h.updateCarts).toHaveBeenCalledTimes(2);
});

test.each([{ id: "INVALIDFIXTURE" }, { url: "https://mercadopago.com.co.invalid/fixture" }])("rejects a malformed order response %j without starting another attempt after an ambiguous result", async destination => {
  const h = harness();
  send.mockImplementation(async (_input, init) => providerResponse(init, destination));
  expect(await h.request()).toEqual([503, { message: "Checkout is unavailable" }]);
  h.item.product_title = "Changed title at the same price";
  expect(await h.request()).toEqual([409, { message: "Cart is not ready for checkout" }]);
  expect(send).toHaveBeenCalledTimes(1);
  expect(h.updateCarts).toHaveBeenCalledTimes(1);
});

test("does not start transport unless the attempt was saved", async () => {
  const h = harness();
  h.updateCarts.mockRejectedValueOnce(new Error("Synthetic write failure"));
  expect(await h.request()).toEqual([503, { message: "Checkout is unavailable" }]);
  expect(h.cart).toMatchObject({ metadata: { unrelated: "keep" }, email: null, shipping_address: null });
  expect(send).not.toHaveBeenCalled();
});

test("a configured reconciliation seller fails closed on durable reservation failure before POST", async () => {
  process.env.MERCADOPAGO_RECONCILIATION_SELLER_ID = "900000001";
  const h = harness();
  send.mockImplementation(async (_input, init) => providerResponse(init, { id: "ORDFIXTURE" }));
  expect(await h.request()).toEqual([503, { message: "Checkout is unavailable" }]);
  expect(h.resolve.mock.calls.flat()).toContain(ContainerRegistrationKeys.PG_CONNECTION);
  expect(send).not.toHaveBeenCalled();
});

test("configured checkout reserves before POST, compares retries and binds the returned ID before redirect", async () => {
  const seller = "900000001";
  process.env.MERCADOPAGO_RECONCILIATION_SELLER_ID = seller;
  let row: Partial<PaymentAttempt> | undefined;
  const table = jest.fn((name: string) => {
    expect(name).toBe(ATTEMPTS);
    return {
      insert: (candidate: PaymentAttempt) => ({ onConflict: () => ({ ignore: async () => { row ??= { ...candidate, state: "reserved" }; } }) }),
      where: ({ external_reference }: { external_reference: string }) => ({
        first: async () => row?.external_reference === external_reference ? row : undefined,
        whereNull: () => ({ update: async (binding: Partial<PaymentAttempt>) => {
          if (!row || row.external_reference !== external_reference || row.provider_order_id) return 0;
          row = { ...row, ...binding };
          return 1;
        } }),
      }),
    };
  });
  const h = harness(table);
  const success = [200, { mode: "mercadopago", checkout_url: checkoutUrl, total: 20_000, currency: "COP" }];
  send.mockRejectedValueOnce(new Error("synthetic lost create response")).mockImplementationOnce(async (_input, init) => {
    expect(row).toMatchObject({ state: "reserved", external_reference: new Headers(init?.headers).get("X-Idempotency-Key"),
      cart_id: h.cart.id, fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/), expected_amount: "20000", currency: "COP", expected_seller: seller,
      cart_snapshot: { region_id: h.cart.region_id, sales_channel_id: h.cart.sales_channel_id,
        lines: [{ id: h.item.id, product_id: h.item.product_id, variant: h.item.variant_id, handle, title: h.item.product_title, quantity: 2, unitPrice: 10000 }],
        contact },
    });
    return Response.json({ ...await providerResponse(init, { id: "ORDFIXTURE" }).json(), type: "online", user_id: seller, country_code: "COL" });
  });
  expect(await h.request()).toEqual([503, { message: "Checkout is unavailable" }]);
  const saved = row!;
  row = { ...saved, expected_amount: "21000" };
  expect(await h.request()).toEqual(conflict);
  expect(send).toHaveBeenCalledTimes(1);
  row = saved;
  expect(await h.request()).toEqual(success);
  expect(row).toMatchObject({ provider_order_id: "ordfixture", provider_order_id_raw: "ORDFIXTURE", state: "reserved" });
  expect(await h.request()).toEqual(success);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[0][1]).toMatchObject({ body: send.mock.calls[1][1]?.body });
  expect(log.mock.calls.flat()).not.toContain("[checkout:mercadopago] POST /v1/orders body (redacted)");
  delete process.env.MERCADOPAGO_RECONCILIATION_SELLER_ID;
  expect(await h.request()).toEqual(conflict);
  expect(send).toHaveBeenCalledTimes(2);
});

test("a reconciliation seller does not turn on the public production checkout", async () => {
  process.env.MERCADOPAGO_RECONCILIATION_SELLER_ID = "900000001";
  process.env.NODE_ENV = "production";
  const h = harness();
  expect(await h.request(GET)).toEqual([200, { enabled: false }]);
  expect(await h.request()).toEqual([503, { message: "Checkout is unavailable" }]);
  expect(h.resolve).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

test("production opens hosted checkout on the owned COP cart without local flags", async () => {
  process.env = {
    NODE_ENV: "production", FERREADY_CHECKOUT_MODE: "mercadopago",
    STOREFRONT_ORIGIN: "https://storefront.example.test", MERCADOPAGO_ACCESS_TOKEN: accessToken,
    MERCADOPAGO_WEBHOOK_SECRET: "synthetic-signing", MERCADOPAGO_RECONCILIATION_SELLER_ID: "900000001",
  };
  let row: PaymentAttempt | undefined;
  const h = harness(() => ({
    insert: (attempt: PaymentAttempt) => ({ onConflict: () => ({ ignore: async () => { row ??= attempt; } }) }),
    where: () => ({ first: async () => row, whereNull: () => ({ update: async () => 1 }) }),
  }));
  send.mockImplementation(async (_url, init) => {
    const order = JSON.parse(String(init?.body));
    expect(row).toMatchObject({ expected_amount: "20000", expected_seller: "900000001" });
    expect(order.config.online.success_url).toBe("https://storefront.example.test/pago/exito");
    return Response.json({ ...await providerResponse(init, { id: "ORDFIXTURE" }).json(),
      type: "online", user_id: "900000001", country_code: "COL" });
  });
  expect(await h.request(GET)).toEqual([200, { enabled: true }]);
  expect(await h.request()).toEqual([200, { mode: "mercadopago", checkout_url: checkoutUrl, total: 20000, currency: "COP" }]);
  expect(send).toHaveBeenCalledTimes(1);
});

test.each([
  { MERCADOPAGO_WEBHOOK_SECRET: "" }, { MERCADOPAGO_RECONCILIATION_SELLER_ID: "" },
  { MERCADOPAGO_ACCESS_TOKEN: "TEST-fixture" }, { STOREFRONT_ORIGIN: "http://localhost:8000" },
])("production rejects incomplete or non-live checkout configuration: %j", async overrides => {
  process.env = {
    NODE_ENV: "production", FERREADY_CHECKOUT_MODE: "mercadopago", STOREFRONT_ORIGIN: "https://storefront.example.test",
    MERCADOPAGO_ACCESS_TOKEN: accessToken, MERCADOPAGO_WEBHOOK_SECRET: "synthetic-signing",
    MERCADOPAGO_RECONCILIATION_SELLER_ID: "900000001", ...overrides,
  };
  const h = harness();
  expect(await h.request(GET)).toEqual([200, { enabled: false }]);
  expect(await h.request()).toEqual([503, { message: "Checkout is unavailable" }]);
  expect(h.resolve).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});
