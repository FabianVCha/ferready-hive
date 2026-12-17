import test from "node:test";
import assert from "node:assert/strict";
import { parseCommerceCart, overlayPrices } from "../lib/commerce-cart.ts";

const slug = "104412-a12-rot-1";
const payload = () => ({ mode: "commerce", checkout_allowed: false,
  prices: { [slug]: 10_000 }, items: [{ slug, quantity: 2, unit_price: 10_000, total: 18_000 }],
  totals: { currency_code: "cop", subtotal: 20_000, total: 18_000, tax_total: 0, shipping_total: 0 },
});

test("commercial display uses Medusa prices and totals without modifying the visual JSON", () => {
  const cart = parseCommerceCart(payload(), [slug]);
  assert.equal(cart.totals.total, 18_000, "use Medusa total, not a browser quantity multiplication");
  const original = [{ slug, price: null, image: "/existing.webp" }];
  assert.deepEqual(overlayPrices(original, cart.prices), [{ slug, price: 10_000, image: "/existing.webp" }]);
  assert.equal(original[0].price, null);
});

test("proxy rejects malformed commercial data and retains the legacy informational contract", () => {
  assert.equal(parseCommerceCart({ checkout_allowed: false, items: [] }, [slug]), null);
  for (const invalid of [
    { ...payload(), checkout_allowed: true },
    { ...payload(), totals: { ...payload().totals, currency_code: "usd" } },
    { ...payload(), prices: { [slug]: -1 } },
    { ...payload(), items: [{ slug, quantity: 21, unit_price: 10_000, total: 210_000 }] },
    { ...payload(), items: [...payload().items, ...payload().items] },
    { ...payload(), prices: { unknown: 10_000 } },
  ]) assert.throws(() => parseCommerceCart(invalid, [slug]));
});
