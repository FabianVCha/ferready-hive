import type { MedusaContainer } from "@medusajs/framework/types";
import { ContainerRegistrationKeys, MathBN, Modules, ProductStatus, QueryContext } from "@medusajs/framework/utils";
import { z } from "@medusajs/framework/zod";
import { approvedCommerceReferences, commerceReference } from "./approved-commerce-references";

const regionId = z.string().regex(/^reg_[A-Za-z0-9]{1,80}$/);
const quantity = z.number().int().min(1).max(100);
export const referenceSelectionShape = {
  region_id: regionId,
  items: z.array(z.strictObject({ reference: commerceReference, quantity })).min(1).max(20),
};
export const referenceSelection = z.strictObject(referenceSelectionShape)
  .refine(({ items }) => new Set(items.map(({ reference }) => reference)).size === items.length);
const variantSelection = z.strictObject({
  region_id: regionId,
  items: z.array(z.strictObject({
    variant_id: z.string().regex(/^variant_[A-Za-z0-9]{1,80}$/), quantity,
  })).min(1).max(20),
}).refine(({ items }) => new Set(items.map(({ variant_id }) => variant_id)).size === items.length);
export const quoteSelection = z.union([variantSelection, referenceSelection]);

type QuoteVariant = {
  id: string;
  sku?: string | null;
  manage_inventory: boolean;
  allow_backorder: boolean;
  product?: {
    handle?: string;
    status: string;
    metadata?: Record<string, unknown> | null;
    sales_channels?: { id: string }[];
  } | null;
  calculated_price?: {
    raw_calculated_amount?: { value?: string } | null;
    currency_code: string;
    is_calculated_price_tax_inclusive: boolean;
  } | null;
  inventory_items?: { inventory_item_id: string; required_quantity: number }[];
};

export class CommerceQuoteError extends Error {
  constructor(readonly status: number, readonly code: string, message: string,
    readonly variantId?: string, readonly reference?: string) {
    super(message);
  }
}

export function positiveCopMinor(amount: unknown): number | undefined {
  if (typeof amount !== "string" || !/^\d{1,14}(?:\.\d+)?$/.test(amount)) return;
  const minor = MathBN.mult(amount, 100);
  if (minor.isInteger() && minor.gt(0) && minor.lte(Number.MAX_SAFE_INTEGER)) return minor.toNumber();
}

