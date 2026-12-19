import { cartSelection, createCommerceCart } from "../../../../lib/commerce-cart";
import { CommerceQuoteError } from "../../../../lib/commerce-quote";
import { cartEndpoint } from "./handlers";

export const POST = cartEndpoint(async (req, channelId, token) => {
  const key = req.headers["idempotency-key"];
  if (typeof key !== "string" || !/^[A-Za-z0-9_-]{8,128}$/.test(key)) {
    throw new CommerceQuoteError(400, "invalid_input", "A valid Idempotency-Key is required.");
  }
  const parsed = cartSelection.safeParse(req.body);
  if (!parsed.success) {
    throw new CommerceQuoteError(400, "invalid_input", "Use a region and quantities for unique approved references.");
  }
  return createCommerceCart(req.scope, channelId, token, key, parsed.data);
});
