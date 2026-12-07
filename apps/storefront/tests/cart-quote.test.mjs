import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";
import { cartMatchesQuoteSnapshot } from "../lib/cart-quote.ts";

const source = await readFile(new URL("../lib/cart-quote.server.ts", import.meta.url), "utf8");
// The application enforces `server-only` in the Next build. Isolate its transport for Node tests.
const compiled = ts.transpileModule(source.replace('import "server-only";', "").replace(
  '"./commerce-quote.ts"', JSON.stringify(new URL("../lib/commerce-quote.ts", import.meta.url)),
), { compilerOptions: { module: ts.ModuleKind.ESNext } }).outputText;
const { cartQuoteConfig, quoteSavedCart } = await import(`data:text/javascript,${encodeURIComponent(compiled)}`);

const env = {
  FERREADY_COMMERCE_QUOTE_ENABLED: "1",
  FERREADY_COMMERCE_REGION_ID: "reg_CO",
  FERREADY_COMMERCE_SALES_CHANNEL_ID: "sc_CO",
  MEDUSA_BACKEND_URL: "http://127.0.0.1:9000/",
  MEDUSA_PUBLISHABLE_KEY: "fixture-key",
};
const config = cartQuoteConfig(env);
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
