const ordersEndpoint = "https://api.mercadopago.com/v1/orders";
const checkoutHosts = new Set(["www.mercadopago.com.co", "www.mercadopago.com", "sandbox.mercadopago.com.co", "sandbox.mercadopago.com"]);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface OrderItem {
  title: string;
  quantity: number;
  unit_price: string;
}

export interface CreateOrderRequest {
  type: "online";
  processing_mode: "manual";
  total_amount: string;
  external_reference: string;
  payer?: { email: string };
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

export function buildOrder(snapshot: OrderSnapshot): CreateOrderRequest {
  if (typeof snapshot.attemptId !== "string" || !/^[A-Za-z0-9_-]+$/.test(snapshot.attemptId) || !isPositiveInteger(snapshot.total) || !snapshot.lines.length) {
    throw new Error("Invalid checkout snapshot");
  }
  if (snapshot.payerEmail !== undefined && (typeof snapshot.payerEmail !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(snapshot.payerEmail))) {
    throw new Error("Invalid checkout payer email");
  }

  let subtotal = 0;
  const items = snapshot.lines.map(({ title, quantity, unitPrice }): OrderItem => {
    if (!isText(title) || !isPositiveInteger(quantity) || !isPositiveInteger(unitPrice)) throw new Error("Invalid checkout line");
    subtotal += quantity * unitPrice;
    return { title, quantity, unit_price: `${unitPrice}.00` };
  });
  if (subtotal !== snapshot.total) throw new Error("Checkout line amounts do not match the total");

  return {
    type: "online", processing_mode: "manual", total_amount: `${snapshot.total}.00`,
    external_reference: snapshot.attemptId,
    ...(snapshot.payerEmail ? { payer: { email: snapshot.payerEmail } } : {}),
    items,
  };
}

export class MercadoPagoError extends Error {
  constructor(readonly code: "invalid_request" | "invalid_response" | "unavailable" | "http_error", readonly status?: number) {
    super("Mercado Pago request failed");
  }
}

function validateOrder(input: CreateOrderRequest, idempotencyKey: string): CreateOrderRequest {
  try {
    if (input.type !== "online" || input.processing_mode !== "manual" || typeof idempotencyKey !== "string" || !uuid.test(idempotencyKey)) {
      throw new Error("Invalid order parameters");
    }
    if (input.payer !== undefined && !isText(input.payer?.email)) throw new Error("Invalid checkout payer email");
    return buildOrder({
      attemptId: input.external_reference,
      total: readCop(input.total_amount),
      payerEmail: input.payer?.email,
      lines: input.items.map(item => ({ title: item.title, quantity: item.quantity, unitPrice: readCop(item.unit_price) })),
    });
  } catch {
    throw new MercadoPagoError("invalid_request");
  }
}

function isCheckoutUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const url = URL.parse(value);
  return !!url && url.protocol === "https:" && checkoutHosts.has(url.hostname) && !url.username && !url.password && !url.port;
}

function readOrder(input: unknown, sent: CreateOrderRequest): CreateOrderResponse {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid order response");
  const { id, status, checkout_url, external_reference, total_amount, currency } = input as Record<string, unknown>;
  if (typeof id !== "string" || !/^ORD[A-Z0-9]+$/.test(id) || !isText(status) || !isCheckoutUrl(checkout_url) ||
      external_reference !== sent.external_reference || currency !== "COP" || typeof total_amount !== "string" ||
      readCop(total_amount) !== readCop(sent.total_amount)) {
    throw new Error("Invalid order response");
  }
  return { id, status, checkout_url, external_reference, total_amount, currency };
}

export class MercadoPagoClient {
  readonly #accessToken: string;

  constructor(accessToken: string, private readonly send: typeof fetch = fetch) {
    if (!accessToken || /\s/.test(accessToken)) throw new MercadoPagoError("invalid_request");
    this.#accessToken = accessToken;
  }

  async createOrder(request: CreateOrderRequest, idempotencyKey: string): Promise<CreateOrderResponse> {
    const body = validateOrder(request, idempotencyKey);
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
    if (!response.ok) throw new MercadoPagoError("http_error", response.status);

    try {
      return readOrder(await response.json(), body);
    } catch {
      throw new MercadoPagoError("invalid_response");
    }
  }
}
