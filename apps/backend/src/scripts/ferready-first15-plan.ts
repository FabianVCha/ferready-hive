import { createHash } from "node:crypto";

import type { CatalogProduct } from "@hive-web/catalog-schema" with { "resolution-mode": "import" };
import type { CreateProductWorkflowInputDTO } from "@medusajs/framework/types";
import type { UpsertVariantPricesWorkflowInput } from "@medusajs/core-flows";

export const PRICE_COP = 350_000;
export const ASSET_ORIGIN = "https://ferready.odelza.com";
export const SELECTION_MARKER = "ferready_first15_selection";
export const SELECTION_VERSION = "verified-v1";
export type CatalogContext = { price: number; origin: string };
const productionContext: CatalogContext = { price: PRICE_COP, origin: ASSET_ORIGIN };
export const HANDLES = [
  "104412-a12-rot-1", "104271-n20-rat-2", "14659-roto-1-2a9", "11145-cha-22nc",
  "11899-dicof-4510x", "11335-jbac-11", "12906-sepo-280b", "40159-tq-1-4j",
  "102410-jd-3-8x45mp", "18025-gu-151", "23566-bal-lb-bp", "23104-t-67p",
  "46993-led-60sm", "100362-mut-60a",
];

export function requireApprovedBatch(products: CatalogProduct[]) {
  const byHandle = new Map(products.map((product) => [product.handle, product]));
  if (products.length !== HANDLES.length || byHandle.size !== HANDLES.length) {
    throw new Error("Expected exactly the 14 approved Ferready references.");
  }
  return HANDLES.map((handle) => {
    const product = byHandle.get(handle);
    const reference = handle.split("-")[0];
    const imagePattern = new RegExp(`^/project/products/first15-truper/${reference}-[0-9]{2}\\.webp$`);
    if (!product || product.reference !== reference || !product.images.length ||
        product.images.some((image) => !imagePattern.test(image))) {
      throw new Error(`Catalog reference, handle or media does not match the approved batch: ${handle}`);
    }
    return product;
  });
}

export type Price = {
  id: string;
  currency: string;
  amount: string;
  min: string | null;
  max: string | null;
  list: string | null;
  rules: { id: string; attribute: string; operator: string | null; value: string }[];
};

export type ProductIdentity = {
  id: string;
  handle: string;
  status: string;
  reference?: unknown;
  selectionVerified?: boolean;
  quoteEligible?: boolean;
  deleted: boolean;
  channels: string[];
};

export type VariantIdentity = { id: string; sku: string | null; productId: string; deleted: boolean };
export type PriceSet = { id: string; ownerIds: string[]; prices: Price[] };

type PlanEntry = {
  source: CatalogProduct;
  current: null | { product: ProductIdentity; variant: VariantIdentity; priceSet: PriceSet | null; base: Price | null };
  action: "create" | "update" | "unchanged";
};

export function buildPlan(
  batch: CatalogProduct[],
  products: ProductIdentity[],
  variants: VariantIdentity[],
  priceSetsByVariant: Map<string, PriceSet[]>,
  context: CatalogContext = productionContext,
) {
  return batch.map((source): PlanEntry => {
    const matches = products.filter((product) =>
      product.handle === source.handle || String(product.reference) === source.reference);
    const skuMatches = variants.filter((variant) => variant.sku?.trim().toLowerCase() === source.reference);
    if (!matches.length && !skuMatches.length) {
      return { source, current: null, action: "create" };
    }
    const [product] = matches;
    const [variant] = skuMatches;
    if (matches.length !== 1 || skuMatches.length !== 1 || product.deleted || variant.deleted ||
        product.handle !== source.handle || product.reference !== source.reference ||
        variant.sku !== source.reference || variant.productId !== product.id ||
        variants.filter((candidate) => candidate.productId === product.id && !candidate.deleted).length !== 1) {
      throw new Error(`Conflicting reference, handle or variant: ${source.reference}`);
    }
    if (product.status !== "draft") {
      throw new Error(`Reference ${source.reference} has status ${product.status}; only drafts can be changed.`);
    }
    const sets = priceSetsByVariant.get(variant.id) ?? [];
    const priceSet = sets[0] ?? null;
    if (sets.length > 1 || (priceSet &&
        (priceSet.ownerIds.length !== 1 || priceSet.ownerIds[0] !== variant.id))) {
      throw new Error(`Conflicting price-set links: ${source.reference}`);
    }
    const cop = priceSet?.prices.filter((price) => price.currency === "cop") ?? [];
    if (cop.length > 1 || cop.some((price) =>
      price.list !== null || price.rules.length > 0 || price.min !== null || price.max !== null)) {
      throw new Error(`Ambiguous COP pricing (multiple, list, rule or quantity tier): ${source.reference}`);
    }
    const base = cop[0] ?? null;
    return {
      source,
      current: { product, variant, priceSet, base },
      action: base && Number(base.amount) === context.price ? "unchanged" : "update",
    };
  });
}

