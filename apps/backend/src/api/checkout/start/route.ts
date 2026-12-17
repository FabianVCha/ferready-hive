import { createHash } from "node:crypto";
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { CheckoutError, checkoutConfig, startCheckout } from "./start-checkout";

function checkoutConfigFor(req: MedusaRequest) {
  const expected = req.headers["x-ferready-checkout-mode"];
  if ((expected !== "preview" && expected !== "test") || expected !== process.env.FERREADY_CHECKOUT_MODE) return null;
  return checkoutConfig();
}

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "no-store");
  res.status(200).json({ enabled: checkoutConfigFor(req) !== null });
}

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "no-store");
  const config = checkoutConfigFor(req);
  if (!config) {
    res.status(503).json({ message: "Checkout is unavailable" });
    return;
  }
  const token = req.headers["x-selection-token"];
  if (typeof token !== "string" || token.length !== 64 || !/^[a-f0-9]{64}$/.test(token)) {
    res.status(401).json({ message: "Session required" });
    return;
  }
  const body = req.body;
  const hasPayload = Number(req.headers["content-length"]) > 0 || req.headers["transfer-encoding"] !== undefined;
  const isJson = req.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() === "application/json";
  if ((hasPayload && (!isJson || body === undefined)) ||
      (body !== undefined && (!body || typeof body !== "object" || Object.getPrototypeOf(body) !== Object.prototype ||
        Reflect.ownKeys(body).length !== 0))) {
    res.status(400).json({ message: "Expected an empty checkout request" });
    return;
  }
  try {
    const hash = createHash("sha256").update(token).digest("hex");
    const result = await startCheckout(req.scope, hash, config);
    res.status(200).json(result);
  } catch (error) {
    if (error instanceof CheckoutError) res.status(error.status).json({ message: error.message });
    else res.status(503).json({ message: "Checkout is unavailable" });
  }
}
