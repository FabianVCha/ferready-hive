import type { MedusaNextFunction, MedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { nativeCommerceCart } from "../../../lib/commerce-cart";

export const nativeCartMatcher = /^\/store\/carts\/([^/]+)(?:\/.*)?$/i;
export const nativeCartRelatedMatcher = /^\/store\/(?:payment-collections\/?|shipping-options(?:\/[^/]+\/calculate)?\/?)$/i;

export async function protectNativeCommerceCart(req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
  const id = req.params[0] ?? (req.method === "GET" || req.method === "HEAD"
    ? req.query.cart_id
    : (req.body as { cart_id?: unknown } | undefined)?.cart_id);
  if (typeof id === "string" && await nativeCommerceCart(req.scope, id)) {
    res.setHeader("Cache-Control", "no-store");
    res.status(404).json({ error: { code: "cart_not_found", message: "The cart was not found." } });
    return;
  }
  next();
}
