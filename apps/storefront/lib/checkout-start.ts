import type { CommerceCart } from "./commerce-cart";
import { parseCheckoutContact, type CheckoutContact } from "./checkout-contact.ts";

type CheckoutMode = "mercadopago";
type CheckoutStart = { mode: CheckoutMode; checkout_url: string; total: number; currency: "COP" };
export type CheckoutState = "idle" | "pending" | "error";

export const CHECKOUT_START_PATH = "/api/checkout/start";
export const CHECKOUT_START_ERROR = "No pudimos iniciar el pago. Intenta de nuevo.";
// Keep the handoff allowlist aligned with the backend Mercado Pago Orders client.
const mercadoPagoHosts = new Set([
  "www.mercadopago.com.co", "www.mercadopago.com", "sandbox.mercadopago.com.co", "sandbox.mercadopago.com",
]);

export function resolveCheckoutMode(runtime: string | undefined, demo: boolean, approvedCatalog: boolean,
  configured?: string): CheckoutMode | null {
  const permittedRuntime = runtime === "development" || (runtime === "production" && configured === "mercadopago");
  return permittedRuntime && !demo && approvedCatalog ? "mercadopago" : null;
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

function parseCheckoutStart(value: unknown, live = false): CheckoutStart | null {
  const data = record(value);
  if (!data) return null;
  const { mode, checkout_url, total, currency } = data;
  if (!positiveInteger(total) || currency !== "COP" || typeof checkout_url !== "string") return null;
  if (mode !== "mercadopago") return null;
  try {
    const url = new URL(checkout_url);
    if (url.protocol === "https:" && mercadoPagoHosts.has(url.hostname) && !url.port && !url.username && !url.password &&
        (!live || !url.hostname.startsWith("sandbox."))) {
      return { mode, checkout_url: url.href, total, currency };
    }
  } catch { /* Invalid destination. */ }
  return null;
}

function json(data: object, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

function checkoutBackendOrigin(backend: string, live: boolean): string | null {
  const url = URL.parse(backend);
  if (!url || url.protocol !== "http:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) return null;
  if (live) return url.origin === "http://backend:9000" ? url.origin : null;
  return url.hostname === "127.0.0.1" || url.hostname === "localhost" ? url.origin : null;
}

export function isPublicCheckoutOrigin(value: string): boolean {
  const url = URL.parse(value);
  return url?.protocol === "https:" && url.origin === value;
}

function backendRequest(backend: string, send: typeof fetch, checkout?: { token: string; contact: CheckoutContact }) {
  return send(`${backend.replace(/\/$/, "")}/checkout/start`, {
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10000),
    ...(checkout ? {
      method: "POST",
      headers: { "x-selection-token": checkout.token, "Content-Type": "application/json" },
      body: JSON.stringify(checkout.contact),
    } : { method: "GET" }),
  });
}

function logCheckout(method: "GET" | "POST", stage: string, status: number,
  details: { upstreamStatus?: number; enabled?: boolean } = {}) {
  if (process.env.NODE_ENV === "development") {
    console.info("[checkout:storefront]", { method, stage, status, ...details });
  }
}

export async function checkoutAvailability(mode: CheckoutMode | null, backend: string, send = fetch, live = false) {
  const origin = checkoutBackendOrigin(backend, live);
  if (!mode || !origin) {
    logCheckout("GET", "availability", 200, { enabled: false });
    return json({ enabled: false });
  }
  let upstreamStatus: number | undefined;
  try {
    const response = await backendRequest(origin, send);
    upstreamStatus = response.status;
    const enabled = response.ok && readCheckoutAvailability(await response.json());
    logCheckout("GET", response.ok ? "availability" : "medusa_http_error", 200, { upstreamStatus, enabled });
    return json({ enabled });
  } catch {
    logCheckout("GET", upstreamStatus === undefined ? "medusa_transport" : "medusa_response", 200, { upstreamStatus, enabled: false });
    return json({ enabled: false });
  }
}

const maxContactBytes = 4096;

async function readContactPayload(request: Request) {
  const mediaType = request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  const length = request.headers.get("content-length");
  if (new URL(request.url).search || mediaType !== "application/json" || !request.body ||
      (length !== null && (!/^\d+$/.test(length) || Number(length) > maxContactBytes))) return null;

  // Content-Length is only an early check. Enforce the byte budget even for streamed bodies.
  const reader = request.body.getReader();
  const bytes = new Uint8Array(maxContactBytes);
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.byteLength > maxContactBytes) {
        void reader.cancel().catch(() => {});
        return null;
      }
      bytes.set(value, size);
      size += value.byteLength;
    }
    const body = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size));
    return parseCheckoutContact(JSON.parse(body));
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

export async function checkoutStart(request: Request, options: {
  mode: CheckoutMode | null;
  backend: string;
  origin: string;
  live?: boolean;
  readToken: () => Promise<string | undefined>;
}, send = fetch) {
  const failure = (stage: string, status: number, details?: { upstreamStatus: number }) => {
    logCheckout("POST", stage, status, details);
    return json({ message: CHECKOUT_START_ERROR }, status);
  };
  const backend = checkoutBackendOrigin(options.backend, options.live ?? false);
  if (!options.mode || !backend || (options.live && !isPublicCheckoutOrigin(options.origin))) return failure("configuration", 404);
  if (!options.origin || request.headers.get("origin") !== options.origin) return failure("origin", 403);
  let stage = "session";
  try {
    const token = await options.readToken();
    if (!token || !/^[a-f0-9]{64}$/.test(token)) return failure("session", 401);
    const contact = await readContactPayload(request);
    if (!contact) return failure("request_payload", 400);

    stage = "medusa_transport";
    const response = await backendRequest(backend, send, { token, contact });
    if (!response.ok) {
      const status = response.status >= 400 && response.status < 500 ? response.status : 503;
      return failure("medusa_http_error", status, { upstreamStatus: response.status });
    }
    stage = "medusa_response";
    const result = parseCheckoutStart(await response.json().catch(() => null), options.live);
    if (result?.mode !== options.mode) return failure(stage, 502, { upstreamStatus: response.status });
    logCheckout("POST", "checkout_ready", 200, { upstreamStatus: response.status });
    return json(result);
  } catch {
    return failure(stage, 503);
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

export async function submitCheckout(allowed: boolean, details: unknown, active: { current: AbortController | null },
  onState: (state: CheckoutState) => void, navigate: (url: string) => void, send = fetch) {
  if (!allowed || active.current) return;
  const contact = parseCheckoutContact(details);
  if (!contact) return;
  const controller = new AbortController();
  active.current = controller;
  onState("pending");
  try {
    const response = await send(CHECKOUT_START_PATH, {
      method: "POST", mode: "same-origin", credentials: "same-origin", cache: "no-store", redirect: "error",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify(contact),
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