export async function quoteCommerce(scope: MedusaContainer, channelId: string, input: z.infer<typeof quoteSelection>) {
  const query = scope.resolve(ContainerRegistrationKeys.QUERY);
  const [region] = await scope.resolve(Modules.REGION).listRegions(
    { id: input.region_id }, { relations: ["countries"] },
  );
  if (region?.currency_code !== "cop" || region.metadata?.checkout_test ||
      !region.countries?.some(({ iso_2 }) => iso_2 === "co")) {
    throw new CommerceQuoteError(400, "invalid_region", "A commercial Colombian region is required.");
  }

  const { data: locations } = await query.graph({
    entity: "sales_channel_locations",
    fields: ["stock_location_id"],
    filters: { sales_channel_id: channelId },
  });
  const locationIds = [...new Set(locations.map((location) => location.stock_location_id))];
  if (!locationIds.length || locationIds.some((id) => typeof id !== "string" || !id)) {
    throw new CommerceQuoteError(409, "stock_unavailable", "The sales channel has no available stock locations.");
  }

  const approved = "reference" in input.items[0] ? approvedCommerceReferences() : undefined;
  const quoted = await Promise.all(input.items.map(async (item) => {
    const reference = "reference" in item ? item.reference : undefined;
    const membership = reference ? approved?.get(reference) : undefined;
    const variantId = "variant_id" in item ? item.variant_id : undefined;
    const referenceUnavailable = () =>
      new CommerceQuoteError(409, "reference_unavailable", "The approved reference is unavailable for sale.", undefined, reference);
    if (reference && !membership) throw referenceUnavailable();
    const { data } = await query.graph({
      entity: "variant",
      fields: ["id", "sku", "product.handle", "product.status", "product.metadata", "product.sales_channels.id",
        "manage_inventory", "allow_backorder", "inventory_items.inventory_item_id",
        "inventory_items.required_quantity", "calculated_price.raw_calculated_amount",
        "calculated_price.currency_code", "calculated_price.is_calculated_price_tax_inclusive"],
      filters: variantId ? { id: variantId } : { sku: reference },
      pagination: { take: 2 },
      context: { calculated_price: QueryContext({
        region_id: region.id, currency_code: "cop", sales_channel_id: channelId, quantity: item.quantity,
      }) },
    });
    const variant = data.length === 1 ? data[0] as QuoteVariant : undefined;
    const product = variant?.product;
    if (!variant || (variantId && variant.id !== variantId) || product?.status !== ProductStatus.PUBLISHED ||
        product.metadata?.checkout_test || !product.sales_channels?.some(({ id }) => id === channelId)) {
      if (reference) throw referenceUnavailable();
      throw new CommerceQuoteError(409, "variant_unavailable", "The variant is unavailable for sale.", variantId);
    }
    if (membership && (variant.sku !== reference || product.handle !== membership.handle ||
        product.metadata?.reference !== reference || product.metadata?.approved_by !== membership.approved_by ||
        product.metadata?.approved_at !== membership.approved_at)) {
      throw referenceUnavailable();
    }
    const price = variant.calculated_price;
    const unitAmount = positiveCopMinor(price?.raw_calculated_amount?.value);
    if (product.metadata?.pricing_status !== "approved" || price?.currency_code !== "cop" ||
        unitAmount === undefined || typeof price.is_calculated_price_tax_inclusive !== "boolean" ||
        !Number.isSafeInteger(unitAmount * item.quantity)) {
      throw new CommerceQuoteError(409, "price_unavailable", "The variant has no valid commercial price.", variant.id, reference);
    }
    if (variant.manage_inventory !== true || variant.allow_backorder !== false || !variant.inventory_items?.length) {
      throw new CommerceQuoteError(409, "stock_unavailable", "The variant has no confirmed commercial stock.", variant.id, reference);
    }

    return {
      inventoryItems: variant.inventory_items,
      line: {
        variant_id: variant.id,
        ...(reference ? { reference } : {}),
        quantity: item.quantity,
        unit_amount_minor: unitAmount,
        line_amount_minor: unitAmount * item.quantity,
        is_tax_inclusive: price.is_calculated_price_tax_inclusive,
      },
    };
  }));

  // Multiple variants may consume the same inventory item. Check their combined
  // demand rather than quoting every line against the same available units.
  const demand = new Map<string, ReturnType<typeof MathBN.mult>>();
  for (const { inventoryItems, line } of quoted) {
    const seen = new Set<string>();
    for (const { inventory_item_id: id, required_quantity: required } of inventoryItems) {
      if (typeof id !== "string" || !id || seen.has(id) || !Number.isFinite(required) || required <= 0) {
        throw new CommerceQuoteError(409, "stock_unavailable", "The variant has invalid inventory links.", line.variant_id, line.reference);
      }
      seen.add(id);
      demand.set(id, MathBN.add(demand.get(id) ?? 0, MathBN.mult(required, line.quantity)));
    }
  }

  const inventory = scope.resolve(Modules.INVENTORY);
  await Promise.all([...demand].map(async ([id, needed]) => {
    const available = await inventory.retrieveAvailableQuantity(id, locationIds);
    if (available == null || !MathBN.convert(available).isFinite() || !MathBN.gte(available, needed)) {
      throw new CommerceQuoteError(409, "stock_unavailable", "The selected quantities are unavailable.");
    }
  }));

  const items = quoted.map(({ line }) => line);
  const itemsAmount = items.reduce((sum, item) => sum + item.line_amount_minor, 0);
  if (!Number.isSafeInteger(itemsAmount)) {
    throw new CommerceQuoteError(409, "price_unavailable", "The merchandise total is out of range.");
  }
  return { region_id: region.id, sales_channel_id: channelId, currency_code: "cop", items, items_amount_minor: itemsAmount };
}
