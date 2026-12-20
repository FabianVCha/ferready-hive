import type { ConfirmVariantInventoryWorkflowInputDTO, CreateOrderDTO, MedusaContainer } from "@medusajs/framework/types";
import { BigNumber, ContainerRegistrationKeys } from "@medusajs/framework/utils";
import { cartContact, parseCheckoutContact } from "../../api/checkout/start/contact";
import { ATTEMPTS, type PaymentAttempt } from "./attempts";
import { isApprovedAttempt, type PreflightFailure } from "./order-completion";

export const MANUAL_PROVIDER = "pp_system_default";
const CONTACT_FIELDS = ["country_code", "province", "city", "address_1", "address_2", "postal_code"] as const;
type InventoryVariant = NonNullable<ConfirmVariantInventoryWorkflowInputDTO["variants"]>[number];

type NativeCart = {
  id: string; currency_code: string; region_id: string; sales_channel_id: string; completed_at: unknown;
  email: string; shipping_address?: Record<string, unknown>;
  total: unknown; subtotal: unknown; tax_total: unknown; shipping_total: unknown;
  payment_collection?: { id: string } | null;
  shipping_methods?: { shipping_option_id: string; amount: unknown; name: string; data?: Record<string, unknown> }[];
  items: {
    id: string; product_id: string; product_handle: string; product_title: string; variant_id: string;
    quantity: number; unit_price: unknown; total: unknown; requires_shipping: boolean;
    variant?: InventoryVariant & { product?: { id?: string; shipping_profile?: { id: string } } };
  }[];
};

type PreflightCode = PreflightFailure | "preflight_checks_passed";
type Prepared = { code: "preflight_checks_passed"; order: CreateOrderDTO; variants: InventoryVariant[] };
const inventoryFields = ["id", "manage_inventory", "allow_backorder", "inventory_items.variant_id",
  "inventory_items.inventory_item_id", "inventory_items.required_quantity",
  ...["location_id", "stocked_quantity", "raw_stocked_quantity", "reserved_quantity", "raw_reserved_quantity",
    "stock_locations.id", "stock_locations.sales_channels.id"].map(field => `inventory_items.inventory.location_levels.${field}`),
];

export function wholeCop(value: unknown): number | undefined {
  const raw = value instanceof BigNumber ? value.raw?.value : value;
  const amount = typeof raw === "string" && raw === raw.trim() && /^\d+(?:\.0+)?$/.test(raw) ? Number(raw) : raw;
  return typeof amount === "number" && Number.isSafeInteger(amount) && amount >= 0 ? amount : undefined;
}

function matchesSnapshot(cart: NativeCart | undefined, attempt: PaymentAttempt): cart is NativeCart {
  const paid = attempt.cart_snapshot;
  const total = wholeCop(attempt.expected_amount);
  const contact = parseCheckoutContact(paid?.contact);
  if (!paid || !contact || !cart || !total || cart.id !== attempt.cart_id || cart.completed_at !== null ||
      attempt.currency !== "COP" || cart.currency_code !== "cop" || cart.region_id !== paid.region_id ||
      cart.sales_channel_id !== paid.sales_channel_id || wholeCop(cart.total) !== total || wholeCop(cart.subtotal) !== total ||
      wholeCop(cart.tax_total) !== 0 || wholeCop(cart.shipping_total) !== 0) return false;

  const expected = cartContact(contact);
  if (cart.email !== expected.email || !cart.shipping_address || CONTACT_FIELDS.some(field =>
    (cart.shipping_address?.[field] ?? undefined) !== expected.shipping_address?.[field])) return false;

  if (!Array.isArray(paid.lines) || !paid.lines.length || !Array.isArray(cart.items) || cart.items.length !== paid.lines.length) return false;
  const lines = new Map(paid.lines.map(line => [line.id, line]));
  let sum = 0;
  for (const item of cart.items) {
    const line = lines.get(item.id);
    if (!line || item.variant_id !== line.variant || item.product_id !== line.product_id || item.product_handle !== line.handle ||
        item.product_title !== line.title || item.quantity !== line.quantity || !Number.isSafeInteger(line.quantity) ||
        line.quantity <= 0 || wholeCop(line.unitPrice) !== line.unitPrice || line.unitPrice <= 0 ||
        wholeCop(item.unit_price) !== line.unitPrice || wholeCop(item.total) !== line.quantity * line.unitPrice) return false;
    lines.delete(item.id);
    sum += line.quantity * line.unitPrice;
  }
  return sum === total;
}

