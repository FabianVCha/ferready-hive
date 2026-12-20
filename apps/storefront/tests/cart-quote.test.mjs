import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";
import { cartMatchesQuoteSnapshot } from "../lib/cart-quote.ts";
import { parsePendingPilotAttempt, parsePilotQuantity } from "../lib/commerce-pilot.ts";

const source = await readFile(new URL("../lib/cart-quote.server.ts", import.meta.url), "utf8");
// The application enforces `server-only` in the Next build. Isolate its transport for Node tests.
const compiled = ts.transpileModule(source.replace('import "server-only";', "").replace(
  '"./commerce-quote.ts"', JSON.stringify(new URL("../lib/commerce-quote.ts", import.meta.url)),
), { compilerOptions: { module: ts.ModuleKind.ESNext } }).outputText;
const { cartQuoteConfig, nativeGuestCart, prepareCartQuote, quotePreparedCart, quotePriceRevision, quoteSavedCart } =
  await import(`data:text/javascript,${encodeURIComponent(compiled)}`);

const env = {
  FERREADY_COMMERCE_QUOTE_ENABLED: "1",
  FERREADY_COMMERCE_REGION_ID: "reg_CO",
  FERREADY_COMMERCE_SALES_CHANNEL_ID: "sc_CO",
  MEDUSA_BACKEND_URL: "http://127.0.0.1:9000/",
  MEDUSA_PUBLISHABLE_KEY: "fixture-key",
};
const config = cartQuoteConfig(env);

test("the paid production selection cart takes precedence over the commercial quote pilot", () => {
  assert.equal(cartQuoteConfig({ ...env, NODE_ENV: "production", FERREADY_CHECKOUT_MODE: "mercadopago" }), null);
  assert.ok(cartQuoteConfig({ ...env, NODE_ENV: "production", FERREADY_CHECKOUT_MODE: "off" }));
});
const cart = [{ slug: "approved-tool", quantity: 2 }];
const references = new Map([["approved-tool", "104412"]]);
const upstream = {
  currency_code: "cop", region_id: "reg_CO", sales_channel_id: "sc_CO", items_amount_minor: 740002,
  items: [{ reference: "104412", variant_id: "variant_TOOL", quantity: 2, unit_amount_minor: 370001, line_amount_minor: 740002, is_tax_inclusive: true }],
};

test("config requires opt in, scoped server credentials, region, and a clean origin", () => {
  assert.ok(config);
  for (const key of Object.keys(env)) assert.equal(cartQuoteConfig({ ...env, [key]: "" }), null);
  for (const url of ["https://example.test/store", "https://user:pass@example.test", "http://example.test/#hash", "ftp://local/"]) {
    assert.equal(cartQuoteConfig({ ...env, MEDUSA_BACKEND_URL: url }), null);
  }
  assert.equal(cartQuoteConfig({ ...env, MEDUSA_PUBLISHABLE_KEY: "", NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: "public" }), null);
});

test("disabled, empty, oversize, duplicated or unknown carts do not call Medusa", async () => {
  let requests = 0;
  const fetcher = async () => { requests++; throw new Error("Unexpected call"); };
  for (const [settings, items] of [
    [null, cart], [config, []], [config, [{ slug: "missing", quantity: 1 }]], [config, [...cart, ...cart]],
    [config, Array.from({ length: 21 }, (_, i) => ({ slug: `item-${i}`, quantity: 1 }))],
    [config, [{ ...cart[0], quantity: 21 }]],
  ]) assert.deepEqual(await quoteSavedCart(settings, items, references, { fetcher }), { status: "unavailable" });
  assert.equal(requests, 0);
});

test("sends only server-derived approved references and returns only display-safe quote fields", async () => {
  const result = await quoteSavedCart(config, [{ ...cart[0], reference: "000", price: 1 }], references, {
    fetcher: async (url, options) => {
      assert.equal(url, "http://127.0.0.1:9000/store/commerce/quote");
      assert.deepEqual(JSON.parse(options.body), { region_id: "reg_CO", items: [{ reference: "104412", quantity: 2 }] });
      assert.deepEqual(options.headers, { "Content-Type": "application/json", "x-publishable-api-key": "fixture-key" });
      assert.equal(options.cache, "no-store");
      assert.equal(options.redirect, "error");
      return Response.json({ ...upstream, provider_url: "https://example.test" });
    },
  });
  assert.deepEqual(result, { status: "quoted", itemsAmountMinor: 740002, items: [
    { slug: "approved-tool", quantity: 2, taxInclusive: true, unitAmountMinor: 370001, lineAmountMinor: 740002 },
  ] });
});

