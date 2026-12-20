import type { MedusaContainer } from "@medusajs/framework/types";
import { BigNumber, ContainerRegistrationKeys } from "@medusajs/framework/utils";
import { preflightApprovedOrder } from "../medusa-order";

const reference = "00000000-0000-4000-8000-000000000001";
const line = { id: "cali_1", product_id: "prod_1", handle: "test-product", variant: "variant_1", title: "Fixture", quantity: 2, unitPrice: 40 };
const contact = { email: "buyer@example.test", address: { state: "Fixture region", city: "Fixture city" } };
const attempt = {
  state: "approved", external_reference: reference, cart_id: "cart_1", currency: "COP", expected_amount: "80",
  provider_order_id: "ordsynthetic1", provider_order_id_raw: "ORDSYNTHETIC1", provider_payment_id: "PAYSYNTHETIC1",
  approved_at: new Date(0),
  cart_snapshot: { region_id: "reg_1", sales_channel_id: "sc_1", lines: [line], contact },
};

function fixture() {
  const cart = {
    id: "cart_1", currency_code: "cop", region_id: "reg_1", sales_channel_id: "sc_1", completed_at: null as string | null,
    email: contact.email, shipping_address: { country_code: "co", province: contact.address.state, city: contact.address.city },
    total: new BigNumber("80.0"), subtotal: "80", tax_total: 0, shipping_total: 0,
    payment_collection: null as { id: string } | null,
    shipping_methods: [] as { name: string; shipping_option_id: string; amount: number }[],
    items: [{ id: line.id, product_id: line.product_id, product_handle: line.handle, product_title: line.title,
      variant_id: line.variant, quantity: line.quantity, unit_price: new BigNumber("40.00"), total: "80",
      requires_shipping: true, variant: { product: { shipping_profile: { id: "sp_1" } } } }],
  };
  const data: Record<string, unknown[]> = {
    cart: [cart], order_cart: [], region: [{ id: "reg_1", payment_providers: [] }],
    shipping_option: [{ id: "so_1", shipping_profile_id: "sp_1" }],
  };
  const graph = jest.fn(async ({ entity }: { entity: string }) => ({ data: data[entity] }));
  const first = jest.fn(async (): Promise<unknown> => attempt);
  const where = jest.fn(() => ({ first }));
  const db = jest.fn(() => ({ where }));
  // Only reads exist in the fixture; workflows, writes and network would fail this contract.
  const resolve = jest.fn((key: string) => {
    if (key === ContainerRegistrationKeys.PG_CONNECTION) return db;
    if (key === ContainerRegistrationKeys.QUERY) return { graph };
    throw new Error("Unexpected service");
  });
  const scope = { resolve } as unknown as MedusaContainer;
  const run = () => preflightApprovedOrder(scope, reference);
  return { run, cart, data, graph, resolve, db, where, first };
}

describe("approved Mercado Pago order preflight (read only)", () => {
  it.each([undefined, "pending", "rejected"])("does not look up a cart for state %s", async (state) => {
    const { run, first, where, graph, resolve } = fixture();
    first.mockResolvedValue(state ? { ...attempt, state } : undefined);
    await expect(run()).resolves.toBe("attempt_not_approved");
    expect(where).toHaveBeenCalledWith({ external_reference: reference, state: "approved" });
    expect(resolve.mock.calls).toEqual([[ContainerRegistrationKeys.PG_CONNECTION]]);
    expect(graph).not.toHaveBeenCalled();
  });

  it.each([
    ["units", (cart: ReturnType<typeof fixture>["cart"]) => { cart.items[0].quantity = 1; }],
    ["variant", (cart: ReturnType<typeof fixture>["cart"]) => { cart.items[0].variant_id = "variant_other"; }],
    ["product", (cart: ReturnType<typeof fixture>["cart"]) => { cart.items[0].product_id = "prod_other"; }],
    ["price", (cart: ReturnType<typeof fixture>["cart"]) => { cart.items[0].unit_price = new BigNumber("40.00000001"); }],
    ["channel", (cart: ReturnType<typeof fixture>["cart"]) => { cart.sales_channel_id = "sc_other"; }],
    ["contact", (cart: ReturnType<typeof fixture>["cart"]) => { cart.shipping_address.city = "Other city"; }],
    ["total", (cart: ReturnType<typeof fixture>["cart"]) => { cart.total = new BigNumber("81"); }],
  ] as const)("rejects a live cart with edited %s", async (_field, change) => {
    const { run, cart, graph } = fixture();
    change(cart);
    await expect(run()).resolves.toBe("cart_snapshot_mismatch");
    expect(graph).not.toHaveBeenCalledWith(expect.objectContaining({ entity: "region" }));
  });

  it("blocks missing shipping without inventing a method", async () => {
    const { run } = fixture();
    await expect(run()).resolves.toBe("shipping_method_missing");
  });

  it("blocks a zero-price method that belongs to another shipping profile", async () => {
    const { run, cart, data } = fixture();
    cart.shipping_methods.push({ name: "Fixture shipping", shipping_option_id: "so_1", amount: 0 });
    data.shipping_option = [{ id: "so_1", shipping_profile_id: "sp_other" }];
    await expect(run()).resolves.toBe("shipping_profile_mismatch");
  });

  it("blocks nonzero shipping even if the cart totals appear to match", async () => {
    const { run, cart } = fixture();
    cart.shipping_methods.push({ name: "Fixture shipping", shipping_option_id: "so_1", amount: 1 });
    await expect(run()).resolves.toBe("shipping_profile_mismatch");
  });

  it("blocks when the region exposes the local manual provider to Store carts", async () => {
    const { run, cart, data } = fixture();
    cart.shipping_methods.push({ name: "Fixture shipping", shipping_option_id: "so_1", amount: 0 });
    data.region = [{ id: "reg_1", payment_providers: [{ id: "pp_system_default" }] }];
    await expect(run()).resolves.toBe("manual_provider_enabled");
  });

  it("detects an existing native cart link on fresh calls without assuming accounting succeeded", async () => {
    const { run, data, graph } = fixture();
    data.order_cart = [{ cart_id: "cart_1", order_id: "order_1" }];
    await expect(run()).resolves.toBe("native_order_exists");
    await expect(run()).resolves.toBe("native_order_exists");
    expect(graph).toHaveBeenCalledTimes(2);
    expect(graph).toHaveBeenCalledWith(expect.objectContaining({ entity: "order_cart", filters: { cart_id: "cart_1" } }));
  });

  it("never proposes replacing an uncorrelated payment collection", async () => {
    const { run, cart } = fixture();
    cart.payment_collection = { id: "paycol_other" };
    await expect(run()).resolves.toBe("native_payment_collection_exists");
  });

  it("reports passed checks for a matching fixture without claiming or writing an order", async () => {
    const { run, cart, resolve } = fixture();
    cart.shipping_methods.push({ name: "Fixture shipping", shipping_option_id: "so_1", amount: 0 });
    await expect(run()).resolves.toBe("preflight_checks_passed");
    expect(resolve.mock.calls).toEqual([[ContainerRegistrationKeys.PG_CONNECTION], [ContainerRegistrationKeys.QUERY]]);
  });

  it("returns a fixed code instead of forwarding exceptions with buyer or database data", async () => {
    const { run, graph } = fixture();
    graph.mockRejectedValue(new Error("unsanitized database failure"));
    await expect(run()).resolves.toBe("preflight_unavailable");
  });
});
