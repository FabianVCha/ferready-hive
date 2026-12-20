import { cookies } from "next/headers";
import type { NextRequest } from "next/server";
import { usesApprovedCatalog } from "@/lib/approved-catalog";
import { checkoutAvailability, checkoutStart, isPublicCheckoutOrigin, resolveCheckoutMode } from "@/lib/checkout-start";
import { isDemoEnabled } from "@/lib/prototype.mjs";

export const dynamic = "force-dynamic";

function configuredMode(live: boolean) {
  if (live && !isPublicCheckoutOrigin(process.env.STOREFRONT_ORIGIN ?? "")) return null;
  return resolveCheckoutMode(process.env.NODE_ENV,
    isDemoEnabled(process.env.FERREADY_DEMO), usesApprovedCatalog, process.env.FERREADY_CHECKOUT_MODE);
}

function backendUrl() {
  return process.env.MEDUSA_BACKEND_URL ?? "http://127.0.0.1:9000";
}

export function GET() {
  const live = process.env.NODE_ENV === "production";
  return checkoutAvailability(configuredMode(live), backendUrl(), fetch, live);
}

export function POST(request: NextRequest) {
  const live = process.env.NODE_ENV === "production";
  return checkoutStart(request, {
    mode: configuredMode(live),
    backend: backendUrl(),
    live,
    // Never fall back to a request-derived origin on the live storefront.
    origin: process.env.STOREFRONT_ORIGIN ?? (live ? "" : request.nextUrl.origin),
    readToken: async () => (await cookies()).get("ferready-selection")?.value,
  });
}
