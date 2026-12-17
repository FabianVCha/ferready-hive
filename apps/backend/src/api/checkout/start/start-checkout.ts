import { createHash, randomUUID } from "node:crypto";
import type { MedusaContainer } from "@medusajs/framework/types";
import { BigNumber, ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils";
import { buildOrder, MercadoPagoClient, type OrderSnapshot } from "../../../lib/mercadopago/client";
import { SELECTION_CART_MODULE } from "../../../modules/selection-cart";
import type SelectionCartService from "../../../modules/selection-cart/service";
import { localCatalogContext } from "../../../scripts/ferready-first15-local-context";
import { HANDLES } from "../../../scripts/ferready-first15-plan";

type Config = { mode: "preview" } | { mode: "test"; accessToken: string };
type NativeLine = {
  id: string; product_id: string; variant_id: string; product_handle: string; product_title: string;
  quantity: number; unit_price: unknown; total: unknown;
};
type NativeCart = {
  id: string; currency_code: string; region_id: string; sales_channel_id: string; completed_at: string | null;
  metadata: Record<string, unknown> | null; items: NativeLine[];
  total: unknown; subtotal: unknown; tax_total: unknown; shipping_total: unknown;
};
type TestAttempt = { key: string; fingerprint: string; destination?: { id: string; url: string } };
type Snapshot = Omit<OrderSnapshot, "attemptId">;
const ATTEMPT = "ferready_checkout_test_attempt";
const PREVIEW_ACCESS_TOKEN = "ferready-preview-fake-token";

export function checkoutConfig(): Config | null {
  const mode = process.env.FERREADY_CHECKOUT_MODE;
  if (process.env.NODE_ENV !== "development" || process.env.FERREADY_LOCAL_COMMERCE !== "1" ||
      (mode !== "preview" && mode !== "test")) return null;
  try { localCatalogContext(); } catch { return null; }
  if (mode === "preview") return { mode };
  const accessToken = process.env.FERREADY_MERCADOPAGO_TEST_ACCESS_TOKEN;
  return accessToken && /^TEST-[A-Za-z0-9_-]+$/.test(accessToken) && !/\s/.test(accessToken)
    ? { mode, accessToken } : null;
}

export class CheckoutError extends Error {
  constructor(readonly status: 404 | 409) {
    super(status === 404 ? "Cart not found" : "Cart is not ready for checkout");
  }
}

function requireCart(value: unknown): asserts value {
  if (!value) throw new CheckoutError(409);
}

function cop(value: unknown): number {
  // Validate the exact decimal before converting; Medusa's numeric getter can round.
  const raw = value instanceof BigNumber ? value.raw?.value : value;
  const amount = typeof raw === "string" && raw === raw.trim() && /^\d+(?:\.0+)?$/.test(raw) ? Number(raw) : raw;
  requireCart(typeof amount === "number" && Number.isSafeInteger(amount) && amount >= 0);
  return amount;
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function isTestOrder(id: unknown): id is string {
  return typeof id === "string" && /^ORDTST[A-Z0-9]+$/.test(id) && !/\s/.test(id);
}

// A cached destination must still meet the client's redirect boundary.
function isStoredDestination(destination: TestAttempt["destination"]): destination is NonNullable<TestAttempt["destination"]> {
  if (!destination || !isTestOrder(destination.id) || typeof destination.url !== "string") return false;
  const url = URL.parse(destination.url);
  return !!url && url.protocol === "https:" && /^(www|sandbox)\.mercadopago\.com(?:\.co)?$/.test(url.hostname) &&
    !url.username && !url.password && !url.port;
}

async function testCheckout(scope: MedusaContainer, cart: NativeCart, config: Extract<Config, { mode: "test" }>,
  snapshot: Snapshot, fingerprint: string) {
  const stored = cart.metadata?.[ATTEMPT] as TestAttempt | undefined;
  if (stored !== undefined) {
    requireCart(stored && stored.fingerprint === fingerprint && typeof stored.key === "string" &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(stored.key) && stored.key.length === 36);
    if (stored.destination !== undefined) {
      requireCart(isStoredDestination(stored.destination));
      return stored.destination.url;
    }
  }
  const attempt = stored ?? { key: randomUUID(), fingerprint };
  const order = buildOrder({ ...snapshot, attemptId: attempt.key });
  const cartService = scope.resolve(Modules.CART);
  const persist = (value: TestAttempt) => cartService.updateCarts(cart.id, { metadata: { ...cart.metadata, [ATTEMPT]: value } });
  // A lost response must retry the same order, not create a second open order.
  if (!stored) await persist(attempt);
  const response = await new MercadoPagoClient(config.accessToken).createOrder(order, attempt.key);
  if (!isTestOrder(response.id)) throw new Error("Unexpected checkout environment");
  await persist({ ...attempt, destination: { id: response.id, url: response.checkout_url } });
  return response.checkout_url;
}

async function previewCheckout(snapshot: Snapshot) {
  const key = randomUUID();
  const order = buildOrder({ ...snapshot, attemptId: key });
  const client = new MercadoPagoClient(PREVIEW_ACCESS_TOKEN, async () => Response.json({
    id: "ORDTSTPREVIEW", status: "created", checkout_url: "https://sandbox.mercadopago.com.co/preview",
    external_reference: order.external_reference, total_amount: order.total_amount, currency: "COP",
  }));
  await client.createOrder(order, key);
  return "/checkout/prueba";
}

export async function startCheckout(scope: MedusaContainer, hash: string, config: Config) {
  return scope.resolve(Modules.LOCKING).execute(`ferready-cart-session:${hash}`, async () => {
    const sessions: SelectionCartService = scope.resolve(SELECTION_CART_MODULE);
    const id = `cbs_${hash}`;
    const [binding, duplicate] = await sessions.listCartSessions({ id, session_hash: hash });
    if (!binding || duplicate || binding.id !== id || binding.session_hash !== hash || !binding.cart_id) {
      throw new CheckoutError(404);
    }
    const pending = binding.pending_items?.items;
    requireCart(binding.pending_items == null || (Array.isArray(pending) && pending.length === 0));

    const query = scope.resolve(ContainerRegistrationKeys.QUERY);
    const [stores, regions, { data }] = await Promise.all([
      scope.resolve(Modules.STORE).listStores({}, { take: 2 }),
      scope.resolve(Modules.REGION).listRegions({ currency_code: "cop" }, { take: 2 }),
      query.graph({ entity: "cart", filters: { id: binding.cart_id }, fields: [
        "id", "currency_code", "region_id", "sales_channel_id", "completed_at", "metadata",
        "total", "subtotal", "tax_total", "shipping_total", "items.*",
      ] }),
    ]);
    const cart = data[0] as unknown as NativeCart | undefined;
    const channel = stores[0]?.default_sales_channel_id;
    requireCart(stores.length === 1 && channel && regions.length === 1 && regions[0].currency_code === "cop" &&
      data.length === 1 && cart && cart.id === binding.cart_id && cart.completed_at === null &&
      cart.currency_code === "cop" && cart.region_id === regions[0].id && cart.sales_channel_id === channel &&
      cop(cart.tax_total) === 0 && cop(cart.shipping_total) === 0 && Array.isArray(cart.items) && cart.items.length);

    const handles = [...new Set(cart.items.map(item => item.product_handle))];
    requireCart(handles.every(handle => HANDLES.includes(handle)));
    const { data: products } = await query.graph({ entity: "product", filters: { handle: handles }, fields: [
      "id", "handle", "status", "metadata", "variants.id", "variants.sku", "sales_channels.id",
    ] });
    const approved = new Map(products.map(product => [product.handle, product]));
    requireCart(products.length === handles.length && approved.size === handles.length);
    const lines = cart.items.map(item => {
      const product = approved.get(item.product_handle);
      const reference = item.product_handle.split("-")[0];
      const channels = product?.sales_channels as unknown as { id: string }[] | undefined;
      requireCart(product && product.id === item.product_id && product.status === "published" &&
        product.metadata?.reference === reference && typeof product.metadata.approved_by === "string" && product.metadata.approved_by.trim() &&
        product.variants?.length === 1 && product.variants[0].id === item.variant_id &&
        product.variants[0].sku === reference && channels?.some(({ id }) => id === channel));
      const unitPrice = cop(item.unit_price);
      requireCart(item.id && typeof item.product_title === "string" && item.product_title.trim() &&
        Number.isSafeInteger(item.quantity) && item.quantity > 0 && unitPrice > 0 && cop(item.total) === item.quantity * unitPrice);
      return { id: item.id, handle: item.product_handle, variant: item.variant_id, title: item.product_title,
        quantity: item.quantity, unitPrice };
    }).sort((a, b) => a.id.localeCompare(b.id));
    const total = cop(cart.total);
    requireCart(total > 0 && total === cop(cart.subtotal) && total === lines.reduce((sum, line) => sum + line.quantity * line.unitPrice, 0));
    const snapshot = { total, lines };
    // Rotating the credential can change the account's idempotency namespace.
    const checkout_url = config.mode === "preview" ? await previewCheckout(snapshot) : await testCheckout(scope, cart, config,
      snapshot, digest(JSON.stringify(["v1", cart.id, cart.region_id, channel, digest(config.accessToken), snapshot])));
    return { mode: config.mode, checkout_url, total, currency: "COP" as const };
  }, { timeout: 10 });
}
