import { commerce, nativeSummary, FIXTURE_NAME, FIXTURE_SKU, PROVIDER_ID, SHIPPING_SKU } from "../../../workflows/checkout-test/commerce";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createCartWorkflow, addShippingMethodToCartWorkflow, createPaymentCollectionForCartWorkflow,
  createPaymentSessionsWorkflow, completeCartWorkflow } from "@medusajs/medusa/core-flows";
jest.mock("@medusajs/medusa/core-flows", () => ({ createCartWorkflow: jest.fn(), addShippingMethodToCartWorkflow: jest.fn(),
  createPaymentCollectionForCartWorkflow: jest.fn(), createPaymentSessionsWorkflow: jest.fn(), completeCartWorkflow: jest.fn() }));

describe("native commerce composition", () => {
  const source = JSON.parse(readFileSync(resolve(process.cwd(), "../../data/project/first15-truper.json"), "utf8")).products;
  const input = { items: [{ sku: "checkout-test-104412", quantity: 1 }], email: "guest@example.test", delivery_option_id: "so_1",
    shipping_address: { first_name: "Test", last_name: "Buyer", address_1: "Test", city: "Bogota", postal_code: "110111", country_code: "co" as const, phone: "3001234567" } };
  const cart = { id: "cart_1", currency_code: "cop", total: 10000, shipping_subtotal: 5000, tax_total: 0,
    items: [{ title: "Test tool", variant_sku: input.items[0].sku, quantity: 1, unit_price: 5000, subtotal: 5000 }],
    payment_collection: { id: "pc_1", payment_sessions: [{ id: "ps_1", provider_id: PROVIDER_ID,
      data: { redirect_url: "https://www.mercadopago.com.co/checkout/v1/redirect?p=1" } }] } };
  let previous: NodeJS.ProcessEnv;
  let scope: any;
  let payment: any;
  let runs: Record<string, jest.Mock>;
  let products: any[];
  let inventory: any;
  beforeEach(() => {
    previous = { ...process.env };
    process.env.DATABASE_URL = "postgres://test:test@localhost/ferready_checkout_test";
    runs = {};
    for (const [name, workflow, result] of [
      ["cart", createCartWorkflow, { id: "cart_1" }], ["shipping", addShippingMethodToCartWorkflow, undefined],
      ["collection", createPaymentCollectionForCartWorkflow, { id: "pc_1" }],
      ["session", createPaymentSessionsWorkflow, undefined], ["complete", completeCartWorkflow, { id: "order_1" }],
    ] as const) {
      runs[name] = jest.fn(async () => ({ result }));
      (workflow as unknown as jest.Mock).mockReturnValue({ run: runs[name] });
    }
    products = source.map((p: any, i: number) => ({ id: `prod_${i}`, title: p.title, handle: `checkout-test-${p.reference}`,
      status: "published", metadata: { checkout_test: true }, sales_channels: [{ id: "sc_1" }],
      variants: [{ id: `var_${i}`, sku: `checkout-test-${p.reference}`, manage_inventory: true, allow_backorder: false,
        inventory_items: [{ inventory_item_id: `inv_${i}`, required_quantity: 1 }], calculated_price: { calculated_amount: 5000 } }] }));
    inventory = { retrieveAvailableQuantity: jest.fn(async () => 7) };
    payment = { retrievePaymentSession: jest.fn(async () => ({ id: "ps_1", provider_id: PROVIDER_ID, amount: 10000, currency_code: "cop", data: { session_id: "ps_1" } })),
      updatePaymentSession: jest.fn() };
    const query = { graph: jest.fn(async ({ entity }: any) => ({ data: entity === "cart" ? [cart] : entity === "order" ?
      [{ ...cart, id: "order_1", display_id: 1 }] : entity === "product" ? products :
      entity === "sales_channel" ? [{ id: "sc_1", stock_locations: [{ id: "loc_1" }] }] :
      entity === "shipping_option" ? [{ id: "so_1", name: FIXTURE_NAME, data: { sku: SHIPPING_SKU }, calculated_price: { calculated_amount: 5000 } }] : [] })) };
    scope = { resolve: (name: string) => name === "query" ? query : name === "region" ?
      { listRegions: async () => [{ id: "reg_1", currency_code: "cop", metadata: { checkout_test: true } }] } : name === "sales_channel" ?
      { listSalesChannels: async () => [{ id: "sc_1", stock_locations: [{ id: "loc_1" }] }] } : name === "payment" ? payment :
      name === "inventory" ? inventory : name === "stock_location" ? { listStockLocations: async () => [{ id: "loc_1" }] } : undefined };
  });
  afterEach(() => { process.env = previous; jest.clearAllMocks(); });
  it("creates a native cart from variant IDs and authoritative shipping, never client prices", async () => {
    const result = await commerce(scope).createCart(input);
    expect(result).toEqual({ cart_id: "cart_1", summary: nativeSummary(cart) });
    expect(runs.cart).toHaveBeenCalledWith({ input: expect.objectContaining({ region_id: "reg_1", sales_channel_id: "sc_1",
      shipping_address: input.shipping_address, items: [{ variant_id: "var_0", quantity: 1 }] }) });
    expect(runs.shipping).toHaveBeenCalledWith({ input: { cart_id: "cart_1", options: [{ id: "so_1" }] } });
  });
  it("uses native payment session and native complete-cart workflow for the receipt", async () => {
    const attempt: any = { id: "ct_1", cart_id: "cart_1", session_id: "ps_1", summary: nativeSummary(cart) };
    expect(await commerce(scope).createSession(attempt)).toMatchObject({ session_id: "ps_1" });
    expect(runs.session).toHaveBeenCalledWith({ input: { payment_collection_id: "pc_1", provider_id: PROVIDER_ID,
      data: { checkout_id: "ct_1", amount_minor: 1000000, currency_code: "cop" } } });
    expect(await commerce(scope).complete(attempt, "42")).toEqual({ order_id: "order_1", reference: "1", ...nativeSummary(cart) });
    expect(payment.updatePaymentSession).toHaveBeenCalledWith({ id: "ps_1", amount: 10000, currency_code: "cop", data: { session_id: "ps_1", payment_id: "42" } });
    expect(runs.complete).toHaveBeenCalledWith({ input: { id: "cart_1" } });
  });
  it("rejects changed native totals before initiating or completing a payment", async () => {
    const attempt: any = { id: "ct_1", cart_id: "cart_1", session_id: "ps_1", summary: { ...nativeSummary(cart), total: 1 } };
    await expect(commerce(scope).createSession(attempt)).rejects.toThrow("changed before payment");
    await expect(commerce(scope).complete(attempt, "42")).rejects.toThrow("changed after payment");
    expect(runs.session).not.toHaveBeenCalled();
    expect(runs.complete).not.toHaveBeenCalled();
  });
  it("lists all policy products with native current availability, excluding the legacy SKU", async () => {
    const result = await commerce(scope).catalog();
    expect(result.items).toEqual(source.map((p: any) => ({ sku: `checkout-test-${p.reference}`, title: p.title,
      unit_amount: 500000, available_quantity: 7, initial_stock: 10 })));
    expect(result.delivery_options[0].amount).toBe(500000);
    expect(inventory.retrieveAvailableQuantity).toHaveBeenCalledWith("inv_0", ["loc_1"]);
    expect(runs.cart).not.toHaveBeenCalled();
  });
  it("maps every selected SKU to its own native variant", async () => {
    for (let i = 0; i < source.length; i++) {
      await commerce(scope).createCart({ ...input, items: [{ sku: `checkout-test-${source[i].reference}`, quantity: 1 }] });
      expect(runs.cart).toHaveBeenLastCalledWith({ input: expect.objectContaining({ items: [{ variant_id: `var_${i}`, quantity: 1 }] }) });
    }
  });
  it.each([0, 2])("rejects unavailable quantity before native cart or preference (available=%i)", async available => {
    inventory.retrieveAvailableQuantity.mockResolvedValue(available);
    const before = JSON.stringify(products);
    await expect(commerce(scope).createCart({ ...input, items: [{ sku: input.items[0].sku, quantity: 3 }] })).rejects.toMatchObject({ status: 400, code: "invalid_input" });
    expect(JSON.stringify(products)).toBe(before);
    expect(runs.cart).not.toHaveBeenCalled();
    expect(runs.session).not.toHaveBeenCalled();
  });
  it.each([{ sku: "unknown", quantity: 1 }, { sku: "checkout-test-104412", quantity: 11 }])("rejects invalid selection before native effects", async item => {
    await expect(commerce(scope).createCart({ ...input, items: [item] })).rejects.toMatchObject({ status: 400, code: "invalid_input" });
    expect(runs.cart).not.toHaveBeenCalled();
    expect(runs.session).not.toHaveBeenCalled();
  });
  it.each(["manage_inventory", "allow_backorder", "channel", "status", "price", "duplicate"])("fails closed on unsafe fixture %s", async field => {
    if (field === "manage_inventory") products[0].variants[0].manage_inventory = false;
    if (field === "allow_backorder") products[0].variants[0].allow_backorder = true;
    if (field === "channel") products[0].sales_channels.push({ id: "normal" });
    if (field === "status") products[0].status = "draft";
    if (field === "price") products[0].variants[0].calculated_price.calculated_amount = 1;
    if (field === "duplicate") products.push(products[0]);
    await expect(commerce(scope).catalog()).rejects.toThrow();
    expect(runs.cart).not.toHaveBeenCalled();
  });
  it("propagates native inventory workflow rejection without starting payment", async () => {
    runs.cart.mockRejectedValueOnce(new Error("Not enough stock available"));
    await expect(commerce(scope).createCart(input)).rejects.toThrow("Not enough stock available");
    expect(runs.session).not.toHaveBeenCalled();
  });
});
