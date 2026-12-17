import assert from "node:assert/strict";

const origin = "http://localhost:8000";
const checkout = `${origin}/api/checkout/start`;
const cart = `${origin}/api/selection-cart`;
const request = (url, options) => fetch(url, { ...options, redirect: "error", signal: AbortSignal.timeout(15000) });

const enabled = await request(checkout);
assert.equal(enabled.status, 200);
assert.deepEqual(await enabled.json(), { enabled: true }, "Start the explicitly local preview first");

const selection = await request(cart);
assert.equal(selection.status, 200);
const cookie = selection.headers.get("set-cookie")?.split(";")[0];
assert.ok(cookie?.startsWith("ferready-selection="), "Expected a fresh guest session");
const initial = await selection.json();
assert.deepEqual(initial.items, []);
assert.equal(initial.checkout_allowed, false, "Existing selection contract stays unchanged");
const [slug] = initial.eligible_slugs;
assert.ok(slug);

const writeCart = (quantity) => request(cart, {
  method: "POST", headers: { origin, cookie, "Content-Type": "application/json" },
  body: JSON.stringify({ slug, quantity }),
});
const start = (headers, body) => request(checkout, { method: "POST", headers, body });

try {
  assert.ok(!(await start({ origin })).ok, "A guest cookie is required");
  assert.ok(!(await start({ origin: "https://other.example.test", cookie })).ok, "A foreign origin is rejected");
  assert.ok(!(await start({ origin, cookie })).ok, "An empty cart cannot start checkout");
  const added = await writeCart(2);
  assert.equal(added.status, 200);
  assert.equal((await added.json()).totals.total, 20000);
  assert.ok(!(await start({ origin, cookie, "Content-Type": "application/json" }, '{"total":1}')).ok,
    "The browser cannot override the total");

  const responses = await Promise.all([start({ origin, cookie }), start({ origin, cookie })]);
  for (const response of responses) {
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { mode: "preview", checkout_url: "/checkout/prueba", total: 20000, currency: "COP" });
  }
  const preview = await request(`${origin}/checkout/prueba`, { headers: { cookie } });
  assert.equal(preview.status, 200);
  assert.match(await preview.text(), /no se realiz[oó] ning[uú]n cobro/i);
  console.log("PASS: owned guest cart, COP 20,000, safe checkout preview and no payment.");
} finally {
  assert.equal((await writeCart(0)).status, 200, "Synthetic cart cleanup must succeed");
}
