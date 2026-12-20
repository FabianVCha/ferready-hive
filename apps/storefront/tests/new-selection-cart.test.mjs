import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";
import { startNewSelectionCart } from "../lib/new-selection-cart.ts";

const origin = "http://localhost:8000";
const path = "/api/selection-cart/new";
const previousToken = "a".repeat(64);
const options = { enabled: true, origin, readToken: async () => previousToken };
const request = ({ method = "POST", from = origin, body, query = "" } = {}) => new Request(`${origin}${path}${query}`, {
  method, headers: from ? { Origin: from } : {}, body,
});

test("starts a distinct guest cart with a new private cookie and no response data", async () => {
  const first = await startNewSelectionCart(request(), options);
  const second = await startNewSelectionCart(request(), options);
  assert.equal(first.status, 204);
  assert.equal(await first.text(), "");
  assert.equal(first.headers.get("cache-control"), "no-store");
  const cookie = first.headers.get("set-cookie");
  assert.match(cookie, /^ferready-selection=[a-f0-9]{64}; Path=\/; Max-Age=2592000; HttpOnly; SameSite=Lax$/);
  assert.ok(!cookie.includes(previousToken));
  assert.notEqual(second.headers.get("set-cookie"), cookie);
});

test("accepts an empty POST with a Node request body stream", async () => {
  const req = new Request(`${origin}${path}`, {
    method: "POST", headers: { Origin: origin, "Content-Length": "0" }, body: Readable.from([]), duplex: "half",
  });
  assert.notEqual(req.body, null);
  const response = await startNewSelectionCart(req, options);
  assert.equal(response.status, 204);
  assert.match(response.headers.get("set-cookie"), /^ferready-selection=[a-f0-9]{64};/);
});

test("rejects requests outside the empty same-origin POST contract without replacing the cookie", async () => {
  const neverRead = async () => { throw new Error("must not read the session"); };
  for (const [req, enabled, status] of [
    [request(), false, 404],
    [request({ method: "GET" }), true, 405],
    [request({ from: "https://other.example.test" }), true, 403],
    [request({ from: "" }), true, 403],
    [request({ query: "?cart_id=other" }), true, 400],
    [request({ body: '{"cart_id":"other"}' }), true, 400],
  ]) {
    const response = await startNewSelectionCart(req, { ...options, enabled, readToken: neverRead });
    assert.equal(response.status, status);
    assert.equal(response.headers.get("set-cookie"), null);
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
  for (const invalid of [undefined, "not-a-token"]) {
    const response = await startNewSelectionCart(request(), { ...options, readToken: async () => invalid });
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("set-cookie"), null);
  }
});
