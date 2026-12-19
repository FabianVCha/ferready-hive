import type { MedusaContainer } from "@medusajs/framework/types";
import { BigNumber, ContainerRegistrationKeys } from "@medusajs/framework/utils";
import { cartContact, parseCheckoutContact } from "../../api/checkout/start/contact";
import { ATTEMPTS, type PaymentAttempt } from "./attempts";

const MANUAL_PROVIDER = "pp_system_default";
const CONTACT_FIELDS = ["country_code", "province", "city", "address_1", "address_2", "postal_code"] as const;

type NativeCart = {
  id: string; currency_code: string; region_id: string; sales_channel_id: string; completed_at: unknown;
  email: string; shipping_address?: Record<string, unknown>;
  total: unknown; subtotal: unknown; tax_total: unknown; shipping_total: unknown;
  payment_collection?: { id: string } | null;
  shipping_methods?: { shipping_option_id: string; amount: unknown }[];
  items: {
    id: string; product_id: string; product_handle: string; product_title: string; variant_id: string;
    quantity: number; unit_price: unknown; total: unknown; requires_shipping: boolean;
    variant?: { product?: { shipping_profile?: { id: string } } };
  }[];
};

type PreflightCode = "attempt_not_approved" | "cart_snapshot_mismatch" | "native_order_exists" |
  "native_payment_collection_exists" | "shipping_method_missing" | "shipping_profile_mismatch" |
  "manual_provider_not_enabled" | "preflight_checks_passed" | "preflight_unavailable";

function wholeCop(value: unknown): number | undefined {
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

// Read-only diagnostics. A passing preflight is not permission to complete a cart: a writer would
// need to revalidate under the cart mutation locks and resume/prove native order and capture separately.
export async function preflightApprovedOrder(scope: MedusaContainer, externalReference: string): Promise<PreflightCode> {
  try {
    const db = scope.resolve(ContainerRegistrationKeys.PG_CONNECTION);
    const attempt = await db<PaymentAttempt>(ATTEMPTS).where({ external_reference: externalReference, state: "approved" }).first();
    if (!attempt || attempt.state !== "approved" || attempt.external_reference !== externalReference ||
        !attempt.approved_at || !attempt.provider_order_id_raw || !attempt.provider_payment_id) return "attempt_not_approved";

    const query = scope.resolve(ContainerRegistrationKeys.QUERY);
    const { data: links } = await query.graph({ entity: "order_cart", fields: ["cart_id", "order_id"],
      filters: { cart_id: attempt.cart_id } });
    if (links.length) return "native_order_exists";

    const { data } = await query.graph({ entity: "cart", filters: { id: attempt.cart_id }, fields: [
      "id", "currency_code", "region_id", "sales_channel_id", "completed_at", "email", "shipping_address.*",
      "total", "subtotal", "tax_total", "shipping_total", "items.*", "items.variant.product.shipping_profile.id",
      "shipping_methods.shipping_option_id", "shipping_methods.amount", "payment_collection.id",
    ] });
    const cart = data[0] as unknown as NativeCart | undefined;
    if (data.length !== 1 || !matchesSnapshot(cart, attempt)) return "cart_snapshot_mismatch";
    if (cart.payment_collection?.id) return "native_payment_collection_exists";

    const required = cart.items.filter(item => item.requires_shipping);
    const methods = cart.shipping_methods ?? [];
    if (required.length && !methods.length) return "shipping_method_missing";
    if (methods.length) {
      if (methods.some(method => !method.shipping_option_id || wholeCop(method.amount) !== 0)) return "shipping_profile_mismatch";
      const { data: options } = await query.graph({ entity: "shipping_option", fields: ["id", "shipping_profile_id"],
        filters: { id: methods.map(method => method.shipping_option_id) } });
      const profiles = new Map(options.map(option => [option.id, option.shipping_profile_id]));
      if (methods.some(method => !profiles.get(method.shipping_option_id)) || required.some(item => {
        const profile = item.variant?.product?.shipping_profile?.id;
        return !profile || !methods.some(method => profiles.get(method.shipping_option_id) === profile);
      })) return "shipping_profile_mismatch";
    }

    const { data: regions } = await query.graph({ entity: "region", filters: { id: cart.region_id }, fields: ["id", "payment_providers.id"] });
    const [region] = regions as unknown as { id: string; payment_providers?: { id: string }[] }[];
    if (regions.length !== 1 || region.id !== cart.region_id || !region.payment_providers?.some(provider => provider.id === MANUAL_PROVIDER)) {
      return "manual_provider_not_enabled";
    }
    return "preflight_checks_passed";
  } catch {
    return "preflight_unavailable";
  }
}
