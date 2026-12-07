import assert from "node:assert/strict";
import test from "node:test";
import { normalizeCommerceQuote } from "../lib/commerce-quote.ts";

const request = {
  region_id: "reg_CO",
  items: [{ variant_id: "variant_TOOL", quantity: 2 }, { variant_id: "variant_BITS", quantity: 1 }],
};
const channel = "sc_CO";
const response = {
  region_id: request.region_id,
  sales_channel_id: channel,
  currency_code: "cop",
  items_amount_minor: 821025,
  items: [
    { ...request.items[0], unit_amount_minor: 400500, line_amount_minor: 801000, is_tax_inclusive: true },
    { ...request.items[1], unit_amount_minor: 20025, line_amount_minor: 20025, is_tax_inclusive: false },
  ],
};

test("keeps COP hundredths and each line's tax treatment, without payable total or stock quantity", () => {
  assert.deepEqual(normalizeCommerceQuote(request, channel, 200, { ...response, total: 1, available_quantity: 5 }), {
    status: "quoted",
    itemsAmountMinor: 821025,
    items: [
      { variantId: "variant_TOOL", quantity: 2, unitAmountMinor: 400500, lineAmountMinor: 801000, taxInclusive: true },
      { variantId: "variant_BITS", quantity: 1, unitAmountMinor: 20025, lineAmountMinor: 20025, taxInclusive: false },
    ],
  });
});

test("rejects a mismatched quote and fails closed on ambiguous numbers", () => {
  const cases = [
    { ...response, currency_code: "usd" },
    { ...response, region_id: "reg_OTHER" },
    { ...response, sales_channel_id: "sc_other" },
    { ...response, items: [response.items[0]] },
    { ...response, items: [...response.items].reverse() },
    { ...response, items_amount_minor: 821026 },
    ...[
      { quantity: 3 },
      { unit_amount_minor: "400500" },
      { unit_amount_minor: 400500.5 },
      { line_amount_minor: -801000 },
      { line_amount_minor: 801001 },
      { line_amount_minor: Number.MAX_SAFE_INTEGER + 1 },
      { is_tax_inclusive: "false" },
    ].map(change => ({ ...response, items: [{ ...response.items[0], ...change }, response.items[1]] })),
  ];
  for (const candidate of cases) {
    assert.deepEqual(normalizeCommerceQuote(request, channel, 200, candidate), { status: "unavailable" });
  }
  assert.deepEqual(normalizeCommerceQuote(request, "", 200, response), { status: "unavailable" });
});

test("returns only recognized, correlated line conflicts and never forwards server messages", () => {
  for (const issue of ["variant_unavailable", "price_unavailable", "stock_unavailable"]) {
    const body = { error: { code: issue, variant_id: "variant_TOOL", message: "Not shopper copy." } };
    assert.deepEqual(normalizeCommerceQuote(request, channel, 409, body), {
      status: "line_unavailable", issue, variantId: "variant_TOOL",
    });
    for (const status of [400, 403, 503]) {
      assert.deepEqual(normalizeCommerceQuote(request, channel, status, body), { status: "unavailable" });
    }
  }
  assert.deepEqual(normalizeCommerceQuote(request, channel, 409, {
    error: { code: "stock_unavailable", variant_id: "variant_OTHER" },
  }), { status: "unavailable" });
});

test("rejects responses bound to unmapped IDs or an invalid selection", () => {
  const stockError = { error: { code: "stock_unavailable", variant_id: "variant_TOOL" } };
  for (const invalidRequest of [
    { ...request, region_id: "CO" },
    { ...request, items: [{ variant_id: "tool-slug", quantity: 1 }] },
    { ...request, items: [request.items[0], request.items[0]] },
    { ...request, items: [{ ...request.items[0], quantity: 101 }] },
  ]) {
    assert.deepEqual(normalizeCommerceQuote(invalidRequest, channel, 409, stockError), { status: "unavailable" });
  }
});

test("reference mode requires echoed references and distinct canonical variants", () => {
  const hashed = { ...request, items: [{ reference: "104412", quantity: 2 }, { reference: "104271", quantity: 1 }] };
  const items = response.items.map((item, index) => ({ ...item, reference: hashed.items[index].reference }));
  const match = normalizeCommerceQuote(hashed, channel, 200, { ...response, items });
  assert.equal(match.status, "quoted");
  assert.equal(match.items[0].reference, "104412");
  assert.equal(match.items[0].variantId, "variant_TOOL");
  for (const wrong of [
    response.items,
    [items[1], items[0]],
    [items[0], { ...items[1], reference: "100000" }],
    [items[0], { ...items[1], variant_id: items[0].variant_id }],
    [items[0], { ...items[1], variant_id: "sku" }],
  ]) assert.deepEqual(normalizeCommerceQuote(hashed, channel, 200, { ...response, items: wrong }), { status: "unavailable" });
  for (const code of ["reference_unavailable", "price_unavailable", "stock_unavailable"]) {
    assert.deepEqual(normalizeCommerceQuote(hashed, channel, 409, { error: { code, reference: "104412" } }),
      { status: "line_unavailable", reference: "104412", issue: code });
    assert.deepEqual(normalizeCommerceQuote(hashed, channel, 409, { error: { code, variant_id: "variant_TOOL" } }),
      { status: "unavailable" });
  }
});

test("a whole-quote stock error can be shown for one reference without inventing stock", () => {
  const requested = { region_id: "reg_CO", items: [{ reference: "104412", quantity: 21 }] };
  const stock = { code: "stock_unavailable", message: "The selected quantities are unavailable." };
  assert.deepEqual(normalizeCommerceQuote(requested, channel, 409, { error: stock }),
    { status: "line_unavailable", reference: "104412", issue: "stock_unavailable" });
  assert.deepEqual(normalizeCommerceQuote(requested, channel, 409, { error: { ...stock, reference: "104271" } }),
    { status: "unavailable" });
  assert.deepEqual(normalizeCommerceQuote({ ...requested, items: [...requested.items, { reference: "104271", quantity: 1 }] },
    channel, 409, { error: stock }), { status: "unavailable" });
});
