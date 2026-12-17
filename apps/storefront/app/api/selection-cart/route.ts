import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { isDemoEnabled } from "@/lib/prototype.mjs";
import { approvedCatalog } from "@/lib/approved-catalog";
import { parseCommerceCart } from "@/lib/commerce-cart";

export const dynamic = "force-dynamic";
const COOKIE = "ferready-selection";
const allowedSlugs = new Set(approvedCatalog.products.map(({ handle }) => handle));

async function proxy(request: NextRequest) {
  if (isDemoEnabled(process.env.FERREADY_DEMO)) return new NextResponse(null, { status: 404 });
  // Behind a reverse proxy, nextUrl can point to the internal listener.
  // Use deployment configuration rather than trusting request forwarding headers.
  const storefrontOrigin = process.env.STOREFRONT_ORIGIN ??
    (process.env.NODE_ENV === "production" ? undefined : request.nextUrl.origin);
  if (request.method !== "GET" && (!storefrontOrigin || request.headers.get("origin") !== storefrontOrigin)) {
    return NextResponse.json({ message: "Origin not allowed" }, { status: 403 });
  }
  const jar = await cookies();
  const stored = jar.get(COOKIE)?.value;
  const token = stored && /^[a-f0-9]{64}$/.test(stored) ? stored : randomBytes(32).toString("hex");
  try {
    const body = request.method === "POST" ? await request.text() : undefined;
    if (body && body.length > 512) return new NextResponse(null, { status: 413 });
    const response = await fetch(`${process.env.MEDUSA_BACKEND_URL ?? "http://127.0.0.1:9000"}/selection-cart`, {
      method: request.method,
      headers: { "Content-Type": "application/json", "x-selection-token": token },
      body,
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
    const headers = { "Cache-Control": "no-store" };
    if (!response.ok) return NextResponse.json({ message: "No pudimos recuperar o guardar la selección." }, {
      status: response.status, headers,
    });
    const data = await response.json();
    if (data.checkout_allowed !== false || !Array.isArray(data.items)) throw new Error("Invalid selection response");
    const commerce = parseCommerceCart(data, [...allowedSlugs]);
    const result = NextResponse.json({
      ...(commerce ? { mode: commerce.mode, prices: commerce.prices, totals: commerce.totals } : {}),
      pricing_status: commerce ? "medusa" : "pending",
      checkout_allowed: false,
      items: commerce ? commerce.items : data.items.flatMap((line: { slug?: unknown; quantity?: unknown } | null) =>
        line && typeof line.slug === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(line.slug) &&
        typeof line.quantity === "number" && Number.isInteger(line.quantity) && line.quantity > 0 && line.quantity <= 20
          ? [{ slug: line.slug, quantity: line.quantity }] : []),
      eligible_slugs: Array.isArray(data.eligible_slugs)
        ? data.eligible_slugs.filter((slug: unknown) => typeof slug === "string" && allowedSlugs.has(slug))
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
