import initialize from "../checkout-test-fixtures";
import { createProductsWorkflow } from "@medusajs/medusa/core-flows";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
jest.mock("@medusajs/medusa/core-flows", () => ({
  createProductsWorkflow: jest.fn(), createRegionsWorkflow: jest.fn(), createSalesChannelsWorkflow: jest.fn(),
  createStockLocationsWorkflow: jest.fn(), createShippingOptionsWorkflow: jest.fn(),
  linkSalesChannelsToStockLocationWorkflow: jest.fn(() => ({ run: jest.fn() })), createShippingProfilesWorkflow: jest.fn(),
}));

describe("sandbox fixture guard", () => {
  let previous: NodeJS.ProcessEnv;
  beforeEach(() => { previous = { ...process.env }; process.env.CHECKOUT_TEST_ENABLED = "1"; });
  afterEach(() => { process.env = previous; });
  it.each([
    "postgres://test:test@production/ferready_checkout_test",
    "postgres://test:test@localhost/medusa",
    "postgres://test:test@checkout-test-db/production",
  ])("rejects unsafe database before resolving native services: %s", async url => {
    process.env.DATABASE_URL = url;
    const resolve = jest.fn();
    await expect(initialize({ container: { resolve } } as any)).rejects.toThrow("isolated sandbox database");
    expect(resolve).not.toHaveBeenCalled();
  });
  it("does not initialize fixtures when disabled", async () => {
    process.env.CHECKOUT_TEST_ENABLED = "0";
    process.env.DATABASE_URL = "postgres://test:test@localhost/ferready_checkout_test";
    const resolve = jest.fn();
    await expect(initialize({ container: { resolve } } as any)).rejects.toThrow("disabled");
    expect(resolve).not.toHaveBeenCalled();
  });
});

describe("native fixture initialization", () => {
  const source = JSON.parse(readFileSync(resolve(process.cwd(), "../../data/project/first15-truper.json"), "utf8")).products;
  let previous: NodeJS.ProcessEnv;
  let products: any[];
  let levels: any[];
  let container: any;
  let create: jest.Mock;
  beforeEach(() => {
    previous = { ...process.env };
    Object.assign(process.env, { CHECKOUT_TEST_ENABLED: "1", DATABASE_URL: "postgres://test:test@localhost/ferready_checkout_test" });
    products = [];
    levels = [];
    create = jest.fn(async ({ input }: any) => {
      for (const p of input.products) products.push({ ...p, id: p.handle,
        variants: p.variants.map((v: any) => ({ ...v, id: v.sku, inventory_items: [{ inventory_item_id: `inv_${v.sku}`, required_quantity: 1 }] })) });
      return { result: products };
    });
    (createProductsWorkflow as unknown as jest.Mock).mockReturnValue({ run: create });
    const services: any = {
      query: { graph: jest.fn(async ({ entity, filters }: any) => ({ data: entity === "product_variant" ?
        products.flatMap(p => p.variants.map((v: any) => ({ ...v, product: p }))).filter(v => [filters.sku].flat().includes(v.sku)) :
        entity === "product" ? products.filter(p => [filters.handle].flat().includes(p.handle)) : [] })) },
      link: { list: async () => [true], create: jest.fn() }, logger: { info: jest.fn() },
      region: { listRegions: async () => [{ id: "region", currency_code: "cop", metadata: { checkout_test: true } }] },
      sales_channel: { listSalesChannels: async () => [{ id: "channel" }] },
      fulfillment: { listShippingProfiles: async () => [{ id: "profile" }], listFulfillmentSets: async () => [{ id: "set", service_zones: [{ id: "zone" }] }],
        listShippingOptions: async () => [{ id: "shipping", data: { sku: "ferready-checkout-test-shipping" } }] },
      stock_location: { listStockLocations: async () => [{ id: "location" }] },
      product: { listProducts: async ({ handle }: any) => products.filter(p => [handle].flat().includes(p.handle)) },
      inventory: { listInventoryLevels: async (filter: any) => levels.filter(l => l.inventory_item_id === filter.inventory_item_id && l.location_id === filter.location_id),
        createInventoryLevels: jest.fn(async (level: any) => { levels.push({ ...level }); return level; }) },
      payment: { listPaymentProviders: async () => [{ id: "pp_mercadopago_checkout-test" }] },
    };
    container = { resolve: (key: string) => services[key] };
  });
  afterEach(() => { process.env = previous; jest.clearAllMocks(); });
  it("creates fourteen published isolated products and new inventory levels at ten", async () => {
    await initialize({ container } as any);
    expect(products).toHaveLength(14);
    expect(products.map(p => [p.handle, p.title])).toEqual(source.map((p: any) => [`checkout-test-${p.reference}`, p.title]));
    for (const p of products) {
      expect(p).toMatchObject({ status: "published", metadata: { checkout_test: true }, sales_channels: [{ id: "channel" }] });
      expect(p.variants[0]).toMatchObject({ sku: p.handle, manage_inventory: true, allow_backorder: false, prices: [{ currency_code: "cop", amount: 5000 }] });
    }
    expect(levels).toHaveLength(14);
    expect(levels.every(l => l.stocked_quantity === 10 && l.location_id === "location")).toBe(true);
  });
  it("does not replenish consumed stock, touch legacy stock or mutate historical drafts on rerun", async () => {
    await initialize({ container } as any);
    levels[0].stocked_quantity = 3;
    products.push({ handle: "historical", status: "draft", variants: [] });
    levels.push({ inventory_item_id: "legacy", location_id: "location", stocked_quantity: 100 });
    const before = JSON.stringify({ products, levels });
    create.mockClear();
    await initialize({ container } as any);
    expect(JSON.stringify({ products, levels })).toBe(before);
    expect(create).not.toHaveBeenCalled();
  });
  it.each(["metadata", "channel", "status", "inventory", "backorder", "sku"])("rejects collision without changing existing products/levels: %s", async field => {
    await initialize({ container } as any);
    if (field === "metadata") products[0].metadata = {};
    if (field === "channel") products[0].sales_channels.push({ id: "normal" });
    if (field === "status") products[0].status = "draft";
    if (field === "inventory") products[0].variants[0].manage_inventory = false;
    if (field === "backorder") products[0].variants[0].allow_backorder = true;
    if (field === "sku") products[0].variants[0].sku = "wrong";
    const before = JSON.stringify({ products, levels });
    create.mockClear();
    await expect(initialize({ container } as any)).rejects.toThrow();
    expect(JSON.stringify({ products, levels })).toBe(before);
    expect(create).not.toHaveBeenCalled();
  });
});
