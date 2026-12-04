import type { MedusaContainer } from "@medusajs/framework/types";
import { ContainerRegistrationKeys, Modules, QueryContext } from "@medusajs/framework/utils";
import { createCartWorkflow, addShippingMethodToCartWorkflow, createPaymentCollectionForCartWorkflow,
  createPaymentSessionsWorkflow, completeCartWorkflow } from "@medusajs/medusa/core-flows";
import { CheckoutError, assertSandboxDatabase, toMinor } from "../../modules/checkout-test/config";
import { parseInput, type StartInput } from "../../modules/checkout-test/input";
import { readTestCatalog, assertTestProduct } from "../../modules/checkout-test/catalog";
import type { Attempt, Summary } from "../../modules/checkout-test/repository";

export const FIXTURE_NAME = "Ferready checkout test";
export const FIXTURE_SKU = "ferready-checkout-test-tool";
export const SHIPPING_SKU = "ferready-checkout-test-shipping";
export const PROVIDER_ID = "pp_mercadopago_checkout-test";

export function nativeSummary(record: any): Summary {
  const catalog = readTestCatalog();
  if (record.currency_code !== "cop" || record.items?.length !== 1) throw new CheckoutError("unavailable", 503, "Invalid native cart currency or items.");
  const items = record.items.map((item: any) => {
    const policy = catalog.find(p => p.sku === item.variant_sku);
    if (!policy || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > policy.initial_stock ||
        toMinor(item.unit_price) !== toMinor(policy.unit_price_cop) ||
        toMinor(item.subtotal) !== toMinor(policy.unit_price_cop) * item.quantity) {
      throw new CheckoutError("unavailable", 503, "Invalid native sandbox cart item.");
    }
    return { sku: item.variant_sku, title: item.title, quantity: item.quantity,
      unit_amount: toMinor(item.unit_price), subtotal: toMinor(item.subtotal) };
  });
  const summary = { items, shipping: toMinor(record.shipping_subtotal), tax: toMinor(record.tax_total),
    total: toMinor(record.total), currency_code: "cop" };
  if (summary.total !== items.reduce((sum: number, item: any) => sum + item.subtotal, 0) + summary.shipping + summary.tax) {
    throw new CheckoutError("unavailable", 503, "Native sandbox totals do not balance.");
  }
  return summary;
}

