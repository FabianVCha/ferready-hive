import type { MedusaResponse, MedusaStoreRequest } from "@medusajs/framework/http";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import { CommerceQuoteError, quoteCommerce, quoteSelection } from "../../../../lib/commerce-quote";

export async function POST(req: MedusaStoreRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "no-store");
  const channels = req.publishable_key_context?.sales_channel_ids;
  if (channels?.length !== 1) {
    res.status(403).json({ error: { code: "invalid_sales_channel", message: "A key scoped to one sales channel is required." } });
    return;
  }

  const parsed = quoteSelection.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: { code: "invalid_input", message: "Use a region and quantities for unique references or unique variant IDs." } });
    return;
  }

  try {
    res.json(await quoteCommerce(req.scope, channels[0], parsed.data));
  } catch (error) {
    if (error instanceof CommerceQuoteError) {
      res.status(error.status).json({
        error: { code: error.code, message: error.message, variant_id: error.variantId, reference: error.reference },
      });
      return;
    }
    req.scope.resolve(ContainerRegistrationKeys.LOGGER).error("Commercial quote lookup failed.");
    res.status(503).json({ error: { code: "quote_unavailable", message: "The quote is temporarily unavailable." } });
  }
}
