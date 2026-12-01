import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { z } from "@medusajs/framework/zod";
import { adminAccess, jsonBody, orders, sendError, tracking } from "../../../../lib/order-intake-http";
import { IntakeError, operationalPatch } from "../../../../modules/order-intake/contract";

const notFound = () => new IntakeError(404, "order_not_found", "Order not found");

function orderId(req: AuthenticatedMedusaRequest) {
  const parsed = z.uuid().safeParse(req.params.id);
  if (!parsed.success) throw notFound();
  return parsed.data;
}

export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const requestId = tracking(res);
  try {
    const scope = await adminAccess(req);
    const order = await orders(req).detail(scope, orderId(req), scope.operators);
    if (!order) throw notFound();
    res.json({ order });
  } catch (error) {
    sendError(req, res, requestId, error);
  }
}

export async function PATCH(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const requestId = tracking(res);
  try {
    const scope = await adminAccess(req);
    const id = orderId(req);
    const parsed = operationalPatch.safeParse(await jsonBody(req));
    if (!parsed.success) {
      throw new IntakeError(422, "invalid_order_update", "Only validated operational fields may be changed");
    }
    const order = await orders(req).update(scope, scope.operators, id, parsed.data);
    if (!order) throw notFound();
    res.json({ order });
  } catch (error) {
    sendError(req, res, requestId, error);
  }
}
