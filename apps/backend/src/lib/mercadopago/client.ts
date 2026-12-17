const apiOrigin = "https://api.mercadopago.com";
const checkoutHosts = new Set(["www.mercadopago.com.co", "www.mercadopago.com", "sandbox.mercadopago.com.co", "sandbox.mercadopago.com"]);

interface PreferenceItem {
  id: string;
  title: string;
  quantity: number;
  unit_price: number;
  currency_id: "COP";
}

export interface CreatePreferenceRequest {
  items: PreferenceItem[];
  external_reference: string;
  auto_return: "approved";
  back_urls: { success: string; pending: string; failure: string };
}

export interface CreatePreferenceResponse {
  id: string;
  init_point: string;
  sandbox_init_point?: string;
}

export interface GetPaymentRequest { paymentId: string }

export interface GetPaymentResponse {
  id: number;
  status: string;
  transaction_amount: number;
  currency_id: string;
  external_reference: string;
  collector_id: number;
  live_mode: boolean;
}

export interface PreferenceSnapshot {
  attemptId: string;
  storefrontOrigin: string;
  total: number;
  lines: readonly { variantId: string; title: string; quantity: number; unitPrice: number }[];
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function buildPreference(snapshot: PreferenceSnapshot): CreatePreferenceRequest {
  const origin = URL.parse(snapshot.storefrontOrigin);
  if (!origin || origin.protocol !== "https:" || origin.origin !== snapshot.storefrontOrigin || !origin.hostname.includes(".") || /^(?:\d+\.|.*\.localhost$)/.test(origin.hostname)) {
    throw new Error("Invalid Checkout Pro return origin");
  }
  if (!/^[A-Za-z0-9_-]+$/.test(snapshot.attemptId) || !isPositiveInteger(snapshot.total) || !snapshot.lines.length) {
    throw new Error("Invalid checkout snapshot");
  }
  let subtotal = 0;
  const items = snapshot.lines.map(({ variantId, title, quantity, unitPrice }): PreferenceItem => {
    if (!isText(variantId) || !isText(title) || !isPositiveInteger(quantity) || !isPositiveInteger(unitPrice)) {
      throw new Error("Invalid checkout line");
    }
    subtotal += quantity * unitPrice;
    return { id: variantId, title, quantity, unit_price: unitPrice, currency_id: "COP" };
  });
  if (subtotal !== snapshot.total) throw new Error("Checkout line amounts do not match the total");

  const back = `${origin.origin}/checkout/resultado/${snapshot.attemptId}`;
  return {
    items, external_reference: snapshot.attemptId, auto_return: "approved",
    back_urls: { success: `${back}?result=success`, pending: `${back}?result=pending`, failure: `${back}?result=failure` },
  };
}

export class MercadoPagoError extends Error {
  constructor(readonly code: "invalid_request" | "invalid_response" | "unavailable" | "http_error", readonly status?: number) {
    super("Mercado Pago request failed");
  }
}

function isCheckoutUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const url = URL.parse(value);
  return !!url && url.protocol === "https:" && checkoutHosts.has(url.hostname) && !url.username && !url.password && !url.port;
}

export class MercadoPagoClient {
  readonly #accessToken: string;

  constructor(accessToken: string, private readonly send: typeof fetch = fetch) {
    if (!accessToken || /\s/.test(accessToken)) throw new MercadoPagoError("invalid_request");
    this.#accessToken = accessToken;
  }

  async createPreference(request: CreatePreferenceRequest): Promise<CreatePreferenceResponse> {
    const body = validatePreference(request);
    const { id, init_point, sandbox_init_point } = await this.request("POST", "/checkout/preferences", body);
    if (!isText(id) || !isCheckoutUrl(init_point) || (sandbox_init_point != null && !isCheckoutUrl(sandbox_init_point))) {
      throw new MercadoPagoError("invalid_response");
    }
    return { id, init_point, ...(sandbox_init_point ? { sandbox_init_point } : {}) };
  }

  async getPayment({ paymentId }: GetPaymentRequest): Promise<GetPaymentResponse> {
    if (!/^[1-9]\d{0,15}$/.test(paymentId)) throw new MercadoPagoError("invalid_request");
    const { id, status, transaction_amount, currency_id, external_reference, collector_id, live_mode } = await this.request("GET", `/v1/payments/${paymentId}`);
    if (!isPositiveInteger(id) || String(id) !== paymentId || !isText(status) || !isPositiveInteger(transaction_amount) ||
        !isText(currency_id) || !isText(external_reference) || !isPositiveInteger(collector_id) || typeof live_mode !== "boolean") {
      throw new MercadoPagoError("invalid_response");
    }
    return { id, status, transaction_amount, currency_id, external_reference, collector_id, live_mode };
  }

  private async request(method: "GET" | "POST", path: string, body?: CreatePreferenceRequest): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await this.send(`${apiOrigin}${path}`, {
        method, redirect: "error", signal: AbortSignal.timeout(8000),
        headers: { Authorization: `Bearer ${this.#accessToken}`, ...(body ? { "Content-Type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch {
      throw new MercadoPagoError("unavailable");
    }
    if (!response.ok) throw new MercadoPagoError("http_error", response.status);

    try {
      const payload: unknown = await response.json();
      if (payload && typeof payload === "object" && !Array.isArray(payload)) return payload as Record<string, unknown>;
    } catch { /* Provider response details must not escape the client. */ }
    throw new MercadoPagoError("invalid_response");
  }
}

function validatePreference(input: CreatePreferenceRequest): CreatePreferenceRequest {
  try {
    const rebuilt = buildPreference({
      attemptId: input.external_reference,
      storefrontOrigin: new URL(input.back_urls.success).origin,
      total: input.items.reduce((sum, item) => sum + item.unit_price * item.quantity, 0),
      lines: input.items.map(item => ({ variantId: item.id, title: item.title, quantity: item.quantity, unitPrice: item.unit_price })),
    });
    if (input.auto_return !== rebuilt.auto_return || input.items.some(item => item.currency_id !== "COP") ||
        input.back_urls.success !== rebuilt.back_urls.success || input.back_urls.pending !== rebuilt.back_urls.pending ||
        input.back_urls.failure !== rebuilt.back_urls.failure) {
      throw new MercadoPagoError("invalid_request");
    }
    return rebuilt;
  } catch {
    throw new MercadoPagoError("invalid_request");
  }
}