test("bounds upstream body and time; conflicts correlate only to an approved reference", async () => {
  for (const response of [
    Response.json({ ...upstream, sales_channel_id: "sc_OTHER" }),
    Response.json({ ...upstream, note: "x".repeat(32_768) }),
    new Response("not-json"),
    Response.json({ error: { code: "stock_unavailable", reference: "99999" } }, { status: 409 }),
  ]) assert.deepEqual(await quoteSavedCart(config, cart, references, { fetcher: async () => response }), { status: "unavailable" });
  const controller = new AbortController();
  // A referenced timer keeps Node 22's test process alive while the stream is idle.
  const timer = setTimeout(() => controller.abort(), 20);
  try {
    const timeout = await quoteSavedCart(config, cart, references, {
      signal: controller.signal,
      fetcher: async () => new Response(new ReadableStream({ start() {} })),
    });
    assert.deepEqual(timeout, { status: "unavailable" });
  } finally {
    clearTimeout(timer);
  }
  const conflict = await quoteSavedCart(config, cart, references, {
    fetcher: async () => Response.json({ error: { code: "stock_unavailable", reference: "104412" } }, { status: 409 }),
  });
  assert.deepEqual(conflict, { status: "line_unavailable", slug: "approved-tool", issue: "stock_unavailable" });
});

test("selected quantities must match the exact cart snapshot, independent of row order", () => {
  const two = [...cart, { slug: "approved-bits", quantity: 1 }];
  assert.equal(cartMatchesQuoteSnapshot(two, [...two].reverse()), true);
  for (const stale of [undefined, [], cart, [...cart, ...cart], [{ ...cart[0], quantity: 3 }, two[1]]]) {
    assert.equal(cartMatchesQuoteSnapshot(two, stale), false);
  }
  assert.equal(cartMatchesQuoteSnapshot([], []), false);
});

test("native cart retries reuse the same derived guest and key after an unresolved response", async () => {
  const owner = "c".repeat(64);
  const selection = prepareCartQuote(config, cart, references);
  const cartId = "gc_f64d518d-43a3-4af1-94ea-7313bf62415d";
  const attempts = [];
  const fetcher = async (url, options) => {
    assert.equal(url, "http://127.0.0.1:9000/store/commerce/carts");
    attempts.push(options.headers);
    assert.deepEqual(JSON.parse(options.body), selection.request);
    return attempts.length === 1
      ? Response.json({ error: { code: "cart_unresolved" } }, { status: 409 })
      : Response.json({ ...upstream, cart_id: cartId });
  };
  assert.deepEqual(await nativeGuestCart(config, selection, owner, { mode: "create" }, { fetcher }), { state: "unresolved" });
  const saved = await nativeGuestCart(config, selection, owner, { mode: "create" }, { fetcher });
  assert.equal(saved.cartId, cartId);
  assert.equal(saved.state, "saved");
  assert.equal(saved.quote.status, "quoted");
  assert.deepEqual(attempts[0], attempts[1]);
  assert.match(attempts[0]["Idempotency-Key"], /^[a-f0-9]{64}$/);
  assert.match(attempts[0]["x-commerce-guest-token"], /^[a-f0-9]{64}$/);
  assert.notEqual(attempts[0]["x-commerce-guest-token"], owner);
  assert.notEqual(prepareCartQuote(config, [{ ...cart[0], quantity: 3 }], references).revision, selection.revision);
  const otherOwner = await nativeGuestCart(config, selection, "d".repeat(64), { mode: "create" }, { fetcher });
  assert.equal(otherOwner.state, "saved");
  assert.notEqual(attempts[1]["Idempotency-Key"], attempts[2]["Idempotency-Key"]);
});

test("owned cart reads require exact ID, owned token, ordered references and current quantities", async () => {
  const owner = "a".repeat(64);
  const cartId = "gc_f64d518d-43a3-4af1-94ea-7313bf62415d";
  const selection = prepareCartQuote(config, cart, references);
  const read = response => nativeGuestCart(config, selection, owner, { mode: "read", cartId }, {
    fetcher: async (url, options) => {
      assert.ok(url.endsWith(`/store/commerce/carts/${cartId}`));
      assert.equal(options.method, "GET");
      assert.match(options.headers["x-commerce-guest-token"], /^[a-f0-9]{64}$/);
      assert.equal(options.headers["Idempotency-Key"], undefined);
      return response;
    },
  });
  assert.equal((await read(Response.json({ ...upstream, cart_id: cartId }))).state, "saved");
  assert.equal((await read(Response.json({ ...upstream, cart_id: "gc_e64d518d-43a3-4af1-94ea-7313bf62415d" }))).state, "unavailable");
  assert.equal((await read(Response.json({ ...upstream, cart_id: cartId, items: [] }))).state, "changed");
  assert.equal((await read(Response.json({ error: { code: "cart_changed" } }, { status: 409 }))).state, "changed");
  assert.equal((await read(Response.json({ error: { code: "cart_not_found" } }, { status: 404 }))).state, "unavailable");
});

