export class CheckoutError extends Error {
  constructor(public code: string, public status: number, message: string, public retryable = false) {
    super(message);
  }
}

export function assertSandboxDatabase(env: NodeJS.ProcessEnv = process.env) {
  let db: URL;
  try { db = new URL(env.DATABASE_URL || ""); } catch {
    throw new CheckoutError("unavailable", 503, "An isolated sandbox database is required.");
  }
  const local = ['localhost', '127.0.0.1', '[::1]', 'checkout-test-db'].includes(db.hostname) &&
    db.pathname === '/ferready_checkout_test';
  // Explicitly acknowledged test VPS only; this is not a generic guard bypass.
  const testVps = env.CHECKOUT_TEST_RUNTIME === 'vps-test' && db.hostname === 'db' &&
    db.pathname === '/ferready' && (!db.port || db.port === '5432');
  if (!['postgres:', 'postgresql:'].includes(db.protocol) || !(local || testVps) || db.search || db.hash) {
    throw new CheckoutError("unavailable", 503, "An isolated sandbox database is required.");
  }
}

export function sandboxConfig() {
  if (process.env.CHECKOUT_TEST_ENABLED !== "1") {
    throw new CheckoutError("not_found", 404, "Checkout test is disabled.");
  }
  assertSandboxDatabase();
  const token = process.env.MERCADOPAGO_ACCESS_TOKEN;
  const secret = process.env.MERCADOPAGO_WEBHOOK_SECRET;
  const seller = process.env.MERCADOPAGO_TEST_SELLER_ID;
  const backend = safeBase(process.env.CHECKOUT_TEST_BACKEND_PUBLIC_URL, false);
  const storefront = safeBase(process.env.CHECKOUT_TEST_STOREFRONT_URL, true);
  if (!token || !secret || !seller || !/^\d+$/.test(seller)) {
    throw new CheckoutError("unavailable", 503, "Sandbox payment configuration is incomplete.");
  }
  const notificationURL = `${backend}${process.env.CHECKOUT_TEST_RUNTIME === 'vps-test'
    ? '/api/checkout-test/notifications' : '/checkout-test/notifications'}`;
  return { token, secret, seller, backend, storefront, notificationURL };
}

function safeBase(value: string | undefined, local: boolean) {
  try {
    const url = new URL(value || "");
    if (url.username || url.password || url.search || url.hash || url.pathname !== "/" ||
        !(url.protocol === "https:" || (local && url.protocol === "http:" &&
          ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) throw new Error();
    return url.origin;
  } catch { throw new CheckoutError("unavailable", 503, "Sandbox public URLs are invalid."); }
}

// Medusa uses major currency units; the HTTP seam always uses hundredths of COP.
export function toMinor(value: unknown): number {
  const text = String(value);
  if (!/^\d+(\.\d{1,2})?$/.test(text)) throw new CheckoutError("unavailable", 503, "Invalid native monetary amount.");
  const [whole, fraction = ""] = text.split(".");
  const minor = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  if (minor > BigInt(Number.MAX_SAFE_INTEGER)) throw new CheckoutError("unavailable", 503, "Monetary amount is too large.");
  return Number(minor);
}
