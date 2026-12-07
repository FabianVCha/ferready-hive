import type { ExecArgs } from "@medusajs/framework/types";
import { ContainerRegistrationKeys, MedusaError, Modules, ProductStatus } from "@medusajs/framework/utils";
import {
  createProductsWorkflow, createRegionsWorkflow, createStockLocationsWorkflow,
  linkSalesChannelsToApiKeyWorkflow, linkSalesChannelsToStockLocationWorkflow,
} from "@medusajs/medusa/core-flows";
import { approvedCommerceReferences } from "../lib/approved-commerce-references";
import { HANDLES, PRICE_COP, SELECTION_MARKER, SELECTION_VERSION } from "./ferready-first15-plan";

export default async function createFixtures({ container }: ExecArgs) {
  const database = new URL(process.env.DATABASE_URL ?? "");
  const pilot = database.pathname === "/commerce_pilot_test";
  if (database.hostname !== "127.0.0.1" || (!pilot && database.pathname !== "/commerce_quote_test") || database.username !== "test") {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "Expected the disposable commerce quote database.");
  }
  const unitPrice = pilot ? 270_000 : Number(process.env.COMMERCE_PILOT_PRICE_COP ?? 15.25);
  const stockedQuantity = pilot ? 20 : Number(process.env.COMMERCE_PILOT_STOCK ?? 2);
  const unitAmountMinor = Math.round(unitPrice * 100);
  if (!Number.isSafeInteger(unitAmountMinor) || unitAmountMinor <= 0 ||
      !Number.isInteger(stockedQuantity) || stockedQuantity < 1 || stockedQuantity > 99) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Invalid disposable pilot price or stock.");
  }

  const channelName = pilot ? "Bogotá commerce pilot (test only)" : "Quote fixture channel";
  const channel = await container.resolve(Modules.SALES_CHANNEL).createSalesChannels({ name: channelName });
  const { result: [region] } = await createRegionsWorkflow(container).run({
    input: { regions: [{ name: "Quote fixture region", currency_code: "cop", countries: ["co"] }] },
  });
  const { result: [inScope, unlinked] } = await createStockLocationsWorkflow(container).run({
    input: { locations: [
      { name: "Bogotá pilot warehouse (test only)", address: { country_code: "co", city: "Bogotá", address_1: "Local test fixture" } },
      ...(pilot ? [] : [{ name: "Unlinked quote fixture location" }]),
    ] },
  });
  await linkSalesChannelsToStockLocationWorkflow(container).run({ input: { id: inScope.id, add: [channel.id] } });

  const key = await container.resolve(Modules.API_KEY).createApiKeys({
    title: "Quote fixture key", type: "publishable", created_by: "commerce-quote-test",
  });
  await linkSalesChannelsToApiKeyWorkflow(container).run({ input: { id: key.id, add: [channel.id] } });

  const approvedReferences = approvedCommerceReferences();
  const approved = approvedReferences.get("104412");
  if (!approved) throw new MedusaError(MedusaError.Types.NOT_FOUND, "The approved pilot reference is missing.");
  const remaining = [...approvedReferences.values()].filter(({ reference }) => reference !== approved.reference);
  const [draft, excluded, missing, additional] = remaining;
  const draftSlugs = remaining.map(({ handle }) => handle).sort();
  if (pilot && (draftSlugs.length !== 13 || ![approved.handle, ...draftSlugs].every((handle) => HANDLES.includes(handle)))) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "The pilot fixtures do not match the approved selection policy.");
  }
  const { result: [product, , , second] } = await createProductsWorkflow(container).run({
    input: { products: (pilot ? [approved, ...remaining] : [approved, draft, excluded, additional]).map((entry) => {
      const selectionOnly = pilot && entry !== approved;
      return {
        title: `Fixture reference ${entry.reference}`, handle: entry.handle,
        status: selectionOnly || entry === draft ? ProductStatus.DRAFT : ProductStatus.PUBLISHED,
        metadata: { ...entry, pricing_status: selectionOnly ? "quote_required" : "approved",
          ...(selectionOnly ? { [SELECTION_MARKER]: SELECTION_VERSION } : {}) },
        sales_channels: !pilot && entry === excluded ? [] : [{ id: channel.id }],
        options: [{ title: "Type", values: ["Standard"] }],
        variants: [{
          title: "Standard", sku: entry.reference, options: { Type: "Standard" },
          manage_inventory: !selectionOnly, allow_backorder: false,
          prices: [{ currency_code: "cop", amount: entry === approved ? unitPrice : selectionOnly ? PRICE_COP : 15.25 }],
        }],
      };
    }) },
  });
  const variant = product.variants![0];
  const secondVariant = pilot ? undefined : second.variants![0];
  const query = container.resolve(ContainerRegistrationKeys.QUERY);
  const { data: records } = await query.graph({
    entity: "variant", fields: ["id", "inventory_items.inventory_item_id"],
    filters: { id: secondVariant ? [variant.id, secondVariant.id] : [variant.id] },
  });
  const inventoryItemId = records.find(({ id }) => id === variant.id)?.inventory_items?.[0]?.inventory_item_id;
  const secondInventoryId = records.find(({ id }) => id === secondVariant?.id)?.inventory_items?.[0]?.inventory_item_id;
  if (!inventoryItemId || (!pilot && !secondInventoryId)) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "Fixture variant has no inventory item.");
  }
  await container.resolve(Modules.INVENTORY).createInventoryLevels([
    { inventory_item_id: inventoryItemId, location_id: inScope.id, stocked_quantity: stockedQuantity },
    ...(unlinked && secondInventoryId ? [
      { inventory_item_id: inventoryItemId, location_id: unlinked.id, stocked_quantity: 10 },
      { inventory_item_id: secondInventoryId, location_id: inScope.id, stocked_quantity: 1 },
    ] : []),
  ]);

  console.log(`COMMERCE_QUOTE_FIXTURES=${JSON.stringify({
    region_id: region.id, sales_channel_id: channel.id, variant_id: variant.id, key: key.token,
    reference: approved.reference, slug: approved.handle, channelName, draftSlugs,
    ...(pilot ? {} : {
      draftReference: draft.reference, unlinkedReference: excluded.reference, missingReference: missing.reference,
      secondReference: additional.reference, secondVariantId: secondVariant?.id,
    }),
    unitAmountMinor, stockedQuantity,
  })}`);
}
