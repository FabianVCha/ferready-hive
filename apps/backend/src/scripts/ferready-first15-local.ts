import type { ExecArgs } from "@medusajs/framework/types";
import { localCatalogContext } from "./ferready-first15-local-context";
import { syncCatalog } from "./ferready-first15";

export default async function syncLocalFirst15(args: ExecArgs) {
  const context = localCatalogContext();
  return syncCatalog(args, context, { release: "local-first15", image: "local-source" });
}
