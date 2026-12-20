import { ASSET_ORIGIN, PRICE_COP } from "./ferready-first15-plan";

export const PRODUCTION_CATALOG = { price: PRICE_COP, origin: ASSET_ORIGIN };

export function localCatalogContext(env: NodeJS.ProcessEnv = process.env) {
  let database: URL;
  try {
    database = new URL(env.DATABASE_URL ?? "");
  } catch {
    throw new Error("A validated local database is required.");
  }
  if (env.FERREADY_LOCAL_CATALOG !== "1" || env.NODE_ENV === "production" ||
      !["postgres:", "postgresql:"].includes(database.protocol) ||
      database.hostname !== "127.0.0.1" || database.port !== "55433" ||
      database.pathname !== "/ferready_hive" || database.search || database.hash) {
    throw new Error("Refusing catalog test prices outside the explicit local database.");
  }
  return { price: 10_000, origin: "http://localhost:8000" };
}

export function selectionCatalogContext() {
  return process.env.FERREADY_LOCAL_CATALOG === undefined
    ? PRODUCTION_CATALOG : localCatalogContext();
}
