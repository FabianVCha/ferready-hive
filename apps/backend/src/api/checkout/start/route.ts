import { createHash } from "node:crypto";
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { MercadoPagoError } from "../../../lib/mercadopago/client";
import { parseCheckoutContact } from "./contact";
import { CheckoutError, checkoutConfig, startCheckout } from "./start-checkout";

function logCheckout(method: "GET" | "POST", stage: string, status: number,
  details: { enabled?: boolean; code?: MercadoPagoError["code"]; providerStatus?: number; providerCodes?: MercadoPagoError["providerCodes"] } = {}) {
  if (process.env.NODE_ENV === "development") {
    console.info("[checkout:medusa]", { method, stage, status, ...details });
  }
}

export async function GET(_req: MedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "no-store");
  const enabled = checkoutConfig() !== null;
  logCheckout("GET", "availability", 200, { enabled });
  res.status(200).json({ enabled });
}

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "no-store");
  const config = checkoutConfig();
  if (!config) {
    logCheckout("POST", "configuration", 503);
    res.status(503).json({ message: "Checkout is unavailable" });
    return;
  }
  const token = req.headers["x-selection-token"];
  if (typeof token !== "string" || token.length !== 64 || !/^[a-f0-9]{64}$/.test(token)) {
    logCheckout("POST", "session", 401);
    res.status(401).json({ message: "Session required" });
    return;
  }
  const contentType = req.headers["content-type"];
  const isJson = typeof contentType === "string" && contentType.split(";", 1)[0].trim().toLowerCase() === "application/json";
  const contact = isJson ? parseCheckoutContact(req.body) : null;
  if (!contact) {
    logCheckout("POST", "request_payload", 400);
    res.status(400).json({ message: "Invalid checkout contact" });
    return;
  }
  try {
    const hash = createHash("sha256").update(token).digest("hex");
    const result = await startCheckout(req.scope, hash, config, contact);
    logCheckout("POST", "checkout_ready", 200);
    res.status(200).json(result);
  } catch (error) {
    if (error instanceof CheckoutError) {
      logCheckout("POST", "cart_validation", error.status);
      res.status(error.status).json({ message: error.message });
      return;
    }
    if (error instanceof MercadoPagoError) {
      logCheckout("POST", "mercadopago", 503, {
        code: error.code,
        providerStatus: error.status,
        ...(error.providerCodes !== undefined ? { providerCodes: error.providerCodes } : {}),
      });
    } else {
      logCheckout("POST", "medusa_internal", 503);
    }
    res.status(503).json({ message: "Checkout is unavailable" });
  }
}
