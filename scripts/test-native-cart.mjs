import assert from "node:assert/strict";
import { randomBytes, createHash } from "node:crypto";
import { execFileSync } from "node:child_process";

// Uses fresh sessions and synthetic legacy rows only. Never accepts remote URLs.
const origin = process.env.CART_ORIGIN ?? "http://localhost:8000";
assert.ok(["localhost", "127.0.0.1"].includes(new URL(origin).hostname));
assert.equal(new URL(origin).protocol, "http:");
const backend = "http://127.0.0.1:9000/selection-cart";
const token = randomBytes(32).toString("hex");
const hash = createHash("sha256").update(token).digest("hex");
const legacyId = `probe_${randomBytes(12).toString("hex")}`;
const historical = "historical-native-cart-probe";
const quote = (value) => `'${value.replaceAll("'", "''")}'`;
const sql = (query) => execFileSync("docker", ["exec", "-i", "hive-web-db", "sh", "-c",
  'exec psql -U "$POSTGRES_USER" -d ferready_hive -At -v ON_ERROR_STOP=1'], { input: query, encoding: "utf8" }).trim();
const fingerprint = () => createHash("sha256").update(sql(`
  SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.id)::text,'[]') FROM cart_session t WHERE session_hash=${quote(hash)};
  SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.id)::text,'[]') FROM cart t WHERE id IN (SELECT cart_id FROM cart_session WHERE session_hash=${quote(hash)});
  SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.id)::text,'[]') FROM cart_line_item t WHERE cart_id IN (SELECT cart_id FROM cart_session WHERE session_hash=${quote(hash)});
  SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.id)::text,'[]') FROM selection_line t WHERE session_hash=${quote(hash)};
`)).digest("hex");
const request = (body, session = token) => fetch(backend, {
  method: body ? "POST" : "GET", headers: { "x-selection-token": session, "content-type": "application/json" },
  ...(body ? { body: JSON.stringify(body) } : {}),
});
const read = async () => { const response = await request(); assert.equal(response.status, 200); return response.json(); };
const update = async (slug, quantity) => {
  const response = await request({ slug, quantity }); assert.equal(response.status, 200); return response.json();
};
let slug;
try {
  const initial = await read();
  assert.equal(initial.mode, "commerce");
  assert.equal(initial.eligible_slugs.length, 14);
  assert.equal(initial.checkout_allowed, false);
  slug = initial.eligible_slugs[0];
  assert.equal(initial.prices[slug], 10_000);
  const productId = sql(`SELECT id FROM product WHERE handle=${quote(slug)} AND deleted_at IS NULL;`);
  assert.match(productId, /^prod_[A-Za-z0-9]+$/);
  sql(`INSERT INTO selection_line (id,session_hash,product_id,slug,quantity) VALUES
    (${quote(legacyId)},${quote(hash)},${quote(productId)},${quote(slug)},2),
    (${quote(legacyId + "_historical")},${quote(hash)},${quote(productId)},${quote(historical)},4);`);
  const migrated = await read();
  assert.equal(migrated.items.length, 2);
  assert.equal(migrated.totals.total, 20_000);
  assert.equal((await read()).items.length, 2);
  assert.equal((await update(historical, 2)).items.find((item) => item.slug === historical).unit_price, null);
  const pendingHash = fingerprint();
  assert.equal((await request({ slug: historical, quantity: 3 })).status, 404);
  assert.equal(fingerprint(), pendingHash);
  await update(historical, 0);
  await update(slug, 0);
  assert.deepEqual((await read()).items, [], "removed legacy line must not resurrect");
  await Promise.all([update(slug, 3), update(slug, 3)]);
  const cart = await read();
  assert.equal(cart.items.length, 1);
  assert.equal(cart.items[0].quantity, 3);
  assert.equal(cart.totals.total, 30_000);
  assert.equal((await update(slug, 20)).totals.total, 200_000);
  await update(slug, 3);
  const before = fingerprint();
  for (const body of [
    ...[-1, 21, 1.5, "1", null].map((quantity) => ({ slug, quantity })),
    { slug, quantity: 1, price: 1 }, { slug, quantity: 1, unit_price: 1 }, { slug, quantity: 1, cart_id: "other" },
  ]) {
    const rejected = await request(body);
    assert.equal(rejected.status, 400);
    assert.deepEqual(await rejected.json(), { message: "Expected product slug and quantity from 0 to 20" });
    assert.equal(fingerprint(), before, "rejected input changed persisted cart/session/line/legacy data");
  }
  assert.equal((await request({ slug: "not-approved", quantity: 1 })).status, 404);
  assert.equal(fingerprint(), before, "rejected requests must not change the persisted cart");
  assert.equal((await request(undefined, "bad")).status, 401);
  const other = await request(undefined, randomBytes(32).toString("hex"));
  assert.deepEqual((await other.json()).items, []);
  const boundPublic = await fetch(`${origin}/api/selection-cart`, { headers: { cookie: `ferready-selection=${token}` } });
  const publicText = await boundPublic.text();
  assert.equal(boundPublic.status, 200);
  assert.ok(!publicText.includes(token) && !publicText.includes("cart_"), "public response must not disclose cart identity or token");
  const publicRead = await fetch(`${origin}/api/selection-cart`);
  assert.equal(publicRead.status, 200);
  const cookie = publicRead.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);
  assert.match(publicRead.headers.get("set-cookie"), /HttpOnly/i);
  const proxyMutation = (requestOrigin) => fetch(`${origin}/api/selection-cart`, {
    method: "POST", headers: { cookie, origin: requestOrigin, "content-type": "application/json" }, body: JSON.stringify({ slug, quantity: 1 }),
  });
  assert.equal((await proxyMutation("https://wrong.example.test")).status, 403);
  const added = await proxyMutation(origin); assert.equal(added.status, 200);
  assert.equal((await added.json()).totals.total, 10_000);
  const removed = await fetch(`${origin}/api/selection-cart`, {
    method: "POST", headers: { cookie, origin, "content-type": "application/json" }, body: JSON.stringify({ slug, quantity: 0 }),
  });
  assert.equal(removed.status, 200);
  assert.deepEqual((await removed.json()).items, []);
  console.log("PASS: native COP pricing, one-time legacy migration, absolute concurrent retries, reload, isolation, rejection integrity, proxy Origin/cookie and removal; no payment.");
} finally {
  if (slug) { await update(slug, 0); await update(historical, 0); }
  sql(`DELETE FROM selection_line WHERE id IN (${quote(legacyId)},${quote(legacyId + "_historical")}) AND session_hash=${quote(hash)};`);
}
