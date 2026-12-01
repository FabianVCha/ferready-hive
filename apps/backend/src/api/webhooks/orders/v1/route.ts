import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils";
import { jsonBody, orders, sendError, tracking } from "../../../../lib/order-intake-http";
import { authenticateIntegration } from "../../../../modules/order-intake/access";
import { IntakeError, orderCreated, validateTotals } from "../../../../modules/order-intake/contract";

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const requestId = tracking(res);
  try {
    const { source, scope } = authenticateIntegration(req.headers["x-order-source"], req.headers.authorization);
    const [channel] = await req.scope.resolve(Modules.SALES_CHANNEL).listSalesChannels({
      id: [scope.sales_channel_id], is_disabled: false,
    }, { select: ["id"] });
    if (!channel) throw new IntakeError(503, "intake_disabled", "Integration channel is not available");
    const parsed = orderCreated.safeParse(await jsonBody(req));
    if (!parsed.success) throw new IntakeError(422, "invalid_order", "Request does not match the order.created v1 schema");
    const event = parsed.data;
    validateTotals(event.order);
    const result = await orders(req).create(scope, source, event, async () => {
      const ids = [...new Set(event.order.items.flatMap(({ product_id }) => product_id ? [product_id] : []))];
      if (!ids.length) return;
      const { data } = await req.scope.resolve(ContainerRegistrationKeys.QUERY).graph({
        entity: "product", fields: ["id", "sales_channels.id"], filters: { id: ids },
      });
      const allowed = new Set(data.filter((product) => product.sales_channels?.some(
        (linked) => linked?.id === channel.id,
      )).map((product) => product.id));
      if (ids.some((id) => !allowed.has(id))) {
        throw new IntakeError(422, "invalid_product_reference", "A product reference is not available in this channel");
      }
    });
    res.status(result.replayed ? 200 : 201).json({ ...result, request_id: requestId });
  } catch (error) {
    sendError(req, res, requestId, error);
  }
}
