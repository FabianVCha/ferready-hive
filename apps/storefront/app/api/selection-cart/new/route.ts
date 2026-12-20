import { cookies } from "next/headers";
import type { NextRequest } from "next/server";
import { usesApprovedCatalog } from "@/lib/approved-catalog";
import { startNewSelectionCart } from "@/lib/new-selection-cart";
import { isDemoEnabled } from "@/lib/prototype.mjs";
import { isPublicCheckoutOrigin, resolveCheckoutMode } from "@/lib/checkout-start";

export function POST(request: NextRequest) {
  const live = process.env.NODE_ENV === "production";
  const origin = process.env.STOREFRONT_ORIGIN ?? (live ? undefined : request.nextUrl.origin);
  return startNewSelectionCart(request, {
    enabled: resolveCheckoutMode(process.env.NODE_ENV, isDemoEnabled(process.env.FERREADY_DEMO), usesApprovedCatalog,
      process.env.FERREADY_CHECKOUT_MODE) !== null && (!live || isPublicCheckoutOrigin(origin ?? "")),
    origin,
    readToken: async () => (await cookies()).get("ferready-selection")?.value,
  });
}
