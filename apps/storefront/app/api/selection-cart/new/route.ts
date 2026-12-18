import { cookies } from "next/headers";
import type { NextRequest } from "next/server";
import { usesApprovedCatalog } from "@/lib/approved-catalog";
import { startNewSelectionCart } from "@/lib/new-selection-cart";
import { isDemoEnabled } from "@/lib/prototype.mjs";

export function POST(request: NextRequest) {
  return startNewSelectionCart(request, {
    enabled: process.env.NODE_ENV === "development" && usesApprovedCatalog && !isDemoEnabled(process.env.FERREADY_DEMO),
    origin: process.env.STOREFRONT_ORIGIN ?? request.nextUrl.origin,
    readToken: async () => (await cookies()).get("ferready-selection")?.value,
  });
}
