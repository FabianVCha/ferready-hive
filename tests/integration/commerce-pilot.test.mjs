import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";

const { fixture, frontendEnv } = JSON.parse(readFileSync(process.env.COMMERCE_PILOT_CONFIG, "utf8"));
const base = new URL(frontendEnv.MEDUSA_BACKEND_URL);
assert.equal(base.hostname, "127.0.0.1");
const container = process.env.COMMERCE_QUOTE_DB_CONTAINER;
assert.match(container, /^[a-f0-9]{64}$/);
const restarted = process.env.COMMERCE_PILOT_RESTARTED === "1";
const beforeRestart = (name, fn) => test(name, { skip: restarted }, fn);
const carts = "/store/commerce/carts";
const guest = () => randomBytes(32).toString("hex");
const digest = (value) => createHash("sha256").update(value).digest("hex");

function sql(statement) {
  return execFileSync("docker", ["exec", container, "psql", "-XAt", "-v", "ON_ERROR_STOP=1",
    "-U", "test", "-d", "commerce_pilot_test", "-c", statement], { encoding: "utf8" }).trim();
}

async function request(path, headers, body) {
  const response = await fetch(new URL(path, base), {
    method: body ? "POST" : "GET",
    headers: { "content-type": "application/json", "x-publishable-api-key": frontendEnv.MEDUSA_PUBLISHABLE_KEY, ...headers },
    ...(body && { body: JSON.stringify(body) }),
    redirect: "error",
  });
  return { status: response.status, body: await response.json() };
}

beforeRestart("starts without saved selections and keeps exactly the other 13 draft references eligible", async () => {
  assert.equal(fixture.reference, "104412");
  assert.equal(fixture.slug, "104412-a12-rot-1");
  assert.equal(frontendEnv.FERREADY_COMMERCE_PILOT_SLUG, fixture.slug);
  assert.equal(frontendEnv.FERREADY_COMMERCE_REGION_ID, fixture.region_id);
  assert.equal(frontendEnv.FERREADY_COMMERCE_SALES_CHANNEL_ID, fixture.sales_channel_id);
  assert.equal(frontendEnv.CHECKOUT_TEST_ENABLED, "0");
  assert.equal(fixture.unitAmountMinor, 27_000_000);
  assert.equal(fixture.stockedQuantity, 20);
  assert.match(fixture.channelName, /^Bogotá /);
  assert.equal(sql("SELECT count(*) FROM selection_line"), "0");
  assert.equal(sql("SELECT count(*) FROM cart"), "0");
  assert.equal(sql("SELECT count(*) FROM product WHERE status = 'published'"), "1");
  assert.equal(sql("SELECT count(*) FROM product WHERE status = 'draft'"), "13");
  const selection = await request("/selection-cart", { "x-selection-token": randomBytes(32).toString("hex") });
  assert.equal(fixture.draftSlugs.length, 13);
  assert.deepEqual(selection, {
    status: 200,
    body: { pricing_status: "pending", checkout_allowed: false, eligible_slugs: fixture.draftSlugs, items: [] },
  });
  assert.ok(!selection.body.eligible_slugs.includes(fixture.slug));
});

beforeRestart("accepts 20 and rejects 21 with a fresh guest, replays once, and creates no selection, payment or order", async () => {
  const headers = { "x-commerce-guest-token": randomBytes(32).toString("hex"), "idempotency-key": "pilot-stock-limit" };
  const selection = (quantity) => ({ region_id: fixture.region_id, items: [{ reference: "104412", quantity }] });
  const quote = await request("/store/commerce/quote", {}, selection(20));
  assert.equal(quote.status, 200);
  assert.equal(quote.body.items_amount_minor, 540_000_000);
  assert.deepEqual(quote.body.items, [{
    reference: "104412", variant_id: fixture.variant_id, quantity: 20, unit_amount_minor: 27_000_000,
    line_amount_minor: 540_000_000, is_tax_inclusive: false,
  }]);
  const overQuote = await request("/store/commerce/quote", {}, selection(21));
  assert.equal(overQuote.status, 409);
  assert.equal(overQuote.body.error.code, "stock_unavailable");

  const rejected = await request(carts, { ...headers, "idempotency-key": "pilot-over-limit" }, selection(21));
  assert.equal(rejected.status, 409);
  assert.equal(rejected.body.error.code, "stock_unavailable");
  assert.equal(sql("SELECT count(*) FROM cart"), "0");
  const cart = await request(carts, headers, selection(20));
  assert.equal(cart.status, 200, JSON.stringify(cart));
  assert.match(cart.body.cart_id, /^gc_/);
  assert.deepEqual(cart.body.items, quote.body.items);
  assert.deepEqual(await request(carts, headers, selection(20)), cart);
  assert.deepEqual(await request(`${carts}/${cart.body.cart_id}`, headers), cart);
  assert.equal(sql("SELECT count(*) FROM cart"), "1");
  assert.equal(sql("SELECT count(*) FROM selection_line"), "0");
  assert.equal(sql(`SELECT (SELECT count(*) FROM payment_collection), (SELECT count(*) FROM payment),
    (SELECT count(*) FROM "order"), (SELECT count(*) FROM intake_order)`), "0|0|0|0");
});

