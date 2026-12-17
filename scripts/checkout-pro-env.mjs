import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";

const checkoutKeys = [
  "MERCADOPAGO_ACCESS_TOKEN",
  "MERCADOPAGO_WEBHOOK_SECRET",
  "MERCADOPAGO_COLLECTOR_ID",
  "STOREFRONT_ORIGIN",
];

export function readLocalCheckoutEnv(path, mode = "off") {
  let source = {};
  try {
    source = parseEnv(readFileSync(path, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw new Error("Unable to read the local Checkout Pro environment");
  }

  if (mode === "test") {
    const accessToken = source.FERREADY_MERCADOPAGO_TEST_ACCESS_TOKEN ?? source.MERCADOPAGO_ACCESS_TOKEN;
    if (!accessToken || !/^TEST-[A-Za-z0-9_-]+$/.test(accessToken)) {
      throw new Error("Checkout test requires a TEST- access token in apps/backend/.env.pasarela");
    }
    return {
      FERREADY_CHECKOUT_MODE: "test",
      FERREADY_MERCADOPAGO_TEST_ACCESS_TOKEN: accessToken,
      MERCADOPAGO_ACCESS_TOKEN: "",
      MERCADOPAGO_WEBHOOK_SECRET: "",
      MERCADOPAGO_COLLECTOR_ID: "",
    };
  }

  // The private overlay cannot select or enable a checkout mode on its own.
  const settings = { FERREADY_CHECKOUT_MODE: "off" };
  for (const key of checkoutKeys) {
    if (Object.hasOwn(source, key)) settings[key] = source[key];
  }
  return settings;
}
