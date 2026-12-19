import { isReconcilableOrderId } from "./order-status";

const ordersEndpoint = "https://api.mercadopago.com/v1/orders";
const checkoutHosts = new Set(["mercadopago.com.co", "www.mercadopago.com.co", "www.mercadopago.com", "sandbox.mercadopago.com.co", "sandbox.mercadopago.com"]);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface OrderItem {
  title: string;
  quantity: number;
  unit_price: string;
}

interface OrderPayerAddress {
  state: string;
  city: string;
  street_name?: string;
  street_number?: string;
  neighborhood?: string;
  zip_code?: string;
  complement?: string;
}

type OrderReturnUrls = {
  success_url: string;
  failure_url: string;
  pending_url: string;
  auto_return: "approved";
};

export interface CreateOrderRequest {
  type: "online";
  processing_mode: "manual";
  total_amount: string;
  external_reference: string;
  payer?: { email: string; address?: OrderPayerAddress };
  config: { payment_method: { max_installments: 1 }; online: OrderReturnUrls };
  items: OrderItem[];
}

export interface CreateOrderResponse {
  id: string;
  status: string;
  checkout_url: string;
  external_reference: string;
  total_amount: string;
  currency: "COP";
}

export interface OrderSnapshot {
  attemptId: string;
  total: number;
  payerEmail?: string;
  payerAddress?: OrderPayerAddress;
  returnOrigin: string;
  lines: readonly { title: string; quantity: number; unitPrice: number }[];
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function readCop(value: unknown): number {
  if (typeof value !== "string" || !/^[1-9]\d*(?:\.0{1,2})?$/.test(value)) throw new Error("Invalid COP amount");
  const amount = Number(value);
  if (!isPositiveInteger(amount)) throw new Error("Invalid COP amount");
  return amount;
}

export function parseCheckoutReturnOrigin(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const url = URL.parse(value);
  if (!url || (value !== url.origin && value !== `${url.origin}/`)) return null;
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  return url.protocol === "https:" || (url.protocol === "http:" && loopback) ? url.origin : null;
}

export function buildOrder(snapshot: OrderSnapshot): CreateOrderRequest {
  if (typeof snapshot.attemptId !== "string" || !/^[A-Za-z0-9_-]+$/.test(snapshot.attemptId) || !isPositiveInteger(snapshot.total) || !snapshot.lines.length) {
    throw new Error("Invalid checkout snapshot");
  }
  if (snapshot.payerEmail !== undefined && (typeof snapshot.payerEmail !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(snapshot.payerEmail))) {
    throw new Error("Invalid checkout payer email");
  }
  const returnOrigin = parseCheckoutReturnOrigin(snapshot.returnOrigin);
  if (!returnOrigin) throw new Error("Invalid checkout return origin");

  let subtotal = 0;
  const items = snapshot.lines.map(({ title, quantity, unitPrice }): OrderItem => {
    if (!isText(title) || !isPositiveInteger(quantity) || !isPositiveInteger(unitPrice)) throw new Error("Invalid checkout line");
    subtotal += quantity * unitPrice;
    return { title, quantity, unit_price: String(unitPrice) };
  });
  if (subtotal !== snapshot.total) throw new Error("Checkout line amounts do not match the total");

  let address: OrderPayerAddress | undefined;
  if (snapshot.payerAddress !== undefined) {
    const { state, city, street_name, street_number, neighborhood, zip_code, complement } = snapshot.payerAddress;
    if (!snapshot.payerEmail || !isText(state) || !isText(city) ||
        ![street_name, street_number, neighborhood, zip_code, complement].every(value => value === undefined || isText(value))) {
      throw new Error("Invalid checkout payer address");
    }
    address = { state, city, ...(street_name ? { street_name } : {}), ...(street_number ? { street_number } : {}),
      ...(neighborhood ? { neighborhood } : {}), ...(zip_code ? { zip_code } : {}), ...(complement ? { complement } : {}) };
  }

  return {
    type: "online", processing_mode: "manual", total_amount: String(snapshot.total),
    external_reference: snapshot.attemptId,
    ...(snapshot.payerEmail ? { payer: { email: snapshot.payerEmail, ...(address ? { address } : {}) } } : {}),
    config: {
      payment_method: { max_installments: 1 },
      online: {
        success_url: `${returnOrigin}/pago/exito`,
        failure_url: `${returnOrigin}/pago/error`,
        pending_url: `${returnOrigin}/pago/pendiente`,
        auto_return: "approved",
      },
    },
    items,
  };
}

const validationCodes = [
  "empty_required_header", "invalid_idempotency_key_length", "required_properties",
  "order_items_total_amount_mismatch", "invalid_total_amount", "maximum_items",
  "unsupported_properties", "minimum_properties", "idempotency_validation_failed",
  "property_value", "property_type", "json_syntax_error",
] as const;
type ValidationCode = typeof validationCodes[number];

async function readValidationCodes(response: Response): Promise<ValidationCode[]> {
  const reader = response.body?.getReader();
  if (!reader) return [];
  const buffer = new Uint8Array(8 * 1024);
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.byteLength > buffer.length - length) {
        void reader.cancel().catch(() => {});
        return [];
      }
      buffer.set(value, length);
      length += value.byteLength;
    }
    const envelope = JSON.parse(new TextDecoder().decode(buffer.subarray(0, length))) as { code?: unknown; errors?: unknown } | null;
    const codes = new Set<ValidationCode>();
    const addCode = (value: unknown) => {
      const known = validationCodes.find(code => code === value);
      if (known) codes.add(known);
    };
    addCode(envelope?.code);
    if (Array.isArray(envelope?.errors)) {
      for (const error of envelope.errors) {
        if (error && typeof error === "object") addCode((error as { code?: unknown }).code);
      }
    }
    return [...codes];
  } finally {
    reader.releaseLock();
  }
}

