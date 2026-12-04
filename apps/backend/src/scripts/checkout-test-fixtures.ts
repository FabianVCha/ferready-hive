import type { ExecArgs } from "@medusajs/framework/types";
import { ContainerRegistrationKeys, Modules, ProductStatus } from "@medusajs/framework/utils";
import { createProductsWorkflow, createRegionsWorkflow, createSalesChannelsWorkflow,
  createStockLocationsWorkflow, createShippingOptionsWorkflow, linkSalesChannelsToStockLocationWorkflow,
  createShippingProfilesWorkflow } from "@medusajs/medusa/core-flows";
import { assertSandboxDatabase, CheckoutError } from "../modules/checkout-test/config";
import { FIXTURE_NAME, SHIPPING_SKU, PROVIDER_ID } from "../workflows/checkout-test/commerce";
import { readTestCatalog, assertTestProduct } from "../modules/checkout-test/catalog";

/** Only creates isolated fixtures. Never selects, publishes, or reprices historical products. */
export default async function initialize({ container }: ExecArgs) {
  if (process.env.CHECKOUT_TEST_ENABLED !== "1") throw new CheckoutError("not_found", 404, "Checkout test is disabled.");
  assertSandboxDatabase();
  const catalog = readTestCatalog();
  const query = container.resolve(ContainerRegistrationKeys.QUERY);
  const link = container.resolve(ContainerRegistrationKeys.LINK);
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER);
  const regions = container.resolve(Modules.REGION);
  const sales = container.resolve(Modules.SALES_CHANNEL);
  const fulfillment = container.resolve(Modules.FULFILLMENT);
  const stock = container.resolve(Modules.STOCK_LOCATION);
  const inventory = container.resolve(Modules.INVENTORY);
  const payment = container.resolve(Modules.PAYMENT);
  if (!(await payment.listPaymentProviders({ id: PROVIDER_ID, is_enabled: true })).length) {
    throw new CheckoutError("unavailable", 503, "The native sandbox payment provider is not registered.");
  }

  let [channel] = await sales.listSalesChannels({ name: FIXTURE_NAME });
  if (!channel) [channel] = (await createSalesChannelsWorkflow(container).run({
    input: { salesChannelsData: [{ name: FIXTURE_NAME, description: "Isolated sandbox fixtures only" }] },
  })).result;

  let [region] = await regions.listRegions({ name: FIXTURE_NAME });
  if (region && region.metadata?.checkout_test !== true) throw new Error("Sandbox region name collision.");
  if (!region) [region] = (await createRegionsWorkflow(container).run({ input: { regions: [{
    name: FIXTURE_NAME, currency_code: "cop", countries: ["co"],
    payment_providers: [PROVIDER_ID], automatic_taxes: false, metadata: { checkout_test: true },
  }] } })).result;

  let [profile] = await fulfillment.listShippingProfiles({ name: FIXTURE_NAME });
  if (!profile) [profile] = (await createShippingProfilesWorkflow(container).run({
    input: { data: [{ name: FIXTURE_NAME, type: "default" }] },
  })).result;
  let [location] = await stock.listStockLocations({ name: FIXTURE_NAME });
  if (!location) [location] = (await createStockLocationsWorkflow(container).run({ input: { locations: [{
    name: FIXTURE_NAME, address: { address_1: "Sandbox warehouse", city: "Bogota", country_code: "co" },
  }] } })).result;

  const ensureLink = async (definition: Parameters<typeof link.create>[0]) => {
    if (!(await link.list(definition)).length) await link.create(definition);
  };
  await ensureLink({ [Modules.STOCK_LOCATION]: { stock_location_id: location.id },
    [Modules.FULFILLMENT]: { fulfillment_provider_id: "manual_manual" } });
  await linkSalesChannelsToStockLocationWorkflow(container).run({ input: { id: location.id, add: [channel.id] } });

  let [set] = await fulfillment.listFulfillmentSets({ name: FIXTURE_NAME }, { relations: ["service_zones"] });
  if (!set) set = await fulfillment.createFulfillmentSets({ name: FIXTURE_NAME, type: "shipping",
    service_zones: [{ name: FIXTURE_NAME, geo_zones: [{ type: "country", country_code: "co" }] }] });
  await ensureLink({ [Modules.STOCK_LOCATION]: { stock_location_id: location.id },
    [Modules.FULFILLMENT]: { fulfillment_set_id: set.id } });

  let [shipping] = await fulfillment.listShippingOptions({ name: FIXTURE_NAME });
  if (shipping && shipping.data?.sku !== SHIPPING_SKU) throw new Error("Sandbox shipping name collision.");
  if (!shipping) [shipping] = (await createShippingOptionsWorkflow(container).run({ input: [{
    name: FIXTURE_NAME, price_type: "flat", provider_id: "manual_manual",
    service_zone_id: set.service_zones[0].id, shipping_profile_id: profile.id,
    data: { sku: SHIPPING_SKU, checkout_test: true },
    type: { label: "Sandbox shipping", description: "Test only; no physical shipment", code: SHIPPING_SKU },
    prices: [{ currency_code: "cop", amount: 5000 }, { region_id: region.id, amount: 5000 }],
    rules: [{ attribute: "enabled_in_store", value: "true", operator: "eq" },
      { attribute: "is_return", value: "false", operator: "eq" }],
  }] })).result;

  // Validate every existing handle AND SKU before creating any policy products.
  const { data: existingProducts } = await query.graph({ entity: "product", filters: { handle: catalog.map(p => p.sku) },
    fields: ["id", "handle", "status", "title", "metadata", "sales_channels.id", "variants.id", "variants.sku",
      "variants.manage_inventory", "variants.allow_backorder"] });
  const { data: existingVariants } = await query.graph({ entity: "product_variant", filters: { sku: catalog.map(p => p.sku) },
    fields: ["id", "sku", "product.id", "product.handle"] });
  for (const policy of catalog) {
    const matches = existingProducts.filter((p: any) => p.handle === policy.sku);
    const variants = existingVariants.filter((v: any) => v.sku === policy.sku);
    if (matches.length > 1 || variants.length > 1 || (!matches.length && variants.length)) {
      throw new Error("Sandbox product handle or SKU collision.");
    }
    if (matches.length) {
      const variant = assertTestProduct(matches[0], policy.sku, channel.id);
      if (variants.length !== 1 || variants[0].id !== variant.id || variants[0].product?.id !== matches[0].id) {
        throw new Error("Sandbox product SKU ownership collision.");
      }
    }
  }
  for (const policy of catalog) {
    if (!existingProducts.some((p: any) => p.handle === policy.sku)) {
      await createProductsWorkflow(container).run({ input: { products: [{
        title: policy.title, handle: policy.sku, status: ProductStatus.PUBLISHED,
        metadata: { checkout_test: true }, shipping_profile_id: profile.id,
        sales_channels: [{ id: channel.id }], options: [{ title: "Type", values: ["Sandbox"] }],
        variants: [{ title: "Sandbox", sku: policy.sku, manage_inventory: true, allow_backorder: false,
          options: { Type: "Sandbox" }, prices: [{ currency_code: "cop", amount: policy.unit_price_cop }] }],
      }] } });
    }
    const { data: variants } = await query.graph({ entity: "product_variant", filters: { sku: policy.sku },
      fields: ["id", "inventory_items.inventory_item_id", "inventory_items.required_quantity"] });
    const variant = variants[0] as any;
    const inventoryItem = variant?.inventory_items?.[0];
    if (variants.length !== 1 || variant.inventory_items?.length !== 1 || !inventoryItem?.inventory_item_id || Number(inventoryItem.required_quantity) !== 1) {
      throw new Error("Native fixture inventory item was not created or is ambiguous.");
    }
    const inventoryId = inventoryItem.inventory_item_id;
    const [level] = await inventory.listInventoryLevels({ inventory_item_id: inventoryId, location_id: location.id });
    if (!level) await inventory.createInventoryLevels({ inventory_item_id: inventoryId, location_id: location.id, stocked_quantity: policy.initial_stock });
  }
  logger.info(`Checkout test fixtures ready: region=${region.id} channel=${channel.id} shipping=${shipping.id}`);
  logger.info(`Checkout test policy: ${catalog.length} products at COP ${catalog[0].unit_price_cop}; shipping COP 5000; new inventory levels only at ${catalog[0].initial_stock}.`);
}