export function commerce(scope: MedusaContainer) {
  assertSandboxDatabase();
  const query = scope.resolve(ContainerRegistrationKeys.QUERY);
  async function fixtures() {
    const catalog = readTestCatalog();
    const [region] = await scope.resolve(Modules.REGION).listRegions({ name: FIXTURE_NAME });
    const { data: channels } = await query.graph({ entity: "sales_channel", fields: ["id", "stock_locations.id"], filters: { name: FIXTURE_NAME } });
    const channel = channels.length === 1 ? channels[0] as any : undefined;
    const [location] = await scope.resolve(Modules.STOCK_LOCATION).listStockLocations({ name: FIXTURE_NAME });
    const { data: products } = await query.graph({
      entity: "product", fields: ["id", "handle", "status", "title", "metadata", "sales_channels.id", "variants.id", "variants.sku",
        "variants.manage_inventory", "variants.allow_backorder", "variants.inventory_items.inventory_item_id",
        "variants.inventory_items.required_quantity", "variants.calculated_price.calculated_amount"], filters: { handle: catalog.map(p => p.sku) },
      context: { variants: { calculated_price: QueryContext({ currency_code: "cop", region_id: region?.id }) } },
    });
    const { data: options } = await query.graph({ entity: "shipping_option",
      fields: ["id", "name", "data", "calculated_price.calculated_amount"],
      filters: { name: FIXTURE_NAME }, context: { calculated_price: QueryContext({ currency_code: "cop", region_id: region?.id }) },
    });
    const shipping = options.find((option: any) => option.data?.sku === SHIPPING_SKU) as any;
    if (!region || region.currency_code !== "cop" || region.metadata?.checkout_test !== true || !channel ||
        !location || channel.stock_locations?.length !== 1 || channel.stock_locations[0].id !== location.id ||
        products.length !== catalog.length || !shipping ||
        toMinor(shipping.calculated_price?.calculated_amount) !== 500000) {
      throw new CheckoutError("unavailable", 503, "Isolated native checkout fixtures are not initialized.");
    }
    const items = await Promise.all(catalog.map(async policy => {
      const matches = products.filter((p: any) => p.handle === policy.sku);
      if (matches.length !== 1) throw new CheckoutError("unavailable", 503, "Sandbox product identity collision.");
      const product = matches[0] as any;
      const variant = assertTestProduct(product, policy.sku, channel.id);
      const inventoryItem = variant.inventory_items?.[0];
      if (product.title !== policy.title || variant.inventory_items?.length !== 1 || !inventoryItem.inventory_item_id ||
          Number(inventoryItem.required_quantity) !== 1 ||
          toMinor(variant.calculated_price?.calculated_amount) !== toMinor(policy.unit_price_cop)) {
        throw new CheckoutError("unavailable", 503, "Invalid native sandbox product price or inventory.");
      }
      const available = Number(await scope.resolve(Modules.INVENTORY).retrieveAvailableQuantity(inventoryItem.inventory_item_id, [location.id]));
      if (!Number.isSafeInteger(available)) throw new CheckoutError("unavailable", 503, "Invalid native sandbox availability.");
      return { policy, variant, available_quantity: Math.max(0, available) };
    }));
    return { region, channel, items, shipping };
  }
  async function readCart(id: string) {
    const { data } = await query.graph({ entity: "cart", fields: ["id", "currency_code", "total", "tax_total", "shipping_subtotal",
      "items.title", "items.variant_sku", "items.quantity", "items.unit_price", "items.subtotal", "payment_collection.id", "payment_collection.payment_sessions.*"],
      filters: { id } });
    if (!data[0]) throw new CheckoutError("unavailable", 503, "Native sandbox cart not found.");
    return data[0] as any;
  }
  return {
    async catalog() {
      const { items, shipping } = await fixtures();
      return { items: items.map(({ policy, available_quantity }) => ({ sku: policy.sku, title: policy.title,
        unit_amount: toMinor(policy.unit_price_cop), available_quantity, initial_stock: policy.initial_stock })),
        delivery_options: [{ id: shipping.id, label: shipping.name, amount: toMinor(shipping.calculated_price.calculated_amount) }] };
    },
    async createCart(input: StartInput) {
      input = parseInput(input);
      const { region, channel, items, shipping } = await fixtures();
      const selected = items.find(item => item.policy.sku === input.items[0].sku)!;
      if (input.delivery_option_id !== shipping.id) throw new CheckoutError("invalid_input", 400, "Unknown sandbox delivery option.");
      if (input.items[0].quantity > Math.min(selected.policy.initial_stock, selected.available_quantity)) {
        throw new CheckoutError("invalid_input", 400, "Requested sandbox quantity is unavailable.");
      }
      const { result } = await createCartWorkflow(scope).run({ input: {
        region_id: region.id, sales_channel_id: channel.id, email: input.email,
        currency_code: "cop", shipping_address: input.shipping_address,
        items: [{ variant_id: selected.variant.id, quantity: input.items[0].quantity }],
        metadata: { checkout_test: true },
      } });
      await addShippingMethodToCartWorkflow(scope).run({ input: { cart_id: result.id, options: [{ id: shipping.id }] } });
      const summary = nativeSummary(await readCart(result.id));
      return { cart_id: result.id, summary };
    },
    async createSession(attempt: Attempt) {
      const cart = await readCart(attempt.cart_id!);
      const summary = nativeSummary(cart);
      if (JSON.stringify(summary) !== JSON.stringify(attempt.summary)) throw new CheckoutError("invalid", 400, "Native cart changed before payment.");
      const collection = cart.payment_collection || (await createPaymentCollectionForCartWorkflow(scope).run({ input: { cart_id: cart.id } })).result;
      await createPaymentSessionsWorkflow(scope).run({ input: {
        payment_collection_id: collection.id, provider_id: PROVIDER_ID,
        data: { checkout_id: attempt.id, amount_minor: summary.total, currency_code: "cop" },
      } });
      const sessions = (await readCart(cart.id)).payment_collection.payment_sessions;
      const session = sessions.find((item: any) => item.provider_id === PROVIDER_ID);
      if (!session?.data?.redirect_url) throw new CheckoutError("unavailable", 503, "Native preference session is unresolved.");
      return { session_id: session.id as string, redirect_url: session.data.redirect_url as string };
    },
    async complete(attempt: Attempt, paymentId: string) {
      const cart = await readCart(attempt.cart_id!);
      if (JSON.stringify(nativeSummary(cart)) !== JSON.stringify(attempt.summary)) throw new CheckoutError("invalid", 400, "Native cart changed after payment.");
      const payment = scope.resolve(Modules.PAYMENT);
      const session = await payment.retrievePaymentSession(attempt.session_id!);
      if (session.provider_id !== PROVIDER_ID || toMinor(session.amount) !== attempt.summary!.total || session.currency_code !== "cop") {
        throw new CheckoutError("invalid", 400, "Native payment session mismatch.");
      }
      if (!session.payment) {
        await payment.updatePaymentSession({ id: session.id, amount: session.amount, currency_code: "cop",
          data: { ...session.data, payment_id: paymentId } });
      }
      // Medusa's durable workflow is independently idempotent by cart. Our DB lock
      // serializes callers, including recovery after an interrupted response.
      const { result } = await completeCartWorkflow(scope).run({ input: { id: cart.id } });
      const { data } = await query.graph({ entity: "order", fields: ["id", "display_id", "currency_code", "total", "tax_total", "shipping_subtotal",
        "items.title", "items.variant_sku", "items.quantity", "items.unit_price", "items.subtotal"], filters: { id: result.id } });
      const order = data[0] as any;
      const summary = nativeSummary(order);
      if (JSON.stringify(summary) !== JSON.stringify(attempt.summary)) throw new CheckoutError("unavailable", 503, "Native order totals require reconciliation.");
      return { order_id: order.id as string, reference: String(order.display_id), ...summary };
    },
  };
}
