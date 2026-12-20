import { createHash } from "node:crypto";
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { Modules } from "@medusajs/framework/utils";
import SelectionCartService from "../../modules/selection-cart/service";
import { SELECTION_CART_MODULE } from "../../modules/selection-cart";
import { HANDLES } from "../../scripts/ferready-first15-plan";
import { eligibleFirst15 } from "./first15-eligibility";
import { commerceCart } from "./commerce";
import { useNativeSelectionCart } from "../checkout/start/start-checkout";

function session(req: MedusaRequest): string | null {
  const token = req.headers["x-selection-token"];
  return typeof token === "string" && /^[a-f0-9]{64}$/.test(token)
    ? createHash("sha256").update(token).digest("hex") : null;
}

async function readEligibility(req: MedusaRequest) {
  try {
    return await eligibleFirst15(req.scope);
  } catch {
    return new Map<string, string>();
  }
}

async function respond(req: MedusaRequest, res: MedusaResponse, hash: string, eligibility?: Map<string, string>) {
  const service: SelectionCartService = req.scope.resolve(SELECTION_CART_MODULE);
  const [lines, eligible] = await Promise.all([
    service.listSelectionLines({ session_hash: hash }, { take: 100 }),
    eligibility ?? readEligibility(req),
  ]);
  res.setHeader("Cache-Control", "no-store");
  res.json({
    pricing_status: "pending",
    checkout_allowed: false,
    eligible_slugs: [...eligible.keys()].sort(),
    items: lines.filter((line) => line.quantity > 0).map(({ slug, quantity }) => ({ slug, quantity })),
  });
}

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const hash = session(req);
  if (!hash) { res.status(401).json({ message: "Session required" }); return; }
  if (useNativeSelectionCart()) {
    await commerceCart(req, res, hash); return;
  }
  await respond(req, res, hash);
}

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const hash = session(req);
  if (!hash) { res.status(401).json({ message: "Session required" }); return; }
  const body = req.body as Record<string, unknown> | null;
  if (!body || Object.keys(body).some((key) => !["slug", "quantity"].includes(key)) ||
      typeof body.slug !== "string" || body.slug.length > 150 ||
      !Number.isInteger(body.quantity) || (body.quantity as number) < 0 || (body.quantity as number) > 20) {
    res.status(400).json({ message: "Expected product slug and quantity from 0 to 20" }); return;
  }
  if (useNativeSelectionCart()) {
    await commerceCart(req, res, hash, { slug: body.slug, quantity: body.quantity as number }); return;
  }
  const service: SelectionCartService = req.scope.resolve(SELECTION_CART_MODULE);
  const slug = body.slug;
  const quantity = body.quantity as number;
  const saved = await service.listSelectionLines({ session_hash: hash, slug });
  if (quantity === 0) {
    for (const line of saved) await service.updateSelectionLines({ id: line.id, quantity: 0 });
    await respond(req, res, hash);
    return;
  }

  const eligibility = await readEligibility(req);
  let productId = eligibility.get(slug);
  if (!productId) {
    // Existing lines remain removable and can be reduced after eligibility is
    // withdrawn. Historical lines retain the previous approved-cart policy.
    if (saved.length === 1 && saved[0].quantity > 0) {
      if (quantity <= saved[0].quantity) productId = saved[0].product_id;
      else if (!HANDLES.includes(slug)) {
        const [product] = await req.scope.resolve(Modules.PRODUCT).listProducts(
          { handle: slug }, { select: ["id", "metadata"] },
        );
        if (product?.id === saved[0].product_id && product.metadata?.approved_by &&
            product.metadata.reference && product.metadata.pricing_status === "quote_required") productId = product.id;
      }
    }
    if (!productId) {
      res.status(404).json({ message: "Approved selection product not available" }); return;
    }
  }
  // Stable primary key prevents duplicate product lines, even on request retries.
  const id = `sel_${createHash("sha256").update(`${hash}:${productId}`).digest("hex")}`;
  const [existing] = await service.listSelectionLines({ id });
  const data = { id, session_hash: hash, product_id: productId, slug, quantity };
  if (existing) await service.updateSelectionLines(data);
  else {
    try { await service.createSelectionLines(data); }
    catch (error) {
      // A competing first write can only collide on this session/product key.
      const [created] = await service.listSelectionLines({ id });
      if (!created) throw error;
      await service.updateSelectionLines(data);
    }
  }
  await respond(req, res, hash, eligibility);
}
