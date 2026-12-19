import type { MedusaResponse, MedusaStoreRequest } from "@medusajs/framework/http";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import { CommerceQuoteError } from "../../../../lib/commerce-quote";

export function cartEndpoint(handler: (req: MedusaStoreRequest, channelId: string, token: string) => Promise<unknown>) {
  return async (req: MedusaStoreRequest, res: MedusaResponse) => {
    res.setHeader("Cache-Control", "no-store");
    const channels = req.publishable_key_context?.sales_channel_ids;
    if (channels?.length !== 1) {
      res.status(403).json({ error: { code: "invalid_sales_channel", message: "A key scoped to one sales channel is required." } });
      return;
    }
    const token = req.headers["x-commerce-guest-token"];
    if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) {
      res.status(401).json({ error: { code: "guest_session_required", message: "A guest session token is required." } });
      return;
    }
    try {
      res.json(await handler(req, channels[0], token));
    } catch (error) {
      if (error instanceof CommerceQuoteError) {
        res.status(error.status).json({
          error: { code: error.code, message: error.message, variant_id: error.variantId, reference: error.reference },
        });
        return;
      }
      req.scope.resolve(ContainerRegistrationKeys.LOGGER).error("Commercial guest cart operation failed.");
      res.status(503).json({ error: { code: "cart_unavailable", message: "The guest cart is temporarily unavailable." } });
    }
  };
}
