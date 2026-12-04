import { parseInput } from "../input";
import { nativeSummary } from "../../../workflows/checkout-test/commerce";
import { readTestCatalog, parseTestCatalog } from "../catalog";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const policy = { version: 1, unit_price_cop: 5000, initial_stock: 10, sku_prefix: "checkout-test-" };
const source = JSON.parse(readFileSync(resolve(process.cwd(), "../../data/project/first15-truper.json"), "utf8"));
const body = (sku: string, quantity = 1) => ({ items: [{ sku, quantity }], email: "buyer@example.test",
  delivery_option_id: "shipping", shipping_address: { first_name: "Test", last_name: "Buyer", address_1: "Test",
    city: "Bogota", postal_code: "110111", country_code: "co", phone: "3001234567" } });

describe("project checkout policy", () => {
  it("derives all fourteen identities and source titles with the approved server price", () => {
    expect(readTestCatalog()).toEqual(source.products.map((p: any) => ({ sku: `checkout-test-${p.reference}`,
      title: p.title, unit_price_cop: 5000, initial_stock: 10 })));
    expect(readTestCatalog()).toHaveLength(14);
  });
  it.each([".", ".medusa/server"])("resolves repository data from backend cwd %s", cwd => {
    const spy = jest.spyOn(process, "cwd").mockReturnValue(resolve(process.cwd(), cwd));
    try { expect(readTestCatalog()).toHaveLength(14); } finally { spy.mockRestore(); }
  });
  it.each([{ ...policy, unit_price_cop: 10000 }, { ...policy, initial_stock: 100 },
    { ...policy, sku_prefix: "" }, { ...policy, version: 2 }, { ...policy, extra: true }])("fails closed on malformed policy %j", value => {
    expect(() => parseTestCatalog(value, source)).toThrow();
  });
  it("rejects duplicate or missing references", () => {
    expect(() => parseTestCatalog(policy, { products: [...source.products, source.products[0]] })).toThrow();
    expect(() => parseTestCatalog(policy, { products: [{ title: "Undefined" }] })).toThrow();
  });
  it("accepts each selected policy SKU and both quantity boundaries", () => {
    for (const p of source.products) for (const quantity of [1, 10]) {
      expect(parseInput(body(`checkout-test-${p.reference}`, quantity)).items).toEqual([{ sku: `checkout-test-${p.reference}`, quantity }]);
    }
  });
  it.each([body("unknown"), body("ferready-checkout-test-tool"), body("checkout-test-104412", 11),
    { ...body("checkout-test-104412"), unit_price: 1 }])("rejects unknown, legacy, excessive and tampered input", value => {
    expect(() => parseInput(value)).toThrow("Invalid sandbox checkout input.");
  });
  it("validates selected native quantities, policy price and total conservation", () => {
    const cart = { currency_code: "cop", shipping_subtotal: 5000, tax_total: 0, total: 10000,
      items: [{ variant_sku: "checkout-test-104412", title: "Tool", quantity: 1, unit_price: 5000, subtotal: 5000 }] };
    expect(nativeSummary(cart).total).toBe(1000000);
    for (const change of [{ variant_sku: "unknown" }, { quantity: 11 }, { unit_price: 1 }, { subtotal: 1 }]) {
      expect(() => nativeSummary({ ...cart, items: [{ ...cart.items[0], ...change }] })).toThrow();
    }
    expect(() => nativeSummary({ ...cart, total: 1 })).toThrow();
  });
});
