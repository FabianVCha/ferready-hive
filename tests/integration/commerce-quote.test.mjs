import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { test } from "node:test";

const base = new URL(process.env.COMMERCE_QUOTE_TEST_URL);
assert.equal(base.hostname, "127.0.0.1");
const fixture = JSON.parse(process.env.COMMERCE_QUOTE_FIXTURES);
const { region_id, sales_channel_id, variant_id, reference, key, unitAmountMinor, stockedQuantity } = fixture;
if (process.env.COMMERCE_PILOT_PRICE_COP !== undefined || process.env.COMMERCE_PILOT_STOCK !== undefined) {
  assert.equal(reference, "104412");
}
const stockedAmountMinor = unitAmountMinor * stockedQuantity;

async function quote(items) {
  return request("/store/commerce/quote", { body: { region_id, items } });
}

async function request(path, { body, token, idempotencyKey, method = body ? "POST" : "GET" } = {}) {
  const response = await fetch(new URL(path, base), {
    method,
    headers: {
      "content-type": "application/json", "x-publishable-api-key": key,
      ...(token ? { "x-commerce-guest-token": token } : {}),
      ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    redirect: "error",
  });
  assert.equal(response.headers.get("cache-control"), "no-store");
  return { status: response.status, body: await response.json() };
}

test("quotes a published variant against real scoped price and inventory", async () => {
  assert.deepEqual(await quote([{ variant_id, quantity: stockedQuantity }]), {
    status: 200,
    body: {
      region_id, sales_channel_id, currency_code: "cop", items_amount_minor: stockedAmountMinor,
      items: [{ variant_id, quantity: stockedQuantity, unit_amount_minor: unitAmountMinor, line_amount_minor: stockedAmountMinor, is_tax_inclusive: false }],
    },
  });
});

test("rejects quantities exceeding in-channel stock despite stock at an unlinked location", async () => {
  assert.deepEqual(await quote([{ variant_id, quantity: stockedQuantity + 1 }]), {
    status: 409,
    body: { error: { code: "stock_unavailable", message: "The selected quantities are unavailable." } },
  });
});

test("maps an approved storefront reference to its canonical scoped variant", async () => {
  assert.deepEqual(await quote([{ reference, quantity: stockedQuantity }]), {
    status: 200,
    body: {
      region_id, sales_channel_id, currency_code: "cop", items_amount_minor: stockedAmountMinor,
      items: [{ reference, variant_id, quantity: stockedQuantity, unit_amount_minor: unitAmountMinor, line_amount_minor: stockedAmountMinor, is_tax_inclusive: false }],
    },
  });
});

for (const [name, rejected] of [
  ["draft", fixture.draftReference],
  ["unlinked", fixture.unlinkedReference],
  ["missing", fixture.missingReference],
  ["outside approved catalog", "000000"],
]) {
  test(`rejects a ${name} storefront reference`, async () => {
    assert.deepEqual(await quote([{ reference: rejected, quantity: 1 }]), {
      status: 409,
      body: { error: { code: "reference_unavailable", message: "The approved reference is unavailable for sale.", reference: rejected } },
    });
  });
}

test("rejects mixed reference and native variant selections", async () => {
  const result = await quote([{ reference, quantity: 1 }, { variant_id, quantity: 1 }]);
  assert.equal(result.status, 400);
  assert.equal(result.body.error.code, "invalid_input");
});

const carts = "/store/commerce/carts";
const guest = () => randomBytes(32).toString("hex");
const cartBody = { region_id, items: [{ reference, quantity: 1 }, { reference: fixture.secondReference, quantity: 1 }] };

function fixtureSql(sql) {
  const container = process.env.COMMERCE_QUOTE_DB_CONTAINER;
  assert.match(container, /^[a-f0-9]{64}$/);
  return execFileSync("docker", ["exec", container, "psql", "-XAt", "-v", "ON_ERROR_STOP=1",
    "-U", "test", "-d", "commerce_quote_test", "-c", sql], { encoding: "utf8" }).trim();
}

test("creates one real cart for concurrent retries and keeps reads bound to the guest", async () => {
  const token = guest();
  const idempotencyKey = "create-test-cart";
  const before = Number(fixtureSql(`SELECT count(*) FROM cart WHERE metadata->>'ferready_commerce_guest' = 'true'`));
  const first = await Promise.all([
    request(carts, { body: cartBody, token, idempotencyKey }),
    request(carts, { body: { ...cartBody, items: [...cartBody.items].reverse() }, token, idempotencyKey }),
  ]);
  assert.ok(first.some(({ status }) => status === 200), JSON.stringify(first));
  for (const result of first) {
    if (result.status !== 200) assert.equal(result.body.error.code, "cart_unresolved");
  }
  const created = await request(carts, { body: cartBody, token, idempotencyKey });
  assert.equal(created.status, 200, JSON.stringify(created));
  assert.match(created.body.cart_id, /^gc_/);
  assert.equal(created.body.items_amount_minor, unitAmountMinor + 1525);
  assert.equal(created.body.items.length, 2);

  const id = created.body.cart_id;
  assert.deepEqual(await request(`${carts}/${id}`, { token }), created);
  assert.equal((await request(`${carts}/${id}`, { token: guest() })).status, 404);
  assert.equal((await request(`${carts}/${id}`)).status, 401);
  const conflict = await request(carts, {
    body: { region_id, items: [{ reference, quantity: 2 }] }, token, idempotencyKey,
  });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.error.code, "idempotency_conflict");

  const native = fixtureSql(`SELECT native_cart_id FROM commerce_cart_access WHERE id = '${id}'`);
  assert.match(native, /^cart_[A-Za-z0-9]+$/);
  assert.equal(Number(fixtureSql(`SELECT count(*) FROM cart WHERE metadata->>'ferready_commerce_guest' = 'true'`)), before + 1);
  assert.equal((await request(`/store/carts/${native}`)).status, 404);
  assert.equal((await request("/store/payment-collections", { body: { cart_id: native } })).status, 404);
  assert.equal(Number(fixtureSql(`SELECT count(*) FROM cart_payment_collection WHERE cart_id = '${native}'`)), 0);
});

