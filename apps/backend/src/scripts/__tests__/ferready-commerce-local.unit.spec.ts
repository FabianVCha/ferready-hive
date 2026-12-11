import { createRegionsWorkflow, updateProductsWorkflow, updateStoresWorkflow } from "@medusajs/medusa/core-flows";
import prepareLocalCommerce from "../ferready-commerce-local";
import { HANDLES } from "../ferready-first15-plan";

jest.mock("@medusajs/medusa/core-flows", () => ({
  createRegionsWorkflow: jest.fn(), updateProductsWorkflow: jest.fn(), updateStoresWorkflow: jest.fn(),
}));

test("local preparation publishes only approved references and preserves existing currencies", async () => {
  const previous = { ...process.env };
  const write = jest.fn(async () => ({}));
  for (const workflow of [createRegionsWorkflow, updateProductsWorkflow, updateStoresWorkflow]) jest.mocked(workflow).mockReturnValue({ run: write } as never);
  const products = HANDLES.map((handle, i) => ({ id: `product-${i}`, handle, status: "draft",
    metadata: { reference: handle.split("-")[0], approved_by: "owner" }, sales_channels: [{ id: "channel" }],
    variants: [{ id: `variant-${i}`, sku: handle.split("-")[0] }] }));
  const services = { query: { graph: async () => ({ data: products }) },
    store: { listStores: async () => [{ id: "store", default_sales_channel_id: "channel", supported_currencies: [{ currency_code: "eur", is_default: true }] }] },
    region: { listRegions: async () => [] } };
  const args: any = { container: { resolve: (key) => services[key] } };
  try {
    Object.assign(process.env, { FERREADY_LOCAL_COMMERCE: "1", FERREADY_LOCAL_CATALOG: "1", DATABASE_URL: "postgres://local:local@remote:55433/ferready_hive" });
    await expect(prepareLocalCommerce(args)).rejects.toThrow("local");
    expect(write).not.toHaveBeenCalled();
    process.env.DATABASE_URL = "postgres://local:local@127.0.0.1:55433/ferready_hive";
    await prepareLocalCommerce(args);
    expect(write).toHaveBeenCalledWith({ input: { selector: { id: "store" }, update: { supported_currencies: [
      { currency_code: "eur", is_default: true }, { currency_code: "cop", is_default: false },
    ] } } });
    expect(write).toHaveBeenCalledWith({ input: { products: products.map(({ id }) => ({ id, status: "published" })) } });
  } finally { process.env = previous; }
});
