import { localCatalogContext } from "../ferready-first15-local-context";
import { buildPlan, fingerprint, prepareChanges, requireApprovedBatch } from "../ferready-first15-plan";
import { readFileSync } from "node:fs";
import { eligibleFirst15 } from "../../api/selection-cart/first15-eligibility";
import { HANDLES, SELECTION_MARKER, SELECTION_VERSION } from "../ferready-first15-plan";
import syncProduction from "../ferready-first15";

jest.mock("@medusajs/framework/workflows-sdk", () => ({
  createWorkflow: () => () => ({ run: jest.fn() }),
  transform: jest.fn(),
}));
jest.mock("@medusajs/medusa/core-flows", () => ({}));
jest.mock("@hive-web/catalog-schema", () => ({
  validateCatalog: (catalog: unknown) => ({ ok: true, catalog }),
}));

const batch = requireApprovedBatch(JSON.parse(readFileSync("../../data/project/first15-truper.json", "utf8")).products);
const local = { FERREADY_LOCAL_CATALOG: "1", DATABASE_URL: "postgres://user:password@127.0.0.1:55433/ferready_hive" };

describe("local first15 test pricing", () => {
  it("preserves the production preview reviewed fingerprint", async () => {
    const previous = { ...process.env };
    const log = jest.spyOn(console, "log").mockImplementation(() => {});
    const services: Record<string, unknown> = {
      store: { listStores: async () => [{ id: "store", default_sales_channel_id: "channel" }] },
      sales_channel: { retrieveSalesChannel: async () => ({ is_disabled: false }) },
      product: { listProducts: async () => [], listProductVariants: async () => [] },
      query: {}, pricing: {},
    };
    const release = "a".repeat(40);
    const image = `sha256:${"b".repeat(64)}`;
    try {
      Object.assign(process.env, {
        FERREADY_CATALOG_MODE: "preview", FERREADY_CATALOG_RELEASE: release,
        FERREADY_CATALOG_IMAGE: image, CATALOG_ASSET_ORIGIN: "https://ferready.odelza.com",
      });
      delete process.env.FERREADY_LOCAL_CATALOG;
      await syncProduction({ container: { resolve: (key: string) => services[key] } } as never);
      const expected = fingerprint(buildPlan(batch, [], [], new Map()), {
        release, image, storeId: "store", channelId: "channel", origin: "https://ferready.odelza.com",
      });
      expect(log).toHaveBeenCalledWith(`Reviewed plan SHA-256: ${expected}`);
    } finally {
      process.env = previous;
      log.mockRestore();
    }
  });

  it("creates all visible references as local drafts at COP 10,000 without changing production defaults", () => {
    const context = localCatalogContext(local);
    const plan = buildPlan(batch, [], [], new Map(), context);
    const changes = prepareChanges(plan, "channel", context);
    expect(changes.products.map((product) => product.handle)).toEqual(batch.map((product) => product.handle));
    for (const product of changes.products) {
      expect(product.status).toBe("draft");
      expect(product.thumbnail).toMatch(/^http:\/\/localhost:8000\//);
      expect(product.variants?.[0]).toMatchObject({ prices: [{ currency_code: "cop", amount: 10_000 }] });
    }
    const production = prepareChanges(buildPlan(batch, [], [], new Map()), "channel");
    expect(production.products[0].variants?.[0]).toMatchObject({ prices: [{ amount: 350_000 }] });
    expect(production.products[0].thumbnail).toMatch(/^https:\/\/ferready.odelza.com\//);
    expect(fingerprint(plan, context)).not.toBe(fingerprint(plan, { ...context, price: 350_000 }));
  });

  it.each([
    { ...local, FERREADY_LOCAL_CATALOG: undefined },
    { ...local, DATABASE_URL: "postgres://user:password@remote:55433/ferready_hive" },
    { ...local, DATABASE_URL: "postgres://user:password@127.0.0.1:5432/ferready_hive" },
    { ...local, DATABASE_URL: "postgres://user:password@127.0.0.1:55433/medusa_hive" },
    { ...local, DATABASE_URL: "postgres://user:password@127.0.0.1:55433/ferready_hive?host=remote" },
  ])("rejects nonlocal or ambiguous execution before mutation", (env) => {
    expect(() => localCatalogContext(env)).toThrow("local");
  });

  it("accepts local test prices for selection but retains the production price gate", async () => {
    const previous = { ...process.env };
    const products = HANDLES.map((handle, i) => ({
      id: `product-${i}`, handle, status: "draft",
      metadata: { reference: handle.split("-")[0], approved_by: "owner", pricing_status: "quote_required", [SELECTION_MARKER]: SELECTION_VERSION },
      variants: [{ id: `variant-${i}`, sku: handle.split("-")[0] }],
    }));
    let amount = 10_000;
    const scope = { resolve: (key: string) => ({
      product: { listProducts: async () => products },
      query: { graph: async () => ({ data: products.map((_, i) => ({ variant_id: `variant-${i}`, price_set_id: `set-${i}` })) }) },
      pricing: { listPriceSets: async () => products.map((_, i) => ({ id: `set-${i}`, prices: [{ currency_code: "cop", amount }] })) },
    })[key] };
    try {
      Object.assign(process.env, local);
      expect((await eligibleFirst15(scope as never)).size).toBe(14);
      delete process.env.FERREADY_LOCAL_CATALOG;
      expect((await eligibleFirst15(scope as never)).size).toBe(0);
      amount = 350_000;
      expect((await eligibleFirst15(scope as never)).size).toBe(14);
    } finally {
      process.env = previous;
    }
  });
});
