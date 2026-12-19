import { readFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { MedusaError } from "@medusajs/framework/utils";
import { z } from "@medusajs/framework/zod";

export const commerceReference = z.string().regex(/^\d{1,32}$/);
const approvedSource = z.object({
  products: z.array(z.object({
    reference: commerceReference,
    handle: z.string().min(1),
    approved_by: z.string().trim().min(1),
    approved_at: z.string().min(1),
  })).min(1),
});

export function approvedCommerceReferences() {
  // Same source as the approved storefront. The Docker image keeps the project
  // data outside .medusa/server when starting the compiled application.
  const cwd = process.cwd();
  const compiled = basename(cwd) === "server" && basename(dirname(cwd)) === ".medusa";
  const path = resolve(cwd, compiled ? "../../../../data/project/first15-truper.json" : "../../data/project/first15-truper.json");
  const { products } = approvedSource.parse(JSON.parse(readFileSync(path, "utf8")));
  const byReference = new Map(products.map((product) => [product.reference, product]));
  if (byReference.size !== products.length || new Set(products.map(({ handle }) => handle)).size !== products.length) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Ambiguous approved project references.");
  }
  return byReference;
}
