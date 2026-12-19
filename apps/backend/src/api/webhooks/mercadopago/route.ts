import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import { recordDelivery } from "../../../modules/mercadopago-webhook/inbox";

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const target = req.originalUrl;
  // Medusa's access logger reads the URL after the handler. Do not log proof inputs.
  req.originalUrl = req.url = "/webhooks/mercadopago";
  res.setHeader("Cache-Control", "no-store");
  const secret = process.env.MERCADOPAGO_WEBHOOK_SECRET;
  if (!secret?.trim()) return res.status(503).end();

  const queryAt = target.indexOf("?");
  if (queryAt < 0 || target.length - queryAt > 4096) return res.status(400).end();
  const query = new URLSearchParams(target.slice(queryAt + 1));
  const ids = query.getAll("data.id");
  const types = query.getAll("type");
  const [orderId] = ids;
  if (ids.length !== 1 || !/^[A-Za-z0-9]{1,128}$/.test(orderId) ||
      types.length !== 1 || types[0] !== "order") return res.status(400).end();

  const requestId = req.headers["x-request-id"];
  const signature = req.headers["x-signature"];
  if (requestId == null || signature == null) return res.status(401).end();
  if (typeof requestId !== "string" || !/^[A-Za-z0-9._-]{1,128}$/.test(requestId) ||
      typeof signature !== "string" || signature.length > 512) return res.status(400).end();
  const parts = signature.split(",");
  if (parts.length !== 2) return res.status(400).end();
  const ts = parts.map((part) => /^\s*ts\s*=\s*([0-9]{1,20})\s*$/.exec(part)).find(Boolean)?.[1];
  const v1 = parts.map((part) => /^\s*v1\s*=\s*([0-9a-fA-F]{64})\s*$/.exec(part)).find(Boolean)?.[1];
  if (!ts || !v1) return res.status(400).end();

  const manifest = `id:${orderId.toLowerCase()};request-id:${requestId};ts:${ts};`;
  const expected = createHmac("sha256", secret).update(manifest).digest();
  if (!timingSafeEqual(expected, Buffer.from(v1, "hex"))) return res.status(401).end();

  let inserted: boolean;
  try {
    // Hash the signed identity, not the raw signature or body. Keep orderId as received for a future GET.
    const deliveryId = createHash("sha256").update(manifest).digest("hex");
    inserted = await recordDelivery(req.scope.resolve(ContainerRegistrationKeys.PG_CONNECTION), deliveryId, orderId);
  } catch {
    return res.status(503).end();
  }
  return res.status(inserted ? 201 : 200).end();
}
