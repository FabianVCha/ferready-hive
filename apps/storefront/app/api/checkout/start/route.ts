import { cookies } from "next/headers";
import type { NextRequest } from "next/server";
import { usesApprovedCatalog } from "@/lib/approved-catalog";
import { checkoutAvailability, checkoutStart, resolveCheckoutMode } from "@/lib/checkout-start";
import { isDemoEnabled } from "@/lib/prototype.mjs";

export const dynamic = "force-dynamic";

function configuredMode() {
  return resolveCheckoutMode(process.env.NODE_ENV, process.env.FERREADY_CHECKOUT_MODE,
    isDemoEnabled(process.env.FERREADY_DEMO), usesApprovedCatalog);
}

function backendUrl() {
  return process.env.MEDUSA_BACKEND_URL ?? "http://127.0.0.1:9000";
}

export function GET() {
  return checkoutAvailability(configuredMode(), backendUrl());
}

export function POST(request: NextRequest) {
  return checkoutStart(request, {
    mode: configuredMode(),
    backend: backendUrl(),
    // Match the cart proxy: prefer the configured storefront origin, not forwarded headers.
    origin: process.env.STOREFRONT_ORIGIN ?? request.nextUrl.origin,
    readToken: async () => (await cookies()).get("ferready-selection")?.value,
  });
}