test("creates a cart at the stock limit and rejects one more unit", async () => {
  const token = guest();
  const body = { region_id, items: [{ reference, quantity: stockedQuantity }] };
  const created = await request(carts, { body, token, idempotencyKey: "at-stock-limit" });
  assert.equal(created.status, 200, JSON.stringify(created));
  assert.equal(created.body.items_amount_minor, stockedAmountMinor);
  assert.deepEqual(await request(`${carts}/${created.body.cart_id}`, { token }), created);
  const rejected = await request(carts, {
    body: { region_id, items: [{ reference, quantity: stockedQuantity + 1 }] },
    token, idempotencyKey: "over-stock-limit",
  });
  assert.equal(rejected.status, 409);
  assert.equal(rejected.body.error.code, "stock_unavailable");
});

test("checks stock for every cart line before creating the native cart", async () => {
  const before = fixtureSql(`SELECT count(*) FROM cart`);
  const body = { region_id, items: [{ reference, quantity: 1 }, { reference: fixture.secondReference, quantity: 2 }] };
  const result = await request(carts, { body, token: guest(), idempotencyKey: "whole-cart-stock" });
  assert.equal(result.status, 409);
  assert.equal(result.body.error.code, "stock_unavailable");
  assert.equal(fixtureSql(`SELECT count(*) FROM cart`), before);
});

test("revalidates a guest cart against live price changes on a later read and replay", async () => {
  const token = guest();
  const idempotencyKey = "recheck-cart-price";
  const created = await request(carts, { body: cartBody, token, idempotencyKey });
  assert.equal(created.status, 200, JSON.stringify(created));
  assert.match(fixture.secondVariantId, /^variant_[A-Za-z0-9]+$/);
  fixtureSql(`UPDATE price SET amount = 16.25, raw_amount = jsonb_set(raw_amount, '{value}', '"16.25"')
    WHERE currency_code = 'cop' AND price_set_id = (
      SELECT price_set_id FROM product_variant_price_set WHERE variant_id = '${fixture.secondVariantId}'
    )`);
  const fresh = await quote(cartBody.items);
  assert.equal(fresh.status, 200);
  assert.equal(fresh.body.items_amount_minor, unitAmountMinor + 1625);
  const read = await request(`${carts}/${created.body.cart_id}`, { token });
  assert.equal(read.status, 409);
  assert.equal(read.body.error.code, "cart_changed");
  assert.deepEqual(await request(carts, { body: cartBody, token, idempotencyKey }), read);
});
