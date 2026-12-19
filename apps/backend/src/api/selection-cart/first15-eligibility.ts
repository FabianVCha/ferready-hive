import type { MedusaContainer } from "@medusajs/framework/types";
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils";
import { HANDLES, SELECTION_MARKER, SELECTION_VERSION } from "../../scripts/ferready-first15-plan";
import { selectionCatalogContext } from "../../scripts/ferready-first15-local-context";

// An ambiguous identifier is ineligible; it must never select the last row.
function uniqueBy<T>(rows: T[], keyFor: (row: T) => string) {
  const index = new Map<string, T | null>();
  for (const row of rows) {
    const key = keyFor(row);
    if (key) index.set(key, index.has(key) ? null : row);
  }
  return index;
}

export async function eligibleFirst15(scope: MedusaContainer): Promise<Map<string, string>> {
  const { price } = selectionCatalogContext();
  const products = await scope.resolve(Modules.PRODUCT).listProducts(
    { handle: HANDLES },
    { select: ["id", "handle", "status", "metadata"], relations: ["variants"], take: HANDLES.length + 1 },
  );
  const eligibility = new Map<string, string>();
  const productsByHandle = uniqueBy(products, (product) => product.handle);
  const variantsById = uniqueBy(products.flatMap((product) => product.variants ?? []), (variant) => variant.id);
  const candidates = HANDLES.flatMap((handle) => {
    const product = productsByHandle.get(handle);
    if (!product) return [];
    const [variant] = product.variants ?? [];
    const reference = handle.split("-")[0];
    if (product.status !== "draft" || product.metadata?.reference !== reference ||
        !product.metadata.approved_by || product.metadata.pricing_status !== "quote_required" ||
        product.metadata[SELECTION_MARKER] !== SELECTION_VERSION ||
        product.variants?.length !== 1 || variant?.sku !== reference || !variantsById.get(variant.id)) return [];
    return [{ handle, productId: product.id, variantId: variant.id }];
  });
  if (candidates.length === 0) return eligibility;

  const query = scope.resolve(ContainerRegistrationKeys.QUERY);
  const { data: links } = await query.graph({
    entity: "product_variant_price_set",
    fields: ["variant_id", "price_set_id"],
    filters: { variant_id: candidates.map(({ variantId }) => variantId) },
  });
  const linksByVariant = uniqueBy(links, (link) => link.variant_id);
  const linksByPriceSet = uniqueBy(links, (link) => link.price_set_id);
  const priceSetIds = [...linksByPriceSet.keys()].filter((id) => linksByPriceSet.get(id));
  if (priceSetIds.length === 0) return eligibility;

  const priceSets = await scope.resolve(Modules.PRICING).listPriceSets(
    { id: priceSetIds },
    { relations: ["prices", "prices.price_rules", "prices.price_list"], take: HANDLES.length + 1 },
  );
  const priceSetsById = uniqueBy(priceSets, (set) => set.id);
  for (const { handle, productId, variantId } of candidates) {
    const link = linksByVariant.get(variantId);
    if (!link || !linksByPriceSet.get(link.price_set_id)) continue;
    const set = priceSetsById.get(link.price_set_id);
    if (!set) continue;
    const cop = set.prices?.filter(({ currency_code }) => currency_code === "cop") ?? [];
    const [base] = cop;
    const list = base as { price_list?: unknown; price_list_id?: string } | undefined;
    if (cop.length !== 1 || Number(base.amount) !== price ||
        base.min_quantity != null || base.max_quantity != null || base.price_rules?.length ||
        list?.price_list || list?.price_list_id) continue;
    eligibility.set(handle, productId);
  }
  return eligibility;
}
