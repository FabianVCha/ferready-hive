import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import type { ExecArgs } from "@medusajs/framework/types";
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils";
import { createWorkflow, transform } from "@medusajs/framework/workflows-sdk";
import { createProductsWorkflow, upsertVariantPricesWorkflow } from "@medusajs/medusa/core-flows";

import {
  ASSET_ORIGIN, PRICE_COP, SELECTION_MARKER, SELECTION_VERSION, buildPlan, fingerprint, prepareChanges, requireApprovedBatch, runReviewedPlan,
  verifyPlan, type CatalogContext, type PriceSet, type ProductIdentity, type VariantIdentity,
} from "./ferready-first15-plan";

// One compensating Medusa workflow. Run the price step after creation, so a
// price-step error can compensate the newly created products.
const syncFirst15Workflow = createWorkflow("ferready-first15-catalog", (input: ReturnType<typeof prepareChanges>) => {
  const created = createProductsWorkflow.runAsStep({ input: { products: input.products } });
  const updates = transform({ input, created }, ({ input }) => input.updates);
  upsertVariantPricesWorkflow.runAsStep({ input: updates });
});

const nullableNumber = (value: unknown) => value == null ? null : String(value);

// PriceSetDTO uses MoneyAmountDTO for historical reasons. The pricing module
// returns these additional model fields when the corresponding relations load.
type LoadedPrice = {
  price_list_id?: string | null;
  price_list?: { id: string } | null;
  price_rules?: { id: string; attribute: string; operator?: string; value: string }[];
};

export default async function syncFerreadyFirst15(args: ExecArgs) {
  const mode = process.env.FERREADY_CATALOG_MODE;
  const release = process.env.FERREADY_CATALOG_RELEASE ?? "";
  const image = process.env.FERREADY_CATALOG_IMAGE ?? "";
  if ((mode !== "preview" && mode !== "check" && mode !== "apply") ||
      !/^[a-f0-9]{40}$/.test(release) || !/^sha256:[a-f0-9]{64}$/.test(image) ||
      process.env.CATALOG_ASSET_ORIGIN !== ASSET_ORIGIN ||
      require("@medusajs/medusa/package.json").version !== "2.22.6") {
    throw new Error("Catalog operation requires the expected release, backend image, origin and Medusa version.");
  }
  return syncCatalog(args, { price: PRICE_COP, origin: ASSET_ORIGIN }, { release, image });
}

