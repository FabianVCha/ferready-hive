import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";

const checkoutKeys = [
  "MERCADOPAGO_ACCESS_TOKEN",
  "MERCADOPAGO_WEBHOOK_SECRET",
  "MERCADOPAGO_COLLECTOR_ID",
  "STOREFRONT_ORIGIN",
];

export function readLocalCheckoutEnv(path, nodeEnv) {
  let source = {};
  try {
    source = parseEnv(readFileSync(path, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw new Error("Unable to read the local Checkout Pro environment");
  }

  const mode = source.FERREADY_CHECKOUT_MODE;
  if (mode === "live" || mode === "prod") {
    if (nodeEnv !== undefined && nodeEnv !== "development") {
      throw new Error("Local checkout requires NODE_ENV=development");
    }
    const accessToken = source.MERCADOPAGO_ACCESS_TOKEN;
    if (!accessToken || /[^!-~]/.test(accessToken)) {
      throw new Error("Checkout requires MERCADOPAGO_ACCESS_TOKEN in apps/backend/.env.pasarela");
    }
    return {
      FERREADY_CHECKOUT_MODE: "mercadopago",
      MERCADOPAGO_ACCESS_TOKEN: accessToken,
      ...(Object.hasOwn(source, "STOREFRONT_ORIGIN") ? { STOREFRONT_ORIGIN: source.STOREFRONT_ORIGIN } : {}),
      HOST: "127.0.0.1",
      NODE_ENV: "development",
    };
  }

  // Only explicit live/prod in the private local overlay opts into checkout.
  const settings = { FERREADY_CHECKOUT_MODE: "off" };
  for (const key of checkoutKeys) {
    if (Object.hasOwn(source, key)) settings[key] = source[key];
  }
  return settings;
}