function confirmed(price) {
  return {
    region_id: fixture.region_id, items: [{ reference: "104412", quantity: 1 }],
    expected_quote: { items_amount_minor: price, items: [{
      reference: "104412", quantity: 1, unit_amount_minor: price, is_tax_inclusive: false,
    }] },
  };
}

function headers(token, key) {
  return { "x-commerce-guest-token": token, "idempotency-key": key };
}

function claim(token, key) {
  return JSON.parse(sql(`SELECT row_to_json(access) FROM commerce_cart_access AS access
    WHERE owner_hash = '${digest(token)}' AND key_hash = '${digest(key)}' AND sales_channel_id = '${fixture.sales_channel_id}'`));
}

function setPrice(cop) {
  assert.match(fixture.variant_id, /^variant_[A-Za-z0-9]+$/);
  sql(`UPDATE price SET amount = ${cop}, raw_amount = jsonb_set(raw_amount, '{value}', '"${cop}"')
    WHERE currency_code = 'cop' AND price_set_id = (
      SELECT price_set_id FROM product_variant_price_set WHERE variant_id = '${fixture.variant_id}'
    )`);
}

beforeRestart("a new explicit price confirmation creates a successor at the same quantity", async () => {
  const token = guest();
  const initial = confirmed(27_000_000);
  const saved = await request(carts, headers(token, "confirmed-original"), initial);
  assert.equal(saved.status, 200, JSON.stringify(saved));
  setPrice(280_000);

  const cartCount = sql("SELECT count(*) FROM cart");
  const claimCount = sql("SELECT count(*) FROM commerce_cart_access");
  for (const invalid of [
    initial,
    { ...confirmed(28_000_000), expected_quote: {
      ...confirmed(28_000_000).expected_quote,
      items: [{ ...confirmed(28_000_000).expected_quote.items[0], reference: "104271" }],
    } },
  ]) {
    const stale = await request(carts, headers(token, "stale-confirmation"), invalid);
    assert.equal(stale.status, 409);
    assert.equal(stale.body.error.code, "quote_changed");
  }
  assert.equal(sql("SELECT count(*) FROM cart"), cartCount);
  assert.equal(sql("SELECT count(*) FROM commerce_cart_access"), claimCount);
  const next = confirmed(28_000_000);
  const staleReplay = await request(carts, headers(token, "confirmed-original"), initial);
  assert.equal(staleReplay.status, 409);
  assert.equal(staleReplay.body.error.code, "quote_changed");
  const conflictingReplay = await request(carts, headers(token, "confirmed-original"), next);
  assert.equal(conflictingReplay.status, 409);
  assert.equal(conflictingReplay.body.error.code, "idempotency_conflict");
  const successor = await request(carts, headers(token, "confirmed-successor"), next);
  assert.equal(successor.status, 200, JSON.stringify(successor));
  assert.equal(successor.body.items_amount_minor, 28_000_000);
  assert.notEqual(successor.body.cart_id, saved.body.cart_id);
  assert.deepEqual(await request(carts, headers(token, "confirmed-successor"), next), successor);
  assert.equal((await request(`${carts}/${successor.body.cart_id}`, headers(guest(), "isolated-guest"))).status, 404);
});

async function duringWrite(sqlEvent, action, body) {
  sql(`CREATE FUNCTION commerce_test_fault() RETURNS trigger AS $$
    BEGIN ${body} RETURN NEW; END; $$ LANGUAGE plpgsql;
    CREATE TRIGGER commerce_test_fault ${sqlEvent} FOR EACH ROW EXECUTE FUNCTION commerce_test_fault()`);
  try {
    return await action();
  } finally {
    sql("DROP FUNCTION commerce_test_fault() CASCADE");
  }
}

