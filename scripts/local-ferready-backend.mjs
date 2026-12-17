/**
 * Local-only launcher for this derived project. It never trusts an inherited
 * DATABASE_URL and never writes Docker credentials into repository files.
 */
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

const allowed = {
  dev: ["develop"],
  migrate: ["db:migrate"],
  search: ["db:migrate:search"],
  import: ["exec", "./src/scripts/import-catalog.ts"],
  "first15-preview": ["exec", "./src/scripts/ferready-first15-local.ts"],
  "first15-check": ["exec", "./src/scripts/ferready-first15-local.ts"],
  "first15-apply": ["exec", "./src/scripts/ferready-first15-local.ts"],
  "commerce-prepare": ["exec", "./src/scripts/ferready-commerce-local.ts"],
};
const command = allowed[process.argv[2] ?? "dev"];
if (!command) throw new Error("Use dev, migrate, search, import, commerce-prepare or first15-preview/check/apply");
const mode = process.argv[2]?.startsWith("first15-") ? process.argv[2].slice(8) : undefined;
if (process.argv[2] === "commerce-prepare" && process.argv.length > 3) {
  throw new Error("Use commerce-prepare without additional arguments");
}
if (mode && process.argv.slice(3).length !== (mode === "preview" ? 0 : 1)) {
  throw new Error("Use first15-preview, or first15-check/apply <reviewed-sha256>");
}
const [container] = inspectLocalDatabase();
const binding = container.NetworkSettings.Ports["5432/tcp"]?.[0];
if (binding?.HostIp !== "127.0.0.1" || binding?.HostPort !== "55433") {
  throw new Error("Refusing an unexpected database listener");
}
const values = Object.fromEntries(container.Config.Env.map((item) => {
  const at = item.indexOf("=");
  return [item.slice(0, at), item.slice(at + 1)];
}));
if (!values.POSTGRES_USER || !values.POSTGRES_PASSWORD) throw new Error("Missing local database credentials");
const token = () => randomBytes(32).toString("hex");
const env = {
  ...process.env,
  DATABASE_URL: `postgres://${encodeURIComponent(values.POSTGRES_USER)}:${encodeURIComponent(values.POSTGRES_PASSWORD)}@127.0.0.1:55433/ferready_hive`,
  STORE_CORS: "http://localhost:8000",
  ADMIN_CORS: "http://localhost:9000",
  AUTH_CORS: "http://localhost:8000,http://localhost:9000",
  JWT_SECRET: token(),
  COOKIE_SECRET: token(),
  FERREADY_LOCAL_CATALOG: "1",
  FERREADY_LOCAL_COMMERCE: "1",
  ...(mode ? { FERREADY_CATALOG_MODE: mode, FERREADY_CATALOG_REVIEWED: process.argv[3] ?? "" } : {}),
};
if (command[0] === "develop") {
  const checkoutMode = process.env.FERREADY_CHECKOUT_MODE;
  if (checkoutMode === "mercadopago") {
    const { readLocalCheckoutEnv } = await import("./checkout-pro-env.mjs");
    const localCheckoutPath = new URL("../apps/backend/.env.pasarela", import.meta.url);
    Object.assign(env, readLocalCheckoutEnv(localCheckoutPath, checkoutMode));
    env.HOST = "127.0.0.1";
  } else {
    if (checkoutMode === "preview" || checkoutMode === "test") console.warn(`Checkout mode "${checkoutMode}" was removed; checkout remains off.`);

    const { readLocalCheckoutEnv } = await import("./checkout-pro-env.mjs");
    const localCheckoutPath = new URL("../apps/backend/.env.pasarela", import.meta.url);
    Object.assign(env, readLocalCheckoutEnv(localCheckoutPath, process.env.FERREADY_CHECKOUT_MODE));
  }
}
console.log(`Using local ferready_hive on 127.0.0.1:55433 (${process.argv[2] ?? "dev"}).`);
const cli = fileURLToPath(new URL("../apps/backend/node_modules/@medusajs/cli/cli.js", import.meta.url));
const child = spawn(process.execPath, [cli, ...command], {
  cwd: fileURLToPath(new URL("../apps/backend/", import.meta.url)),
  env,
  stdio: "inherit",
});
child.on("exit", (code) => { process.exitCode = code ?? 1; });
child.on("error", () => { console.error("Unable to start the local Medusa CLI."); process.exitCode = 1; });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));

function inspectLocalDatabase() {
  const hosted = command[0] === "develop" && process.env.FERREADY_CHECKOUT_MODE === "mercadopago";
  if (hosted && process.env.NODE_ENV !== "development") {
    throw new Error("Checkout mercadopago requires NODE_ENV=development");
  }

  // The DB binding is checked by the caller before any checkout configuration is read.
  return JSON.parse(execFileSync("docker", ["inspect", "hive-web-db"], { encoding: "utf8" }));
}
