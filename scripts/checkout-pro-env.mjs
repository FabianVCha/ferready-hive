import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";

const checkoutKeys = [
  "MERCADOPAGO_ACCESS_TOKEN",
  "MERCADOPAGO_WEBHOOK_SECRET",
  "MERCADOPAGO_COLLECTOR_ID",
  "STOREFRONT_ORIGIN",
];

export function readLocalCheckoutEnv(path) {
  // Do not let the file enable payments before the checkout flow is implemented.
  const settings = { FERREADY_CHECKOUT_MODE: "off" };
  try {
    const source = parseEnv(readFileSync(path, "utf8"));
    for (const key of checkoutKeys) {
      if (Object.hasOwn(source, key)) settings[key] = source[key];
    }
  } catch (error) {
    if (error.code !== "ENOENT") throw new Error("Unable to read the local Checkout Pro environment");
  }
  return settings;
}
