import type { ExecArgs } from "@medusajs/framework/types";
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils";
import { createRegionsWorkflow, updateProductsWorkflow, updateStoresWorkflow } from "@medusajs/medusa/core-flows";
import { HANDLES } from "./ferready-first15-plan";
import { localCatalogContext } from "./ferready-first15-local-context";

export default async function prepareLocalCommerce({ container }: ExecArgs) {
  localCatalogContext();
  if (process.env.FERREADY_LOCAL_COMMERCE !== "1") throw new Error("Explicit local commerce mode is required");
  const stores = await container.resolve(Modules.STORE).listStores({}, { relations: ["supported_currencies"], take: 2 });
  const regions = await container.resolve(Modules.REGION).listRegions({ currency_code: "cop" }, { take: 2 });
  const query = container.resolve(ContainerRegistrationKeys.QUERY);
  const { data: products } = await query.graph({
    entity: "product", filters: { handle: HANDLES },
    fields: ["id", "handle", "status", "metadata", "variants.id", "variants.sku", "sales_channels.id"],
  });
  const store = stores[0];
  if (stores.length !== 1 || !store.default_sales_channel_id || regions.length > 1 || products.length !== HANDLES.length ||
      new Set(products.map(({ handle }) => handle)).size !== HANDLES.length || products.some((product) =>
        !HANDLES.includes(product.handle) || !["draft", "published"].includes(product.status) ||
        product.metadata?.reference !== product.handle.split("-")[0] || !product.metadata?.approved_by ||
        product.variants?.length !== 1 || product.variants[0]?.sku !== product.metadata.reference ||
        !(product.sales_channels as unknown as { id: string }[])?.some(({ id }) => id === store.default_sales_channel_id))) {
    throw new Error("Expected the exact approved first15 batch and one configured local store");
  }
  if (regions.length) {
    const { data } = await query.graph({ entity: "region", filters: { id: regions[0].id },
      fields: ["id", "countries.iso_2", "automatic_taxes", "payment_providers.id"],
    });
    const existing = data[0] as unknown as {
      id: string; automatic_taxes: boolean; countries: { iso_2: string }[]; payment_providers: { id: string }[];
    } | undefined;
    if (data.length !== 1 || existing?.id !== regions[0].id || existing.automatic_taxes !== false ||
        existing.countries?.length !== 1 || existing.countries[0].iso_2 !== "co" ||
        !Array.isArray(existing.payment_providers) || existing.payment_providers.length !== 0) {
      throw new Error("Existing COP region must contain only Colombia, with automatic taxes disabled and no payment providers");
    }
  }
  const currencies = (store.supported_currencies ?? []).map(({ currency_code, is_default }) => ({ currency_code, is_default }));
  if (!currencies.some(({ currency_code }) => currency_code === "cop")) {
    await updateStoresWorkflow(container).run({ input: { selector: { id: store.id }, update: {
      supported_currencies: [...currencies, { currency_code: "cop", is_default: false }],
    } } });
  }
  if (!regions.length) await createRegionsWorkflow(container).run({ input: { regions: [{
    name: "Ferready local COP", currency_code: "cop", countries: ["co"], automatic_taxes: false, payment_providers: [],
  }] } });
  const drafts = products.filter(({ status }) => status === "draft");
  if (drafts.length) await updateProductsWorkflow(container).run({ input: {
    products: drafts.map(({ id }) => ({ id, status: "published" })),
  } });
  console.log(`Local commerce ready: ${products.length} references; COP region; ${drafts.length} newly published. No payments configured.`);
}