export async function syncCatalog(
  { container }: ExecArgs,
  context: CatalogContext,
  identity: { release: string; image: string },
) {
  const mode = process.env.FERREADY_CATALOG_MODE;
  const reviewed = process.env.FERREADY_CATALOG_REVIEWED ?? "";
  if (mode !== "preview" && mode !== "check" && mode !== "apply") {
    throw new Error("Catalog mode must be preview, check or apply.");
  }
  const { price } = context;
  const { release, image } = identity;

  const { validateCatalog } = await import("@hive-web/catalog-schema");
  const cwd = process.cwd();
  const root = resolve(cwd, cwd.endsWith("/.medusa/server") ? "../../../.." : "../..");
  const json = await readFile(resolve(root, "data/project/first15-truper.json"), "utf8");
  const { ok, catalog } = validateCatalog(JSON.parse(json));
  if (!ok) {
    throw new Error("The approved first15 catalog failed schema validation.");
  }
  const batch = requireApprovedBatch(catalog.products);
  const query = container.resolve(ContainerRegistrationKeys.QUERY);
  const products = container.resolve(Modules.PRODUCT);
  const pricing = container.resolve(Modules.PRICING);
  const store = container.resolve(Modules.STORE);
  const salesChannels = container.resolve(Modules.SALES_CHANNEL);

  const readState = async () => {
    const stores = await store.listStores({}, { take: 2 });
    const channelId = stores[0]?.default_sales_channel_id;
    if (stores.length !== 1 || !channelId || (await salesChannels.retrieveSalesChannel(channelId)).is_disabled) {
      throw new Error("Expected a single Medusa store with an active default sales channel.");
    }

    const ids = new Set(batch.map(({ reference }) => reference));
    const handles = new Set(batch.map(({ handle }) => handle));
    const matched: ProductIdentity[] = [];
    // Medusa's product filters do not expose metadata.reference. Scan identity
    // fields to detect collisions even when neither the handle nor SKU matches.
    const pageSize = 100;
    for (let skip = 0; ; skip += pageSize) {
      const page = await products.listProducts({}, {
        select: ["id", "handle", "status", "metadata", "deleted_at"],
        withDeleted: true, skip, take: pageSize, order: { id: "ASC" },
      });
      for (const product of page) {
        const reference = product.metadata?.reference;
        if (handles.has(product.handle) || ids.has(String(reference))) {
          const { data } = await query.graph({
            entity: "product_sales_channel",
            fields: ["sales_channel_id"],
            filters: { product_id: product.id },
          });
          matched.push({
            id: product.id, handle: product.handle, status: product.status, reference,
            selectionVerified: product.metadata?.[SELECTION_MARKER] === SELECTION_VERSION,
            quoteEligible: product.metadata?.pricing_status === "quote_required" && Boolean(product.metadata?.approved_by),
            deleted: product.deleted_at != null,
            channels: data.map((link) => String(link.sales_channel_id)).sort(),
          });
        }
      }
      if (page.length < pageSize) break;
    }

    const selectedVariants: VariantIdentity[] = [];
    const productIds = new Set(matched.map(({ id }) => id));
    for (let skip = 0; ; skip += pageSize) {
      const page = await products.listProductVariants({}, {
        select: ["id", "sku", "product_id", "deleted_at"],
        withDeleted: true, skip, take: pageSize, order: { id: "ASC" },
      });
      for (const variant of page) {
        if (ids.has(variant.sku?.trim() ?? "") || (variant.product_id && productIds.has(variant.product_id))) {
          selectedVariants.push({
            id: variant.id, sku: variant.sku ?? null, productId: variant.product_id ?? "",
            deleted: variant.deleted_at != null,
          });
        }
      }
      if (page.length < pageSize) break;
    }

    const priceSets = new Map<string, PriceSet[]>();
    for (const variant of selectedVariants.filter(({ sku, deleted }) => !deleted && ids.has(sku ?? ""))) {
      const { data: links } = await query.graph({
        entity: "product_variant_price_set",
        fields: ["price_set_id"],
        filters: { variant_id: variant.id },
      });
      const sets: PriceSet[] = [];
      for (const link of links) {
        const id = String(link.price_set_id);
        const [{ data: owners }, set] = await Promise.all([
          query.graph({
            entity: "product_variant_price_set", fields: ["variant_id"], filters: { price_set_id: id },
          }),
          pricing.retrievePriceSet(id, { relations: ["prices", "prices.price_rules", "prices.price_list"] }),
        ]);
        sets.push({
          id,
          ownerIds: owners.map((owner) => String(owner.variant_id)).sort(),
          prices: (set.prices ?? []).map((price) => {
            const loaded: LoadedPrice = price as typeof price & LoadedPrice;
            return {
              id: price.id, currency: price.currency_code ?? "", amount: String(price.amount),
              min: nullableNumber(price.min_quantity), max: nullableNumber(price.max_quantity),
              list: loaded.price_list_id ?? loaded.price_list?.id ?? null,
              rules: (loaded.price_rules ?? []).map((rule) => ({
                id: rule.id, attribute: rule.attribute, operator: rule.operator ?? null, value: rule.value,
              })).sort((left, right) => left.id.localeCompare(right.id)),
            };
          }).sort((left, right) => left.id.localeCompare(right.id)),
        });
      }
      priceSets.set(variant.id, sets);
    }
    return { channelId, storeId: stores[0].id, plan: buildPlan(batch, matched, selectedVariants, priceSets, context) };
  };

  const { channelId, storeId, plan } = await readState();
  if (plan.some(({ current }) => current && !current.product.quoteEligible)) {
    throw new Error("An existing reference is outside the approved quotation policy.");
  }
  // Preserve existing production review hashes; bind the test-price override only locally.
  const hash = fingerprint(plan, {
    release, image, storeId, channelId, origin: context.origin,
    ...(price === PRICE_COP ? {} : { price }),
  });
  await runReviewedPlan(mode, hash, reviewed, async () => {
    const changes = prepareChanges(plan, channelId, context);
    if (changes.products.length || changes.updates.variantPrices.length) {
      await syncFirst15Workflow(container).run({ input: changes });
    }
    const after = await readState();
    if (after.storeId !== storeId || after.channelId !== channelId) {
      throw new Error("Store or channel changed during apply; inspect before retrying.");
    }
    verifyPlan(plan, after.plan, channelId);
    const pending = after.plan.flatMap(({ current }) => current && !current.product.selectionVerified
      ? [current.product.id] : []);
    if (pending.length) {
      const rows = await products.listProducts({ id: pending, status: "draft" }, { take: pending.length });
      if (rows.length !== pending.length) throw new Error("Drafts changed before selection activation.");
      await products.upsertProducts(rows.map(({ id, metadata }) => ({
        id, metadata: { ...metadata, [SELECTION_MARKER]: SELECTION_VERSION },
      })));
    }
    const verified = await readState();
    verifyPlan(plan, verified.plan, channelId);
    if (verified.plan.some(({ current }) => !current?.product.selectionVerified || !current.product.quoteEligible)) {
      throw new Error("Catalog prices were saved, but selection activation could not be verified.");
    }
  });

  if (mode === "check") {
    console.log(`Catalog review verified: ${hash}`);
  } else {
    console.log(`Catalog: ${mode} | ${price} COP | release ${release}`);
    for (const { source, action, current } of plan) {
      console.log(`${source.reference} ${source.handle}: ${action}; draft; ${current?.base?.amount ?? "none"} → ${price} COP`);
    }
    const count = (action: string) => plan.filter((entry) => entry.action === action).length;
    console.log(`Create: ${count("create")} | Update: ${count("update")} | Unchanged: ${count("unchanged")}`);
    if (mode === "preview") {
      console.log(`Drafts awaiting the selection marker: ${plan.filter(({ current }) => !current?.product.selectionVerified).length}`);
    }
    console.log(mode === "preview" ? `Reviewed plan SHA-256: ${hash}` : `Verified ${plan.length} draft prices in Medusa.`);
  }
}