test("pilot sends quantity 21 for an authoritative stock check, while the saved selection cap remains twenty", async () => {
  assert.deepEqual(["1", "20", "21", "100"].map(parsePilotQuantity), [1, 20, 21, 100]);
  assert.ok([null, "", "00", "01", "101", "1.5", "1e1", "-1"].every(value => parsePilotQuantity(value) === null));
  const selection = prepareCartQuote(config, [{ ...cart[0], quantity: 21 }], references);
  const result = await quotePreparedCart(config, selection, {
    fetcher: async (_url, options) => {
      assert.deepEqual(JSON.parse(options.body).items, [{ reference: "104412", quantity: 21 }]);
      return Response.json({ error: { code: "stock_unavailable" } }, { status: 409 });
    },
  });
  assert.deepEqual(result, { status: "line_unavailable", slug: "approved-tool", issue: "stock_unavailable" });
});

test("confirmation revision binds the guest, selection, prices and tax treatment", () => {
  const owner = "a".repeat(64);
  const selection = prepareCartQuote(config, cart, references).revision;
  const quote = { status: "quoted", itemsAmountMinor: 740002,
    items: [{ ...cart[0], unitAmountMinor: 370001, lineAmountMinor: 740002, taxInclusive: true }] };
  const revision = quotePriceRevision(owner, selection, quote);
  assert.equal(quotePriceRevision(owner, selection, quote), revision);
  assert.notEqual(quotePriceRevision("b".repeat(64), selection, quote), revision);
  assert.notEqual(quotePriceRevision(owner, "different-selection", quote), revision);
  assert.notEqual(quotePriceRevision(owner, selection, { ...quote, itemsAmountMinor: 740004,
    items: [{ ...quote.items[0], unitAmountMinor: 370002, lineAmountMinor: 740004 }] }), revision);
  assert.notEqual(quotePriceRevision(owner, selection, { ...quote,
    items: [{ ...quote.items[0], taxInclusive: false }] }), revision);
});

test("pilot creates bind expected money to the same confirmation across retries and only rekey when the price is reconfirmed", async () => {
  const owner = "a".repeat(64);
  const selection = prepareCartQuote(config, cart, references);
  const quote = await quotePreparedCart(config, selection, { fetcher: async () => Response.json(upstream) });
  const repriced = { ...quote, itemsAmountMinor: 800000,
    items: [{ ...quote.items[0], unitAmountMinor: 400000, lineAmountMinor: 800000 }] };
  const seen = [];
  const create = async (guest, operation, code) => nativeGuestCart(config, selection, guest, operation, {
    fetcher: async (_url, options) => {
      seen.push({ key: options.headers["Idempotency-Key"], body: JSON.parse(options.body) });
      return Response.json({ error: { code } }, { status: 409 });
    },
  });
  const first = { mode: "create", confirmedQuote: quote };
  assert.deepEqual(await create(owner, first, "cart_unresolved"), { state: "unresolved" });
  assert.deepEqual(await create(owner, first, "quote_changed"), { state: "changed", conflict: "quote_changed" });
  assert.deepEqual(await create(owner, { mode: "create", confirmedQuote: repriced }, "cart_unresolved"), { state: "unresolved" });
  assert.deepEqual(await create("b".repeat(64), first, "cart_reconciliation_required"),
    { state: "unavailable", conflict: "recovery_required" });
  await create(owner, { mode: "create" }, "cart_unresolved");
  assert.deepEqual(seen[0], seen[1]);
  assert.deepEqual(seen[0].body, {
    ...selection.request,
    expected_quote: { items_amount_minor: 740002,
      items: [{ reference: "104412", quantity: 2, unit_amount_minor: 370001, is_tax_inclusive: true }] },
  });
  assert.equal(seen[2].body.expected_quote.items[0].unit_amount_minor, 400000);
  assert.notEqual(seen[0].key, seen[2].key);
  assert.notEqual(seen[0].key, seen[3].key);
  assert.notEqual(seen[0].key, seen[4].key);
  assert.deepEqual(seen[4].body, selection.request);
});

test("browser recovery restores only an original opaque confirmation and quantity", () => {
  const original = { quantity: 20, revision: "f".repeat(64), manual: true };
  assert.deepEqual(parsePendingPilotAttempt(JSON.stringify({ ...original, price: 1, cartId: "test" })), original);
  for (const invalid of [null, "{broken", JSON.stringify({ quantity: 101, revision: original.revision }),
    JSON.stringify({ ...original, revision: "not-a-revision" })]) assert.equal(parsePendingPilotAttempt(invalid), null);
});