export class MercadoPagoError extends Error {
  constructor(readonly code: "invalid_request" | "invalid_response" | "unavailable" | "http_error",
    readonly status?: number, readonly providerCodes?: readonly ValidationCode[], readonly retryAfterSeconds?: number) {
    super("Mercado Pago request failed");
  }
}

function validateOrder(input: CreateOrderRequest, idempotencyKey: string): CreateOrderRequest {
  try {
    if (input.type !== "online" || input.processing_mode !== "manual" || typeof idempotencyKey !== "string" || !uuid.test(idempotencyKey)) {
      throw new Error("Invalid order parameters");
    }
    if (input.payer !== undefined && !isText(input.payer?.email)) throw new Error("Invalid checkout payer email");
    const online = input.config.online;
    const returnOrigin = new URL(online.success_url).origin;
    const order = buildOrder({
      attemptId: input.external_reference,
      total: readCop(input.total_amount),
      payerEmail: input.payer?.email,
      payerAddress: input.payer?.address,
      returnOrigin,
      lines: input.items.map(item => ({ title: item.title, quantity: item.quantity, unitPrice: readCop(item.unit_price) })),
    });
    if (input.config.payment_method.max_installments !== 1 ||
        online.success_url !== order.config.online.success_url || online.failure_url !== order.config.online.failure_url ||
        online.pending_url !== order.config.online.pending_url || online.auto_return !== order.config.online.auto_return) {
      throw new Error("Invalid checkout configuration");
    }
    return order;
  } catch {
    throw new MercadoPagoError("invalid_request");
  }
}

export function isCheckoutUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const url = URL.parse(value);
  return !!url && url.protocol === "https:" && checkoutHosts.has(url.hostname) && !url.username && !url.password && !url.port;
}

