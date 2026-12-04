import { readFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { z } from "zod";
import { CheckoutError } from "./config";

const policySchema = z.object({ version: z.literal(1), unit_price_cop: z.literal(5000),
  initial_stock: z.literal(10), sku_prefix: z.literal("checkout-test-") }).strict();
const sourceSchema = z.object({ products: z.array(z.object({ reference: z.string().regex(/^\d+$/),
  title: z.string().trim().min(1) })).length(14) });

export function parseTestCatalog(policy: unknown, source: unknown) {
  const parsedPolicy = policySchema.safeParse(policy);
  const parsedSource = sourceSchema.safeParse(source);
  if (!parsedPolicy.success || !parsedSource.success ||
      new Set(parsedSource.data.products.map(p => p.reference)).size !== parsedSource.data.products.length) {
    throw new CheckoutError("unavailable", 503, "Invalid project checkout test policy or references.");
  }
  return parsedSource.data.products.map(product => ({ sku: `${parsedPolicy.data.sku_prefix}${product.reference}`,
    title: product.title, unit_price_cop: parsedPolicy.data.unit_price_cop, initial_stock: parsedPolicy.data.initial_stock }));
}

export function readTestCatalog() {
  // Docker preserves /app/data; Medusa starts from apps/backend/.medusa/server.
  const cwd = process.cwd();
  const compiled = basename(cwd) === "server" && basename(dirname(cwd)) === ".medusa";
  const data = resolve(cwd, compiled ? "../../../../data/project" : "../../data/project");
  try {
    return parseTestCatalog(JSON.parse(readFileSync(resolve(data, "checkout-test-policy.json"), "utf8")),
      JSON.parse(readFileSync(resolve(data, "first15-truper.json"), "utf8")));
  } catch {
    throw new CheckoutError("unavailable", 503, "Invalid or missing project checkout test data.");
  }
}

/** Collision checks are read-only: never repair/reprice/publish an existing product. */
export function assertTestProduct(product: any, sku: string, channelId: string) {
  const variant = product?.variants?.[0];
  if (product?.handle !== sku || product.status !== "published" || product.metadata?.checkout_test !== true ||
      product.sales_channels?.length !== 1 || product.sales_channels[0].id !== channelId ||
      product.variants?.length !== 1 || variant?.sku !== sku || variant.manage_inventory !== true || variant.allow_backorder !== false) {
    throw new CheckoutError("unavailable", 503, "Sandbox product identity, channel or inventory collision.");
  }
  return variant;
}
