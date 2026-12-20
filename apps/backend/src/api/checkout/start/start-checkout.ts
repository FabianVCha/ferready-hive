import { createHash, randomUUID } from "node:crypto";
import type { MedusaContainer } from "@medusajs/framework/types";
import { BigNumber, ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils";
import { buildOrder, isCheckoutUrl, isMercadoPagoAccessToken, MercadoPagoClient, parseCheckoutReturnOrigin, type OrderSnapshot } from "../../../lib/mercadopago/client";
import { isReconcilableOrderId, isSellerId } from "../../../lib/mercadopago/order-status";
import { bindCreatedOrder, reserveAttempt, type PaidCartSnapshot } from "../../../modules/mercadopago-webhook/attempts";
import { SELECTION_CART_MODULE } from "../../../modules/selection-cart";
import type SelectionCartService from "../../../modules/selection-cart/service";
import { localCatalogContext } from "../../../scripts/ferready-first15-local-context";
import { HANDLES } from "../../../scripts/ferready-first15-plan";
import { cartContact, type CheckoutContact } from "./contact";

type Config = { accessToken: string; returnOrigin: string; sellerId?: string; live: boolean };
type NativeLine = {
  id: string; product_id: string; variant_id: string; product_handle: string; product_title: string;
  quantity: number; unit_price: unknown; total: unknown;
};
type NativeCart = {
  id: string; currency_code: string; region_id: string; sales_channel_id: string; completed_at: string | null;
  metadata: Record<string, unknown> | null; items: NativeLine[];
  total: unknown; subtotal: unknown; tax_total: unknown; shipping_total: unknown;
};
type CheckoutAttempt = { key: string; fingerprint: string; destination?: { id: string; url: string } };
type Snapshot = Omit<OrderSnapshot, "attemptId">;
const CHECKOUT_MODE = "mercadopago";
// Keep the historical key so an incompatible attempt cannot silently start a second order.
const ATTEMPT = "ferready_checkout_test_attempt";

export function checkoutConfig(): Config | null {
  if (process.env.FERREADY_CHECKOUT_MODE !== CHECKOUT_MODE) return null;
  const live = process.env.NODE_ENV === "production";
  if (!live) {
    if (process.env.NODE_ENV !== "development" || process.env.FERREADY_LOCAL_COMMERCE !== "1") return null;
    try { localCatalogContext(); } catch { return null; }
  }
  // Keep the browser on the storefront that owns the cart. Never derive this from request headers.
  const returnOrigin = parseCheckoutReturnOrigin(process.env.STOREFRONT_ORIGIN);
  if (!returnOrigin || (live && !returnOrigin.startsWith("https://"))) return null;
  const sellerId = process.env.MERCADOPAGO_RECONCILIATION_SELLER_ID || undefined;
  if ((sellerId !== undefined && !isSellerId(sellerId)) || (live &&
      (!sellerId || !process.env.MERCADOPAGO_WEBHOOK_SECRET?.trim()))) return null;
  const accessToken = process.env.MERCADOPAGO_ACCESS_TOKEN;
  // Treat credentials as opaque except for the known test-token prefix in production.
  if (!isMercadoPagoAccessToken(accessToken) || (live && /^TEST-/i.test(accessToken))) return null;
  return { accessToken, returnOrigin, sellerId, live };
}

export function useNativeSelectionCart(): boolean {
  return process.env.NODE_ENV === "production" ? checkoutConfig()?.live === true : process.env.FERREADY_LOCAL_COMMERCE === "1";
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

// A cached destination must still meet the client's redirect boundary.
function isStoredDestination(destination: CheckoutAttempt["destination"]): destination is NonNullable<CheckoutAttempt["destination"]> {
  return !!destination && typeof destination.id === "string" && /^ORD[A-Z0-9]+$/.test(destination.id) && isCheckoutUrl(destination.url);
}

async function createOrReuseCheckout(scope: MedusaContainer, cart: NativeCart, config: Config,
  snapshot: Snapshot, paidCart: PaidCartSnapshot, fingerprint: string) {
  const stored = cart.metadata?.[ATTEMPT] as CheckoutAttempt | undefined;
  if (stored !== undefined) {
    requireCart(stored && stored.fingerprint === fingerprint && typeof stored.key === "string" &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(stored.key) && stored.key.length === 36);
    if (stored.destination !== undefined) {
      requireCart(isStoredDestination(stored.destination));
      if (config.live) requireCart(isReconcilableOrderId(stored.destination.id) &&
        !new URL(stored.destination.url).hostname.startsWith("sandbox."));
      if (!config.sellerId) return stored.destination.url;
    }
  }
  const attempt = stored ?? { key: randomUUID(), fingerprint };
  const cartService = scope.resolve(Modules.CART);
  const metadataFor = (value: CheckoutAttempt) => ({ ...cart.metadata, [ATTEMPT]: value });
  // Reserve the UUID and save its buyer details in one native cart update before transport.
  if (!stored) await cartService.updateCarts(cart.id, { ...cartContact(paidCart.contact), metadata: metadataFor(attempt) });
  const db = config.sellerId ? scope.resolve(ContainerRegistrationKeys.PG_CONNECTION) : undefined;
  if (config.sellerId) {
    if (!db) throw new Error("Attempt repository unavailable");
    requireCart(await reserveAttempt(db, {
      external_reference: attempt.key, cart_id: cart.id, fingerprint, expected_seller: config.sellerId,
      expected_amount: String(snapshot.total), currency: "COP", cart_snapshot: paidCart,
    }, attempt.destination?.id));
  }
  if (attempt.destination) return attempt.destination.url;
  const order = buildOrder({ ...snapshot, attemptId: attempt.key });
  const response = await new MercadoPagoClient(config.accessToken).createOrder(order, attempt.key, config.sellerId);
  if (db) requireCart(await bindCreatedOrder(db, attempt.key, response.id));
  await cartService.updateCarts(cart.id, { metadata: metadataFor({ ...attempt, destination: { id: response.id, url: response.checkout_url } }) });
  return response.checkout_url;
}

export async function startCheckout(scope: MedusaContainer, hash: string, config: Config, contact: CheckoutContact) {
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
      return { id: item.id, product_id: item.product_id, handle: item.product_handle, variant: item.variant_id, title: item.product_title,
        quantity: item.quantity, unitPrice };
    }).sort((a, b) => a.id.localeCompare(b.id));
    const total = cop(cart.total);
    requireCart(total > 0 && total === cop(cart.subtotal) && total === lines.reduce((sum, line) => sum + line.quantity * line.unitPrice, 0));
    const snapshot = { total, lines: lines.map(({ product_id: _productId, ...line }) => line),
      payerEmail: contact.email, payerAddress: contact.address, returnOrigin: config.returnOrigin };
    const paidCart = { region_id: cart.region_id, sales_channel_id: channel, lines, contact };
    // Keep local v4 unchanged. Do not upgrade an unverified local order or move attempts between seller accounts.
    const fingerprint = digest(JSON.stringify(config.sellerId
      ? ["v5", cart.id, config.sellerId, digest(config.accessToken), config.returnOrigin, total, paidCart]
      : ["v4", cart.id, cart.region_id, channel, digest(config.accessToken), snapshot]));
    const checkout_url = await createOrReuseCheckout(scope, cart, config, snapshot, paidCart, fingerprint);
    return { mode: CHECKOUT_MODE, checkout_url, total, currency: "COP" as const };
  }, { timeout: 10 });
}
