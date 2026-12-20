import { GET, POST } from "../route";
import { HANDLES } from "../../../scripts/ferready-first15-plan";
import { createCartWorkflow, addToCartWorkflow, updateLineItemInCartWorkflow } from "@medusajs/medusa/core-flows";

jest.mock("@medusajs/medusa/core-flows", () => ({
  createCartWorkflow: jest.fn(), addToCartWorkflow: jest.fn(), updateLineItemInCartWorkflow: jest.fn(),
}));

const slug = HANDLES[0];
const token = "a".repeat(64);
const local = {
  FERREADY_LOCAL_COMMERCE: "1", FERREADY_LOCAL_CATALOG: "1",
  DATABASE_URL: "postgres://local:local@127.0.0.1:55433/ferready_hive",
};
const originalEnv = { ...process.env };
beforeEach(() => { Object.assign(process.env, local); jest.clearAllMocks(); });
afterEach(() => { process.env = { ...originalEnv }; });

function harness() {
  const bindings: any[] = [];
  const carts: Record<string, any> = {};
  let price = 10_000;
  let legacy: any[] = [];
  const product = { id: "product", handle: slug, status: "published", metadata: { reference: slug.split("-")[0], approved_by: "reviewer" },
    sales_channels: [{ id: "channel" }], variants: [{ id: "variant", sku: slug.split("-")[0], calculated_price: { calculated_amount: price } }] };
  const service = {
    listCartSessions: jest.fn(async ({ id }) => bindings.filter((row) => row.id === id)),
    createCartSessions: jest.fn(async (row) => { bindings.push(row); return row; }),
    updateCartSessions: jest.fn(async (row) => { Object.assign(bindings.find((item) => item.id === row.id), row); }),
    listSelectionLines: jest.fn(async ({ session_hash }) => legacy.filter((row) => row.session_hash === session_hash)),
  };
  const query = { graph: jest.fn(async ({ entity, filters }) => {
    if (entity === "product") return { data: [{ ...product, variants: [{ ...product.variants[0], calculated_price: { calculated_amount: price } }] }] };
    const cart = carts[filters.id];
    return { data: cart ? [{ ...cart, subtotal: cart.items.reduce((n, i) => n + i.quantity * i.unit_price, 0),
      total: cart.items.reduce((n, i) => n + i.quantity * i.unit_price, 0), tax_total: 0, shipping_total: 0,
      items: cart.items.map((item) => ({ ...item, total: item.quantity * item.unit_price })) }] : [] };
  }) };
  jest.mocked(createCartWorkflow).mockImplementation(() => ({ run: jest.fn(async ({ input }) => {
    const id = `cart-${Object.keys(carts).length}`;
    carts[id] = { id, currency_code: "cop", region_id: "region", sales_channel_id: "channel", items: (input.items ?? []).map((item, i) => ({ ...item, id: `line-${i}`, product_handle: slug, unit_price: price })) };
    return { result: carts[id] };
  }) }) as never);
  jest.mocked(addToCartWorkflow).mockImplementation(() => ({ run: jest.fn(async ({ input }) => {
    carts[input.cart_id].items.push({ ...input.items[0], id: "new-line", product_handle: slug, unit_price: price });
  }) }) as never);
  jest.mocked(updateLineItemInCartWorkflow).mockImplementation(() => ({ run: jest.fn(async ({ input }) => {
    const cart = carts[input.cart_id];
    if (!input.update.quantity) cart.items = cart.items.filter((item) => item.id !== input.item_id);
    else Object.assign(cart.items.find((item) => item.id === input.item_id), { quantity: input.update.quantity, unit_price: price });
  }) }) as never);
  let queue = Promise.resolve();
  const locking = { execute: jest.fn((_key, job) => { const result = queue.then(job); queue = result.catch(() => {}); return result; }) };
  const services = { selectionCart: service, query, locking,
    region: { listRegions: async () => [{ id: "region", currency_code: "cop" }] },
    store: { listStores: async () => [{ default_sales_channel_id: "channel" }] } };
  const req: any = { headers: { "x-selection-token": token }, body: {}, scope: { resolve: (key) => services[key] } };
  const res: any = { status: jest.fn(), json: jest.fn(), setHeader: jest.fn() }; res.status.mockReturnValue(res);
  const response = () => res.json.mock.calls.at(-1)?.[0];
  return { req, res, response, bindings, carts, service, setPrice: (value) => { price = value; }, setLegacy: (rows) => { legacy = rows; }, product };
}

