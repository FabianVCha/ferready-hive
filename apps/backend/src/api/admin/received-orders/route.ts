import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { adminAccess, orders, sendError, tracking } from "../../../lib/order-intake-http";
import { IntakeError, orderFilters } from "../../../modules/order-intake/contract";

export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const requestId = tracking(res);
  try {
    const scope = await adminAccess(req);
    const parsed = orderFilters.safeParse(req.query);
    if (!parsed.success) throw new IntakeError(422, "invalid_filters", "Invalid order filters or pagination");
    res.json(await orders(req).list(scope, parsed.data));
  } catch (error) {
    sendError(req, res, requestId, error);
  }
}
