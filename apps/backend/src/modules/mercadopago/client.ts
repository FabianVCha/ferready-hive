import { createHmac, timingSafeEqual } from "node:crypto";
import { CheckoutError, sandboxConfig, toMinor } from "../checkout-test/config";

export type Payment = {
  id: number | string;
  status: string;
  live_mode: boolean;
  collector_id: number | string;
  external_reference: string;
  currency_id: string;
  transaction_amount: number;
  date_last_updated?: string;
};
export type ExpectedPayment = { checkout_id: string; amount_minor: number; currency_code: string };

export class MercadoPagoClient {
  async request(path: string, body?: unknown): Promise<any> {
    const { token } = sandboxConfig();
    // No automatic retries: a timed-out preference POST may already exist remotely.
    const response = await fetch(`https://api.mercadopago.com${path}`, {
      method: body ? "POST" : "GET",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(10000),
      redirect: "error",
    });
    if (!response.ok) throw new CheckoutError("unavailable", 503, "Mercado Pago is unavailable.", true);
    return response.json();
  }

  async verifySeller() {
    const config = sandboxConfig();
    const seller = await this.request("/users/me");
    if (String(seller.id) !== config.seller || seller.site_id !== "MCO" ||
        !Array.isArray(seller.tags) || !seller.tags.includes("test_user")) {
      throw new CheckoutError("unavailable", 503, "A verified Colombian test seller is required.");
    }
    return config;
  }

  async createPreference(expected: ExpectedPayment) {
    const config = await this.verifySeller();
    const back = `${config.storefront}/checkout-test?checkout_id=${encodeURIComponent(expected.checkout_id)}`;
    const preference = await this.request("/checkout/preferences", {
      items: [{ id: expected.checkout_id, title: "Ferready sandbox checkout", quantity: 1,
        currency_id: "COP", unit_price: expected.amount_minor / 100 }],
      external_reference: expected.checkout_id,
      notification_url: config.notificationURL,
      back_urls: { success: back, pending: back, failure: back },
    });
    if (!preference.id) throw new CheckoutError("unavailable", 503, "Preference creation is unresolved.");
    // Current Preferences reference explicitly says not to use sandbox_init_point;
    // test users use init_point too. Seller identity and live_mode enforce isolation.
    return { id: String(preference.id), redirect_url: approvedRedirect(preference.init_point) };
  }

  async getPayment(id: string): Promise<Payment> {
    if (!/^\d+$/.test(id)) throw new CheckoutError("invalid", 400, "Invalid payment identifier.");
    await this.verifySeller();
    const payment = await this.request(`/v1/payments/${id}`);
    if (String(payment.id) !== id) throw new CheckoutError("invalid", 400, "Payment identity mismatch.");
    return payment;
  }

  verifyPayment(payment: Payment, expected: ExpectedPayment) {
    const { seller } = sandboxConfig();
    if (payment.live_mode !== false || String(payment.collector_id) !== seller ||
        payment.external_reference !== expected.checkout_id || payment.currency_id !== "COP" ||
        expected.currency_code !== "cop" || toMinor(payment.transaction_amount) !== expected.amount_minor) {
      throw new CheckoutError("invalid", 400, "Payment does not match the sandbox checkout.");
    }
    return payment;
  }
}

export function approvedRedirect(value: unknown): string {
  try {
    const url = new URL(String(value));
    if (url.protocol !== "https:" || url.username || url.password || url.port ||
        !((url.hostname === "www.mercadopago.com.co" && url.pathname.startsWith("/checkout/")) ||
          (url.hostname === "www.mercadopago.com" && url.pathname.startsWith("/mco/checkout/")))) throw new Error();
    return url.href;
  } catch { throw new CheckoutError("unavailable", 503, "Untrusted Mercado Pago redirect."); }
}

export function verifySignature(id: string, requestId: string, signature: string) {
  const { secret } = sandboxConfig();
  const entries = signature.split(",").map(part => part.trim().split("="));
  const ts = entries.filter(([key]) => key === "ts");
  const v1 = entries.filter(([key]) => key === "v1");
  if (!/^[a-zA-Z0-9]+$/.test(id) || !/^[\w-]{1,200}$/.test(requestId) ||
      ts.length !== 1 || v1.length !== 1 || !/^\d{10,13}$/.test(ts[0][1]) || !/^[a-f0-9]{64}$/i.test(v1[0][1])) {
    throw new CheckoutError("invalid_signature", 401, "Invalid notification signature.");
  }
  const manifest = `id:${id.toLowerCase()};request-id:${requestId};ts:${ts[0][1]};`;
  const expected = createHmac("sha256", secret).update(manifest).digest();
  if (!timingSafeEqual(expected, Buffer.from(v1[0][1], "hex"))) {
    throw new CheckoutError("invalid_signature", 401, "Invalid notification signature.");
  }
  // Replays remain safe across provider retry windows: every event re-fetches current
  // payment truth and completion is DB-serialized and native-idempotent.
}
