import assert from "node:assert/strict";

// Run only against a local production build backed by a disposable Medusa database.
const listener = process.env.CART_PROBE_LISTENER ?? "http://127.0.0.1:18750";
const publicOrigin = "https://storefront.example.test";
assert.equal(new URL(listener).hostname, "127.0.0.1");
const url = new URL("/api/selection-cart", listener);
const forwarded = {
  host: "storefront.example.test",
  "x-forwarded-host": "storefront.example.test",
  "x-forwarded-proto": "https",
};
let cookie = "";
const read = (session = cookie) => fetch(url, {
  headers: { ...forwarded, ...(session ? { cookie: session } : {}) },
  redirect: "error",
});
const opening = await read();
assert.equal(opening.status, 200);
const cart = await opening.json();
assert.equal(cart.checkout_allowed, false);
assert.equal(cart.eligible_slugs.length, 14);
assert.deepEqual(cart.items, []);
const sessionCookie = opening.headers.get("set-cookie");
assert.match(sessionCookie, /;\s*HttpOnly/i);
assert.match(sessionCookie, /;\s*Secure/i);
cookie = sessionCookie.split(";")[0];
const slug = cart.eligible_slugs[0];

const update = (quantity, origin = publicOrigin, overrides = {}) => fetch(url, {
  method: "POST",
  headers: {
    ...forwarded,
    ...overrides,
    cookie,
    ...(origin ? { origin } : {}),
    "content-type": "application/json",
  },
  body: JSON.stringify({ slug, quantity }),
  redirect: "error",
});

assert.equal((await update(1)).status, 200, "public origin must reach Medusa");
assert.equal((await update(2)).status, 200);
assert.equal((await update(2)).status, 200);
assert.equal((await update(21)).status, 400);
assert.equal((await update(3, null)).status, 403);
assert.equal((await update(3, `https://localhost:${url.port}`)).status, 403);
assert.equal((await update(3, "https://other.example.test", {
  host: "other.example.test",
  "x-forwarded-host": "other.example.test",
})).status, 403);
assert.deepEqual((await (await read()).json()).items, [{ slug, quantity: 2 }]);
assert.deepEqual((await (await read("")).json()).items, []);
assert.equal((await update(0)).status, 200);
assert.deepEqual((await (await read()).json()).items, []);
console.log("PASS: proxied checkout-disabled selection cart, origin enforcement, persistence, retry, isolation and removal.");
