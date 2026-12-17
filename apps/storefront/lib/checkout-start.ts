import type { CommerceCart } from "./commerce-cart";

type CheckoutMode = "preview" | "test";
type CheckoutStart = { mode: CheckoutMode; checkout_url: string; total: number; currency: "COP" };
export type CheckoutState = "idle" | "pending" | "error";

export const CHECKOUT_START_PATH = "/api/checkout/start";
const PREVIEW_PATH = "/checkout/prueba";
// Keep the handoff allowlist aligned with the backend Mercado Pago Orders client.
const testHosts = new Set([
  "www.mercadopago.com.co", "www.mercadopago.com", "sandbox.mercadopago.com.co", "sandbox.mercadopago.com",
]);

export function resolveCheckoutMode(runtime: string | undefined, mode: string | undefined, demo: boolean, approvedCatalog: boolean) {
  return runtime === "development" && !demo && approvedCatalog && (mode === "preview" || mode === "test") ? mode : null;
}

function record(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function positiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function readCheckoutAvailability(value: unknown): boolean {
  return record(value)?.enabled === true;
}

function parseCheckoutStart(value: unknown): CheckoutStart | null {
  const data = record(value);
  if (!data) return null;
  const { mode, checkout_url, total, currency } = data;
  if (!positiveInteger(total) || currency !== "COP" || typeof checkout_url !== "string") return null;
  if (mode === "preview" && checkout_url === PREVIEW_PATH) return { mode, checkout_url, total, currency };
  if (mode !== "test") return null;
  try {
    const url = new URL(checkout_url);
    if (url.protocol === "https:" && testHosts.has(url.hostname) && !url.port && !url.username && !url.password) {
      return { mode, checkout_url: url.href, total, currency };
    }
  } catch { /* Invalid destination. */ }
  return null;
}

function json(data: object, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

function backendRequest(backend: string, method: "GET" | "POST", mode: CheckoutMode, send: typeof fetch, token?: string) {
  return send(`${backend.replace(/\/$/, "")}/checkout/start`, {
    method, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10000),
    headers: { "x-ferready-checkout-mode": mode, ...(token ? { "x-selection-token": token } : {}) },
  });
}

export async function checkoutAvailability(mode: CheckoutMode | null, backend: string, send = fetch) {
  if (mode) {
    try {
      const response = await backendRequest(backend, "GET", mode, send);
      if (response.ok) return json({ enabled: readCheckoutAvailability(await response.json()) });
    } catch { /* Fail closed without exposing upstream details. */ }
  }
  return json({ enabled: false });
}

async function hasEmptyPayload(request: Request) {
  if (new URL(request.url).search) return false;
  try {
    const body = await request.text();
    if (!body) return true;
    if (body.length > 512) return false;
    const data = record(JSON.parse(body));
    return data !== null && Object.keys(data).length === 0;
  } catch {
    return false;
  }
}

export async function checkoutStart(request: Request, options: {
  mode: CheckoutMode | null;
  backend: string;
  origin: string;
  readToken: () => Promise<string | undefined>;
}, send = fetch) {
  const message = "No pudimos iniciar el pago. Intenta de nuevo.";
  if (!options.mode) return json({ message }, 404);
  if (!options.origin || request.headers.get("origin") !== options.origin) return json({ message }, 403);
  try {
    const token = await options.readToken();
    if (!token || !/^[a-f0-9]{64}$/.test(token)) return json({ message }, 401);
    if (!(await hasEmptyPayload(request))) return json({ message }, 400);

    const response = await backendRequest(options.backend, "POST", options.mode, send, token);
    if (!response.ok) return json({ message }, response.status >= 400 && response.status < 500 ? response.status : 503);
    const result = parseCheckoutStart(await response.json().catch(() => null));
    return result?.mode === options.mode ? json(result) : json({ message }, 502);
  } catch {
    return json({ message }, 503);
  }
}

export function canStartCheckout({ selection, enabled, ready, busy, error, cart, commerce }: {
  selection: boolean; enabled: boolean; ready: boolean; busy: boolean; error: string;
  cart: readonly { slug: string; quantity: number }[];
  commerce: CommerceCart | null;
}) {
  return selection && enabled && ready && !busy && !error && cart.length > 0
    && commerce?.mode === "commerce" && commerce.totals?.currency_code === "cop"
    && positiveInteger(commerce.totals.total) && cart.length === commerce.items.length
    && cart.every(({ slug, quantity }) => commerce.items.some(item =>
      item.slug === slug && item.quantity === quantity && positiveInteger(item.unit_price) && positiveInteger(item.total)));
}

export async function submitCheckout(allowed: boolean, active: { current: AbortController | null },
  onState: (state: CheckoutState) => void, navigate: (url: string) => void, send = fetch) {
  if (!allowed || active.current) return;
  const controller = new AbortController();
  active.current = controller;
  onState("pending");
  try {
    const response = await send(CHECKOUT_START_PATH, {
      method: "POST", mode: "same-origin", credentials: "same-origin", cache: "no-store", redirect: "error",
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
    });
    const result = response.ok ? parseCheckoutStart(await response.json()) : null;
    if (!result) throw new Error("Checkout unavailable");
    if (!controller.signal.aborted) navigate(result.checkout_url);
  } catch {
    if (!controller.signal.aborted) {
      active.current = null;
      onState("error");
    }
  }
}
