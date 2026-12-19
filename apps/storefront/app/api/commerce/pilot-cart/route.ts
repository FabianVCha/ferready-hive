import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { isStorefrontCommerceRequest, nativeGuestCart, quotePreparedCart, quotePriceRevision } from "@/lib/cart-quote.server";
import { commercialPilot, pilotCartCookie, pilotOwnerCookie, pilotOwnerPattern, preparePilotSelection } from "@/lib/commerce-pilot.server";
import { parsePilotQuantity, type PilotCartReply } from "@/lib/commerce-pilot";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

async function handle(request: NextRequest) {
  const pilot = commercialPilot();
  if (!pilot) return new NextResponse(null, { status: 404, headers });
  const create = request.method === "POST";
  const origin = process.env.STOREFRONT_ORIGIN ??
    (process.env.NODE_ENV === "production" ? undefined : request.nextUrl.origin);
  if (!isStorefrontCommerceRequest(request, origin, create)) return new NextResponse(null, { status: 403, headers });
  const values = request.nextUrl.searchParams.getAll("quantity");
  const quantity = values.length === 1 ? parsePilotQuantity(values[0]) : null;
  if (!quantity) return new NextResponse(null, { status: 400, headers });

  const stored = (await cookies()).get(pilotOwnerCookie)?.value;
  const existingOwner = stored && pilotOwnerPattern.test(stored) ? stored : null;
  if (create && !existingOwner) return new NextResponse(null, { status: 401, headers });
  const owner = existingOwner ?? randomBytes(32).toString("hex");
  const expected = request.headers.get("if-match");
  if (create && !/^"[a-f0-9]{64}"$/.test(expected ?? "")) return new NextResponse(null, { status: 400, headers });
  const selection = preparePilotSelection(pilot, quantity);
  if (!selection) return new NextResponse(null, { status: 503, headers });
  const quote = await quotePreparedCart(pilot.config, selection, {
    signal: AbortSignal.any([request.signal, AbortSignal.timeout(5_000)]),
  });
  const options = {
    httpOnly: true, sameSite: "lax" as const, path: "/",
    secure: process.env.NODE_ENV === "production" || origin?.startsWith("https://") === true,
    maxAge: 60 * 60 * 24 * 30,
  };
  function reply(body: PilotCartReply, status = 200) {
    const result = NextResponse.json(body, { status, headers });
    if (!existingOwner) result.cookies.set(pilotOwnerCookie, owner, options);
    return result;
  }
  if (quote.status !== "quoted") return reply({ quote }, quote.status === "line_unavailable" ? 409 : 503);
  const revision = quotePriceRevision(owner, selection.revision, quote);
  if (!create) return reply({ quote, revision });
  if (expected !== `"${revision}"`) return reply({ quote, revision, reconfirm: true }, 412);

  const cart = await nativeGuestCart(pilot.config, selection, owner, { mode: "create", confirmedQuote: quote });
  if (cart.conflict === "quote_changed") return reply({ reconfirm: true }, 409);
  if (cart.conflict === "recovery_required") return reply({ recovery: "manual" }, 409);
  if (cart.state === "saved" && cart.cartId && cart.quote?.status === "quoted") {
    // A successful response still has to match the quote the shopper confirmed.
    const savedRevision = quotePriceRevision(owner, selection.revision, cart.quote);
    if (savedRevision !== revision) return reply({ recovery: "manual" }, 409);
    const result = reply({ quote: cart.quote, revision, guestCart: "saved" });
    result.cookies.set(pilotCartCookie, `${cart.cartId}.${quantity}`, options);
    return result;
  }
  return reply({ quote: cart.quote ?? quote, revision, guestCart: cart.state }, 409);
}

export const GET = handle;
export const POST = handle;