export function fingerprint(plan: PlanEntry[], context: object) {
  return createHash("sha256").update(JSON.stringify({ context, price: PRICE_COP, plan })).digest("hex");
}

export function requireReviewedPlan(actual: string, reviewed: string) {
  if (!/^[a-f0-9]{64}$/.test(reviewed) || reviewed !== actual) {
    throw new Error("Reviewed plan no longer matches. Run a fresh preview before applying.");
  }
}

export function prepareChanges(plan: PlanEntry[], channelId: string, context: CatalogContext = productionContext) {
  const products: CreateProductWorkflowInputDTO[] = [];
  const updates: UpsertVariantPricesWorkflowInput = { previousVariantIds: [], variantPrices: [] };
  for (const { source, current, action } of plan) {
    if (!current) {
      const images = source.images.map((path) => ({ url: new URL(path, context.origin).href }));
      products.push({
        title: source.title,
        handle: source.handle,
        description: source.description ?? source.summary ?? undefined,
        status: "draft",
        thumbnail: images[0].url,
        images,
        metadata: {
          reference: source.reference,
          brand: source.brand,
          model: source.model,
          specifications: source.specifications,
          source_url: source.source_url,
          image_source_url: source.image_source_url,
          approved_by: source.approved_by,
          approved_at: source.approved_at,
          gallery: source.gallery.map((image) => ({ ...image, src: new URL(image.src, context.origin).href })),
          pricing_status: "quote_required",
          availability_status: "unconfirmed",
        },
        sales_channels: [{ id: channelId }],
        options: [{ title: "Presentación", values: ["Única"] }],
        variants: [{
          title: "Única",
          sku: source.reference,
          manage_inventory: false,
          allow_backorder: false,
          options: { Presentación: "Única" },
          prices: [{ currency_code: "cop", amount: context.price }],
        }],
      });
    } else if (action === "update") {
      if (current.priceSet) {
        updates.previousVariantIds.push(current.variant.id);
      }
      // The pricing workflow replaces direct prices. Keep every unrelated
      // direct price by ID, omitting rules so Medusa leaves them untouched.
      const preserved = (current.priceSet?.prices ?? [])
        .filter((price) => !price.list && price.id !== current.base?.id)
        .map((price) => ({ id: price.id }));
      updates.variantPrices.push({
        variant_id: current.variant.id,
        product_id: current.product.id,
        prices: [...preserved, current.base
          ? { id: current.base.id, amount: context.price }
          : { currency_code: "cop", amount: context.price }],
      });
    }
  }
  return { products, updates };
}

export async function runReviewedPlan(
  mode: "preview" | "check" | "apply",
  hash: string,
  reviewed: string,
  apply: () => Promise<void>,
) {
  if (mode !== "preview") {
    requireReviewedPlan(hash, reviewed);
  }
  if (mode === "apply") {
    await apply();
  }
}

export function verifyPlan(before: PlanEntry[], after: PlanEntry[], channelId: string) {
  for (const [index, entry] of before.entries()) {
    const next = after[index]?.current;
    const previous = entry.current;
    if (after[index]?.action !== "unchanged" || !next?.base ||
        next.product.channels.join() !== (previous?.product.channels.join() ?? channelId) ||
        (previous && (next.product.id !== previous.product.id || next.variant.id !== previous.variant.id ||
          (previous.priceSet && next.priceSet?.id !== previous.priceSet.id) ||
          (previous.base && next.base.id !== previous.base.id))) ||
        JSON.stringify(next.priceSet?.prices.filter((price) => price.currency !== "cop") ?? []) !==
          JSON.stringify(previous?.priceSet?.prices.filter((price) => price.currency !== "cop") ?? [])) {
      throw new Error(`Post-apply verification failed for ${entry.source.reference}; inspect before retrying.`);
    }
  }
}
