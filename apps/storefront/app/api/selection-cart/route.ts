import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { isDemoEnabled } from "@/lib/prototype.mjs";
import { approvedCatalog, usesApprovedCatalog } from "@/lib/approved-catalog";
import { parseCommerceCart } from "@/lib/commerce-cart";
import { cartQuoteConfig, isStorefrontCommerceRequest, nativeGuestCart, ownedCartIdPattern, prepareCartQuote, quoteSavedCart, readBoundedCartJSON } from "@/lib/cart-quote.server";

export const dynamic = "force-dynamic";
const COOKIE = "ferready-selection";
const CART_COOKIE = "ferready-commerce-cart";
const approvedReferences = new Map(approvedCatalog.products.map(({ handle, reference }) => [handle, reference]));
const allowedSlugs = [...approvedReferences.keys()];

async function proxy(request: NextRequest) {
  if (isDemoEnabled(process.env.FERREADY_DEMO)) return new NextResponse(null, { status: 404 });
  const quoteOnly = request.method === "GET" && request.nextUrl.searchParams.get("quote") === "1";
  const createCart = request.method === "POST" && request.nextUrl.searchParams.get("commercial-cart") === "1";
  const commercial = quoteOnly || createCart;
  const config = commercial && usesApprovedCatalog ? cartQuoteConfig() : null;
  const headers = { "Cache-Control": "no-store" };
  if (commercial && !config) return new NextResponse(null, { status: 404, headers });
  // Behind a reverse proxy, nextUrl can point to the internal listener.
  // Use deployment configuration rather than trusting request forwarding headers.
  const storefrontOrigin = process.env.STOREFRONT_ORIGIN ??
    (process.env.NODE_ENV === "production" ? undefined : request.nextUrl.origin);
  if (commercial && !isStorefrontCommerceRequest(request, storefrontOrigin, createCart)) {
    return new NextResponse(null, { status: 403, headers });
  }
  if (request.method !== "GET" && (!storefrontOrigin || request.headers.get("origin") !== storefrontOrigin)) {
    return NextResponse.json({ message: "Origin not allowed" }, { status: 403, headers });
  }
  const jar = await cookies();
  const stored = jar.get(COOKIE)?.value;
  const owner = stored && /^[a-f0-9]{64}$/.test(stored) ? stored : null;
  if (quoteOnly && !owner) return NextResponse.json({ items: [], quote: { status: "unavailable" } }, { headers });
  if (createCart && !owner) return new NextResponse(null, { status: 401, headers });
  if (createCart && !/^"[a-f0-9]{64}"$/.test(request.headers.get("if-match") ?? "")) {
    return new NextResponse(null, { status: 400, headers });
  }
  const token = owner ?? randomBytes(32).toString("hex");
  try {
    const body = request.method === "POST" && !commercial ? await request.text() : undefined;
    if (body && body.length > 512) return new NextResponse(null, { status: 413 });
    const deadline = AbortSignal.timeout(8000);
    const signal = commercial ? AbortSignal.any([request.signal, deadline]) : deadline;
    const backend = config?.origin ?? process.env.MEDUSA_BACKEND_URL ?? "http://127.0.0.1:9000";
    const response = await fetch(`${backend}/selection-cart`, {
      method: commercial ? "GET" : request.method,
      headers: { "Content-Type": "application/json", "x-selection-token": token },
      body,
      cache: "no-store",
      signal,
      ...(commercial ? { redirect: "error" } : {}),
    });
    if (!response.ok) return NextResponse.json({ message: "No pudimos recuperar o guardar la selección." }, {
      status: response.status, headers,
    });
    const data = await (commercial ? readBoundedCartJSON(response, signal) : response.json()) as {
      checkout_allowed?: unknown;
      items?: unknown;
      eligible_slugs?: unknown;
    };
    if (data?.checkout_allowed !== false || !Array.isArray(data.items)) throw new Error("Invalid selection response");
    const items = data.items.flatMap((line: { slug?: unknown; quantity?: unknown } | null) =>
      line && typeof line.slug === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(line.slug) &&
      typeof line.quantity === "number" && Number.isInteger(line.quantity) && line.quantity > 0 && line.quantity <= 20
        ? [{ slug: line.slug, quantity: line.quantity }] : []);
    if (config && owner) {
      const selection = items.length === data.items.length ? prepareCartQuote(config, items, approvedReferences) : null;
      if (createCart) {
        if (!selection || request.headers.get("if-match") !== `"${selection.revision}"`) {
          return NextResponse.json({ items, guestCart: "changed" }, { status: 412, headers });
        }
        // A browser disconnect cannot confirm whether the native create committed.
        // Let the bounded request finish; repeats use the same key either way.
        const result = await nativeGuestCart(config, selection, owner, { mode: "create" });
        const reply = NextResponse.json({ items, revision: selection.revision, guestCart: result.state, quote: result.quote }, { headers });
        if (result.state === "saved" && result.cartId) reply.cookies.set(CART_COOKIE, `${result.cartId}.${selection.revision}`, {
          httpOnly: true, sameSite: "lax",
          secure: process.env.NODE_ENV === "production" || storefrontOrigin?.startsWith("https://") === true,
          path: "/", maxAge: 60 * 60 * 24 * 30,
        });
        return reply;
      }
      if (!selection) return NextResponse.json({ items, quote: { status: "unavailable" } }, { headers });
      const quoteSignal = AbortSignal.any([request.signal, AbortSignal.timeout(5000)]);
      const [cartId, cartRevision] = jar.get(CART_COOKIE)?.value.split(".") ?? [];
      const [quote, owned] = await Promise.all([
        quoteSavedCart(config, items, approvedReferences, { signal: quoteSignal }),
        cartId && cartRevision === selection.revision && ownedCartIdPattern.test(cartId)
          ? nativeGuestCart(config, selection, owner, { mode: "read", cartId }, { signal: quoteSignal })
          : undefined,
      ]);
      return NextResponse.json({
        items, quote: owned?.state === "saved" ? owned.quote : quote,
        revision: selection.revision, guestCart: owned?.state,
      }, { headers });
    }
    // Only the regular selection response carries native local cart amounts.
    const commerce = parseCommerceCart(data, allowedSlugs);
    const result = NextResponse.json({
      ...(commerce ? { mode: commerce.mode, prices: commerce.prices, totals: commerce.totals } : {}),
      pricing_status: commerce ? "medusa" : "pending",
      checkout_allowed: false,
      items: commerce?.items ?? items,
      eligible_slugs: Array.isArray(data.eligible_slugs)
        ? data.eligible_slugs.filter((slug: unknown) => typeof slug === "string" && approvedReferences.has(slug))
        : [],
    }, { headers });
    if (response.ok && token !== stored) result.cookies.set(COOKIE, token, {
      httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production",
      path: "/", maxAge: 60 * 60 * 24 * 30,
    });
    return result;
  } catch {
    return NextResponse.json({ message: "No pudimos conectar con el carrito. Intenta de nuevo." }, {
      status: 503, headers: { "Cache-Control": "no-store" },
    });
  }
}
export const GET = proxy;
export const POST = proxy;