test("native cart uses server prices, absolute retries, reload, removal and isolated sessions", async () => {
  const h = harness();
  h.req.body = { slug, quantity: 2 };
  await Promise.all([POST(h.req, h.res), POST(h.req, h.res)]);
  expect(h.response().totals.total).toBe(20_000);
  expect(h.response().items).toHaveLength(1);
  expect(h.bindings).toHaveLength(1);
  h.setPrice(12_000); h.req.body.quantity = 3;
  await POST(h.req, h.res);
  await GET(h.req, h.res);
  expect(h.response().totals.total).toBe(36_000);
  h.req.headers["x-selection-token"] = "b".repeat(64);
  await GET(h.req, h.res);
  expect(h.response().items).toEqual([]);
  h.req.headers["x-selection-token"] = token; h.req.body.quantity = 0;
  await POST(h.req, h.res); await GET(h.req, h.res);
  expect(h.response().items).toEqual([]);
  expect(h.response().checkout_allowed).toBe(false);
});

test("legacy migration happens once and never resurrects a removed line", async () => {
  const h = harness();
  const { createHash } = await import("node:crypto");
  h.setLegacy([{ session_hash: createHash("sha256").update(token).digest("hex"), slug, quantity: 2 }]);
  await GET(h.req, h.res);
  expect(h.response().totals.total).toBe(20_000);
  h.req.body = { slug, quantity: 0 };
  await POST(h.req, h.res); await GET(h.req, h.res);
  expect(h.response().items).toEqual([]);
  expect(h.service.createCartSessions).toHaveBeenCalledTimes(1);
});

test("invalid input and unapproved variants cannot write a native cart", async () => {
  const h = harness();
  h.req.body = { slug, quantity: 1, price: 1 };
  await POST(h.req, h.res);
  expect(h.res.status).toHaveBeenLastCalledWith(400);
  h.req.body = { slug: "not-approved", quantity: 1 };
  await POST(h.req, h.res);
  expect(h.res.status).toHaveBeenLastCalledWith(404);
  expect(createCartWorkflow).not.toHaveBeenCalled();
  process.env.DATABASE_URL = "postgres://local:local@remote:55433/ferready_hive";
  await GET(h.req, h.res);
  expect(h.res.status).toHaveBeenLastCalledWith(503);
  expect(h.bindings).toEqual([]);
});

test("unavailable historical selections stay visible and removable without invented prices", async () => {
  const h = harness();
  const { createHash } = await import("node:crypto");
  h.setLegacy([{ session_hash: createHash("sha256").update(token).digest("hex"), slug: "historical-tool", quantity: 2 }]);
  await GET(h.req, h.res);
  expect(h.response().items).toEqual([{ slug: "historical-tool", quantity: 2, unit_price: null, total: null }]);
  h.req.body = { slug: "historical-tool", quantity: 1 };
  await POST(h.req, h.res);
  expect(h.response().items[0].quantity).toBe(1);
  h.req.body.quantity = 0;
  await POST(h.req, h.res); await GET(h.req, h.res);
  expect(h.response().items).toEqual([]);
});

test("production uses Medusa prices and refuses to create carts on unpublished or unpriced products", async () => {
  process.env = {
    NODE_ENV: "production", FERREADY_CHECKOUT_MODE: "mercadopago", STOREFRONT_ORIGIN: "https://storefront.example.test",
    MERCADOPAGO_ACCESS_TOKEN: "synthetic-access", MERCADOPAGO_WEBHOOK_SECRET: "synthetic-signing",
    MERCADOPAGO_RECONCILIATION_SELLER_ID: "900000001",
  };
  const h = harness();
  h.req.body = { slug, quantity: 1 };
  h.product.status = "draft";
  await POST(h.req, h.res);
  expect(h.res.status).toHaveBeenLastCalledWith(404);
  h.product.status = "published";
  h.setPrice(0);
  await POST(h.req, h.res);
  expect(h.res.status).toHaveBeenLastCalledWith(404);
  expect(createCartWorkflow).not.toHaveBeenCalled();
  h.setPrice(25_000);
  await POST(h.req, h.res);
  expect(h.response()).toMatchObject({ mode: "commerce", totals: { total: 25_000, currency_code: "cop" } });
  expect(h.bindings).toHaveLength(1);
});