beforeRestart("never confirms a native cart whose price changed during creation", async () => {
  const token = guest();
  const key = "native-price-race";
  const body = confirmed(28_000_000);
  const race = await duringWrite("BEFORE UPDATE OF metadata ON cart", () => request(carts, headers(token, key), body),
    `IF NEW.metadata->>'ferready_commerce_ready' = 'true' THEN
      UPDATE cart_line_item SET unit_price = 290000, raw_unit_price = jsonb_set(raw_unit_price, '{value}', '"290000"')
        WHERE cart_id = NEW.id;
    END IF;`);
  assert.equal(race.status, 409, JSON.stringify(race));
  assert.equal(race.body.error.code, "quote_changed");
  assert.equal(claim(token, key).native_cart_id, null);
  assert.deepEqual(await request(carts, headers(token, key), body), race);
});

beforeRestart("records faults before creation, before completion proof and after proof", async () => {
  const token = guest();
  const body = confirmed(28_000_000);
  const faults = [
    { key: "lost-before-native", event: "BEFORE INSERT ON cart",
      condition: "NEW.metadata ? 'ferready_commerce_claim'", ready: null },
    { key: "lost-before-proof", event: "BEFORE UPDATE OF metadata ON cart",
      condition: "NEW.metadata->>'ferready_commerce_ready' = 'true'", ready: false },
    { key: "lost-after-proof", event: "BEFORE UPDATE OF native_cart_id ON commerce_cart_access",
      condition: "NEW.native_cart_id IS NOT NULL", ready: true },
  ];
  const attempts = [];
  for (const { key, event, condition, ready } of faults) {
    const failure = await duringWrite(event, () => request(carts, headers(token, key), body),
      `IF ${condition} THEN RAISE EXCEPTION 'simulated interrupted cart write'; END IF;`);
    assert.equal(failure.status, 503, JSON.stringify(failure));
    const record = claim(token, key);
    assert.equal(record.native_cart_id, null);
    assert.match(record.recovery_token, /^[a-f0-9]{64}$/);
    const native = JSON.parse(sql(`SELECT coalesce(json_agg(json_build_object('id', id,
      'ready', coalesce(metadata->>'ferready_commerce_ready' = 'true', false))), '[]') FROM cart
      WHERE deleted_at IS NULL AND metadata->>'ferready_commerce_claim' = '${record.recovery_token}'`));
    assert.equal(native.length, ready === null ? 0 : 1);
    assert.equal(native[0]?.ready ?? null, ready);
    attempts.push({ key, ready, cartId: record.id, nativeId: native[0]?.id });
  }
  writeFileSync(process.env.COMMERCE_PILOT_RECOVERY_STATE, JSON.stringify({
    token, attempts, cartCount: sql("SELECT count(*) FROM cart"),
  }));
});

test("after Medusa restarts, only the completed native cart can be recovered", { skip: !restarted }, async () => {
  const { token, attempts, cartCount } = JSON.parse(readFileSync(process.env.COMMERCE_PILOT_RECOVERY_STATE, "utf8"));
  const body = confirmed(28_000_000);
  for (const { key, ready, cartId, nativeId } of attempts) {
    assert.equal((await request(`${carts}/${cartId}`, headers(guest(), key))).status, 404);
    assert.equal(claim(token, key).native_cart_id, null);
    const results = await Promise.all([
      request(carts, headers(token, key), body), request(carts, headers(token, key), body),
    ]);
    assert.deepEqual(results[0], results[1]);
    if (ready) {
      assert.equal(results[0].status, 200, JSON.stringify(results));
      assert.equal(results[0].body.cart_id, cartId);
      assert.equal(claim(token, key).native_cart_id, nativeId);
      assert.deepEqual(await request(`${carts}/${cartId}`, headers(token, key)), results[0]);
    } else {
      assert.equal(results[0].status, 409, JSON.stringify(results));
      assert.equal(results[0].body.error.code, "cart_unresolved");
      assert.equal(claim(token, key).native_cart_id, null);
    }
  }
  assert.equal(sql("SELECT count(*) FROM cart"), cartCount);
  assert.equal(sql(`SELECT (SELECT count(*) FROM payment_collection), (SELECT count(*) FROM payment),
    (SELECT count(*) FROM "order"), (SELECT count(*) FROM intake_order)`), "0|0|0|0");
});