export async function prepareApprovedOrder(scope: MedusaContainer, attempt: PaymentAttempt, inventory = false):
  Promise<Prepared | { code: PreflightFailure }> {
    if (!isApprovedAttempt(attempt)) return { code: "attempt_not_approved" };
    const query = scope.resolve(ContainerRegistrationKeys.QUERY);
    const { data: links } = await query.graph({ entity: "order_cart", fields: ["cart_id", "order_id"],
      filters: { cart_id: attempt.cart_id } });
    if (links.length) return { code: "native_order_exists" };

    const { data } = await query.graph({ entity: "cart", filters: { id: attempt.cart_id }, fields: [
      "id", "currency_code", "region_id", "sales_channel_id", "completed_at", "email", "shipping_address.*",
      "total", "subtotal", "tax_total", "shipping_total", "items.*", "items.variant.product.shipping_profile.id",
      "shipping_methods.shipping_option_id", "shipping_methods.amount", "shipping_methods.name", "shipping_methods.data",
      "payment_collection.id", ...(inventory ? inventoryFields.map(field => `items.variant.${field}`).concat("items.variant.product.id") : []),
    ] });
    const cart = data[0] as unknown as NativeCart | undefined;
    if (data.length !== 1 || !matchesSnapshot(cart, attempt)) return { code: "cart_snapshot_mismatch" };
    if (cart.payment_collection?.id) return { code: "native_payment_collection_exists" };

    const required = cart.items.filter(item => item.requires_shipping);
    const methods = cart.shipping_methods ?? [];
    if (required.length && !methods.length) return { code: "shipping_method_missing" };
    if (methods.length) {
      if (methods.some(method => !method.shipping_option_id || !method.name || wholeCop(method.amount) !== 0)) {
        return { code: "shipping_profile_mismatch" };
      }
      const { data: options } = await query.graph({ entity: "shipping_option", fields: ["id", "shipping_profile_id"],
        filters: { id: methods.map(method => method.shipping_option_id) } });
      const profiles = new Map(options.map(option => [option.id, option.shipping_profile_id]));
      if (methods.some(method => !profiles.get(method.shipping_option_id)) || required.some(item => {
        const profile = item.variant?.product?.shipping_profile?.id;
        return !profile || !methods.some(method => profiles.get(method.shipping_option_id) === profile);
      })) return { code: "shipping_profile_mismatch" };
    }

    const { data: regions } = await query.graph({ entity: "region", filters: { id: cart.region_id }, fields: ["id", "payment_providers.id"] });
    const [region] = regions as unknown as { id: string; payment_providers?: { id: string }[] }[];
    if (regions.length !== 1 || region.id !== cart.region_id) {
      return { code: "preflight_unavailable" };
    }
    if (region.payment_providers?.some(provider => provider.id === MANUAL_PROVIDER)) return { code: "manual_provider_enabled" };

    const paid = attempt.cart_snapshot;
    const contact = cartContact(paid.contact);
    const items = new Map(cart.items.map(item => [item.id, item]));
    const variants = new Map<string, InventoryVariant>();
    if (inventory) for (const item of cart.items) {
      const variant = item.variant;
      if (!variant || variant.id !== item.variant_id || variant.product?.id !== item.product_id ||
          typeof variant.manage_inventory !== "boolean" || typeof item.requires_shipping !== "boolean") {
        return { code: "cart_snapshot_mismatch" };
      }
      variants.set(variant.id, variant);
    }
    return { code: "preflight_checks_passed", variants: [...variants.values()], order: {
      region_id: paid.region_id, sales_channel_id: paid.sales_channel_id, currency_code: "cop", status: "pending",
      email: contact.email ?? undefined, shipping_address: contact.shipping_address ?? undefined,
      items: paid.lines.map(line => ({ title: line.title, product_title: line.title, product_handle: line.handle,
        product_id: line.product_id, variant_id: line.variant, quantity: line.quantity, unit_price: line.unitPrice,
        requires_shipping: items.get(line.id)!.requires_shipping,
      })),
      shipping_methods: methods.map(method => ({ name: method.name, amount: 0, shipping_option_id: method.shipping_option_id,
        data: method.data,
      })),
    } };
}

// Read-only T4 seam; production must select genuine zero-priced methods before provider checkout.
export async function preflightApprovedOrder(scope: MedusaContainer, externalReference: string): Promise<PreflightCode> {
  try {
    const db = scope.resolve(ContainerRegistrationKeys.PG_CONNECTION);
    const attempt = await db<PaymentAttempt>(ATTEMPTS).where({ external_reference: externalReference, state: "approved" }).first();
    if (!attempt || attempt.external_reference !== externalReference) return "attempt_not_approved";
    return (await prepareApprovedOrder(scope, attempt)).code;
  } catch {
    return "preflight_unavailable";
  }
}
