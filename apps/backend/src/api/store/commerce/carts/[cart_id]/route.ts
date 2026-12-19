import { readCommerceCart } from "../../../../../lib/commerce-cart";
import { CommerceQuoteError } from "../../../../../lib/commerce-quote";
import { cartEndpoint } from "../handlers";

export const GET = cartEndpoint(async (req, channelId, token) => {
  const id = req.params.cart_id;
  if (!/^gc_[a-f0-9-]{36}$/.test(id)) {
    throw new CommerceQuoteError(404, "cart_not_found", "The guest cart was not found.");
  }
  return readCommerceCart(req.scope, channelId, token, id);
});