function readOrder(input: unknown, sent: CreateOrderRequest, expectedSeller?: string): CreateOrderResponse {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid order response");
  const { id, status, checkout_url, external_reference, total_amount, currency, type, user_id, country_code } = input as Record<string, unknown>;
  if (typeof id !== "string" || !/^ORD[A-Z0-9]+$/.test(id) || !isText(status) || !isCheckoutUrl(checkout_url) ||
      external_reference !== sent.external_reference || currency !== "COP" || typeof total_amount !== "string" ||
      readCop(total_amount) !== readCop(sent.total_amount)) {
    throw new Error("Invalid order response");
  }
  if (expectedSeller && (type !== "online" || user_id !== expectedSeller || country_code !== "COL" ||
      !isReconcilableOrderId(id) || new URL(checkout_url).hostname.startsWith("sandbox."))) throw new Error("Invalid seller order");
  return { id, status, checkout_url, external_reference, total_amount, currency };
}

export function isMercadoPagoAccessToken(value: unknown): value is string {
  return typeof value === "string" && !!value && !/[\s\x00-\x1f\x7f-\x9f\u0100-\uffff]/.test(value);
}

export class MercadoPagoClient {
  readonly #accessToken: string;

  constructor(accessToken: string, private readonly send: typeof fetch = fetch) {
    if (!isMercadoPagoAccessToken(accessToken)) throw new MercadoPagoError("invalid_request");
    this.#accessToken = accessToken;
  }

  async createOrder(request: CreateOrderRequest, idempotencyKey: string, expectedSeller?: string): Promise<CreateOrderResponse> {
    const body = validateOrder(request, idempotencyKey);
    if (!expectedSeller && process.env.NODE_ENV === "development") {
      console.info("[checkout:mercadopago] POST /v1/orders body (redacted)", JSON.stringify({
        type: body.type,
        processing_mode: body.processing_mode,
        total_amount: body.total_amount,
        external_reference: "[redacted]",
        ...(body.payer ? { payer: { email: "[redacted]", ...(body.payer.address ? { address: "[redacted]" } : {}) } } : {}),
        config: body.config,
        items: body.items.map(({ quantity, unit_price }) => ({ title: "[redacted]", quantity, unit_price })),
      }));
    }
    let response: Response;
    try {
      response = await this.send(ordersEndpoint, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
        headers: {
          Authorization: `Bearer ${this.#accessToken}`, Accept: "application/json",
          "Content-Type": "application/json", "X-Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify(body),
      });
    } catch {
      throw new MercadoPagoError("unavailable");
    }
    if (!response.ok) {
      const providerCodes = !expectedSeller && response.status === 400 && process.env.NODE_ENV === "development"
        ? await readValidationCodes(response).catch(() => [])
        : undefined;
      throw new MercadoPagoError("http_error", response.status, providerCodes);
    }

    try {
      return readOrder(await response.json(), body, expectedSeller);
    } catch {
      throw new MercadoPagoError("invalid_response", response.status);
    }
  }

  async getOrder(id: string): Promise<unknown> {
    if (typeof id !== "string" || !/^[A-Za-z0-9]{1,128}$/.test(id)) throw new MercadoPagoError("invalid_request");
    let response: Response;
    try {
      response = await this.send(`${ordersEndpoint}/${id}`, {
        method: "GET", redirect: "error", signal: AbortSignal.timeout(8000),
        headers: { Authorization: `Bearer ${this.#accessToken}`, Accept: "application/json" },
      });
    } catch {
      throw new MercadoPagoError("unavailable");
    }
    if (!response.ok) {
      const hint = response.status === 429 ? response.headers.get("Retry-After") : null;
      const seconds = hint && /^\d{1,9}$/.test(hint) ? Math.min(Number(hint), 3600) : undefined;
      // Never parse a GET error body. Cancel it so the HTTP client can release resources.
      void response.body?.cancel().catch(() => {});
      throw new MercadoPagoError("http_error", response.status, undefined, seconds);
    }
    if (response.status !== 200) {
      void response.body?.cancel().catch(() => {});
      throw new MercadoPagoError("invalid_response", response.status);
    }
    try {
      return await response.json();
    } catch {
      throw new MercadoPagoError("invalid_response", response.status);
    }
  }
}
