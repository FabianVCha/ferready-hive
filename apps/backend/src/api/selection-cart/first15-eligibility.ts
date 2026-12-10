import type { MedusaContainer } from "@medusajs/framework/types";
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils";
import { HANDLES, SELECTION_MARKER, SELECTION_VERSION } from "../../scripts/ferready-first15-plan";
import { selectionCatalogContext } from "../../scripts/ferready-first15-local-context";

// One incomplete or changed reference keeps the whole batch informational.
export async function eligibleFirst15(scope: MedusaContainer): Promise<Map<string, string>> {
  const { price } = selectionCatalogContext();
  const products = await scope.resolve(Modules.PRODUCT).listProducts(
    { handle: HANDLES },
    { select: ["id", "handle", "status", "metadata"], relations: ["variants"], take: HANDLES.length + 1 },
  );
  const eligibility = new Map<string, string>();
  const variants = new Set<string>();
  if (products.length !== HANDLES.length) return eligibility;
  for (const product of products) {
    const [variant] = product.variants ?? [];
    const reference = product.handle.split("-")[0];
    if (!HANDLES.includes(product.handle) || eligibility.has(product.handle) ||
        product.status !== "draft" || product.metadata?.reference !== reference ||
        !product.metadata.approved_by || product.metadata.pricing_status !== "quote_required" ||
        product.metadata[SELECTION_MARKER] !== SELECTION_VERSION ||
        product.variants?.length !== 1 || variant?.sku !== reference) return new Map();
    eligibility.set(product.handle, product.id);
    variants.add(variant.id);
  }

  const query = scope.resolve(ContainerRegistrationKeys.QUERY);
  const { data: links } = await query.graph({
    entity: "product_variant_price_set",
    fields: ["variant_id", "price_set_id"],
    filters: { variant_id: [...variants] },
  });
  const priceSetIds = [...new Set(links.map((link) => String(link.price_set_id)))];
  if (links.length !== HANDLES.length || priceSetIds.length !== HANDLES.length ||
      new Set(links.map((link) => link.variant_id)).size !== HANDLES.length) return new Map();

  const priceSets = await scope.resolve(Modules.PRICING).listPriceSets(
    { id: priceSetIds },
    { relations: ["prices", "prices.price_rules", "prices.price_list"], take: HANDLES.length + 1 },
  );
  if (priceSets.length !== HANDLES.length) return new Map();
  for (const set of priceSets) {
    const cop = set.prices?.filter(({ currency_code }) => currency_code === "cop") ?? [];
    const [base] = cop;
    const list = base as { price_list?: unknown; price_list_id?: string } | undefined;
    if (cop.length !== 1 || Number(base.amount) !== price ||
        base.min_quantity != null || base.max_quantity != null || base.price_rules?.length ||
        list?.price_list || list?.price_list_id) return new Map();
  }
  return eligibility;
}
