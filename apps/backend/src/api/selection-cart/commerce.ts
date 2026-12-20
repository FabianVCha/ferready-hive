import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { ContainerRegistrationKeys, Modules, QueryContext } from "@medusajs/framework/utils";
import { createCartWorkflow, addToCartWorkflow, updateLineItemInCartWorkflow } from "@medusajs/medusa/core-flows";
import SelectionCartService from "../../modules/selection-cart/service";
import { SELECTION_CART_MODULE } from "../../modules/selection-cart";
import { HANDLES } from "../../scripts/ferready-first15-plan";
import { localCatalogContext } from "../../scripts/ferready-first15-local-context";
import { useNativeSelectionCart } from "../checkout/start/start-checkout";

type PendingItem = { slug: string; quantity: number };
type PricedProduct = {
  id: string; handle: string; status: string; metadata?: { reference?: string; approved_by?: string };
  sales_channels?: { id: string }[];
  variants?: { id: string; sku: string; calculated_price?: { calculated_amount?: number } }[];
};
type NativeItem = { id: string; variant_id: string; product_handle: string; quantity: number; unit_price: number; total: number };
type NativeCart = {
  id: string; currency_code: string; region_id: string; sales_channel_id: string;
  completed_at?: string; items: NativeItem[]; subtotal: number; total: number; tax_total: number; shipping_total: number;
};
const money = (value: unknown) => {
  const amount = Number(value);
  if (value == null || !Number.isFinite(amount) || amount < 0) throw new Error("Invalid Medusa amount");
  return amount;
};

export async function commerceCart(req: MedusaRequest, res: MedusaResponse, hash: string, change?: PendingItem) {
  try {
    const live = process.env.NODE_ENV === "production";
    if (live) {
      if (!useNativeSelectionCart()) throw new Error("Production checkout is not configured");
    } else localCatalogContext();
    const scope = req.scope;
    const service: SelectionCartService = scope.resolve(SELECTION_CART_MODULE);
    const query = scope.resolve(ContainerRegistrationKeys.QUERY);
    const stores = await scope.resolve(Modules.STORE).listStores({}, { take: 2 });
    const regions = await scope.resolve(Modules.REGION).listRegions({ currency_code: "cop" }, { take: 2 });
    const channelId = stores[0]?.default_sales_channel_id;
    if (stores.length !== 1 || !channelId || regions.length !== 1) throw new Error("Commerce is not prepared");
    const regionId = regions[0].id;
    const { data: products } = await query.graph({
      entity: "product", filters: { handle: HANDLES },
      fields: ["id", "handle", "status", "metadata", "sales_channels.id", "variants.id", "variants.sku", "variants.calculated_price.*"],
      context: { variants: { calculated_price: QueryContext({ region_id: regionId, currency_code: "cop" }) } },
    });
    const catalog = new Map<string, { variant: string; price: number }>();
    for (const product of products as unknown as PricedProduct[]) {
      const [variant] = product.variants ?? [];
      const amount = variant?.calculated_price?.calculated_amount;
      if (HANDLES.includes(product.handle) && product.status === "published" &&
          product.metadata?.reference === product.handle.split("-")[0] &&
          product.variants?.length === 1 && variant.sku === product.metadata.reference &&
        product.sales_channels?.some(({ id }) => id === channelId) && amount != null &&
        (!live || (typeof product.metadata.approved_by === "string" && product.metadata.approved_by.trim() &&
          Number.isSafeInteger(Number(amount)) && Number(amount) > 0))) {
        catalog.set(product.handle, { variant: variant.id, price: money(amount) });
      }
    }
    await scope.resolve(Modules.LOCKING).execute(`ferready-cart-session:${hash}`, async () => {
      const id = `cbs_${hash}`;
      let [binding] = await service.listCartSessions({ id });
      const legacy = !binding ? (await service.listSelectionLines({ session_hash: hash }, { take: 100 })).filter((item) => item.quantity > 0) : [];
      const pendingBefore = binding ? (binding.pending_items?.items ?? []) as PendingItem[] : legacy;
      const unavailable = change && pendingBefore.find(({ slug }) => slug === change.slug);
      if (change?.quantity && !catalog.has(change.slug) && (!unavailable || change.quantity > unavailable.quantity)) {
        res.status(404).json({ message: "Product is not available for this cart" }); return;
      }
      let cart: NativeCart | undefined;
      const retrieve = async (cartId: string) => {
        const { data } = await query.graph({ entity: "cart", filters: { id: cartId }, fields: [
          "id", "currency_code", "region_id", "sales_channel_id", "completed_at", "total", "subtotal", "tax_total", "shipping_total",
          "items.id", "items.variant_id", "items.product_handle", "items.quantity", "items.unit_price", "items.total",
        ] });
        const current = data[0] as unknown as NativeCart | undefined;
        if (!current || current.completed_at || current.currency_code !== "cop" ||
            current.region_id !== regionId || current.sales_channel_id !== channelId) throw new Error("Cart context is no longer valid");
        return current;
      };
      if (!binding) {
        const desired = new Map(legacy.map(({ slug, quantity }) => [slug, quantity]));
        if (change) change.quantity ? desired.set(change.slug, change.quantity) : desired.delete(change.slug);
        if (desired.size) {
          const pending = [...desired].filter(([slug]) => !catalog.has(slug)).map(([slug, quantity]) => ({ slug, quantity }));
          const { result } = await createCartWorkflow(scope).run({ input: {
            region_id: regionId, sales_channel_id: channelId, currency_code: "cop",
            items: [...desired].filter(([slug]) => catalog.has(slug)).map(([slug, quantity]) => ({ variant_id: catalog.get(slug)!.variant, quantity })),
          } });
          // This durable binding marks migration complete. Never replay legacy rows after it exists.
          binding = await service.createCartSessions({ id, session_hash: hash, cart_id: result.id, pending_items: { items: pending } });
          cart = await retrieve(binding.cart_id);
        }
      } else {
        cart = await retrieve(binding.cart_id);
        if (change) {
          const pending = (binding.pending_items?.items ?? []) as PendingItem[];
          const previous = pending.find(({ slug }) => slug === change.slug);
          if (previous && !catalog.has(change.slug)) {
            if (change.quantity > previous.quantity) { res.status(409).json({ message: "Unavailable products can only be reduced or removed" }); return; }
            const remaining = pending.flatMap((item) => item.slug !== change.slug ? [item] : change.quantity ? [change] : []);
            await service.updateCartSessions({ id, pending_items: { items: remaining } });
            binding.pending_items = { items: remaining };
          } else {
            const variant = catalog.get(change.slug)?.variant;
            const line = cart.items.find((item) => item.variant_id === variant || item.product_handle === change.slug);
            if (line) await updateLineItemInCartWorkflow(scope).run({ input: { cart_id: cart.id, item_id: line.id, update: { quantity: change.quantity } } });
            else if (change.quantity && variant) await addToCartWorkflow(scope).run({ input: { cart_id: cart.id, items: [{ variant_id: variant, quantity: change.quantity }] } });
            if (previous) {
              const remaining = pending.filter((item) => item.slug !== change.slug);
              await service.updateCartSessions({ id, pending_items: { items: remaining } });
              binding.pending_items = { items: remaining };
            }
            cart = await retrieve(cart.id);
          }
        }
      }
      res.setHeader("Cache-Control", "no-store");
      res.json({
        mode: "commerce", pricing_status: "medusa", checkout_allowed: false,
        prices: Object.fromEntries([...catalog].map(([slug, { price }]) => [slug, price])),
        eligible_slugs: [...catalog.keys()].sort(),
        items: [
          ...(cart?.items ?? []).map((item) => ({ slug: item.product_handle, quantity: item.quantity, unit_price: money(item.unit_price), total: money(item.total) })),
          ...((binding?.pending_items?.items ?? []) as PendingItem[]).map((item) => ({ ...item, unit_price: null, total: null })),
        ],
        totals: { currency_code: "cop", subtotal: cart ? money(cart.subtotal) : 0, total: cart ? money(cart.total) : 0,
          tax_total: cart ? money(cart.tax_total) : 0, shipping_total: cart ? money(cart.shipping_total) : 0 },
      });
    }, { timeout: 10 });
  } catch {
    res.status(503).json({ message: "No pudimos actualizar el carrito. Intenta de nuevo." });
  }
}
