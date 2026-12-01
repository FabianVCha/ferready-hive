import { before, test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";

const base = process.env.ORDER_TEST_URL;
const fixtures = JSON.parse(process.env.ORDER_TEST_FIXTURES ?? "{}");
const disabled = process.env.ORDER_TEST_DISABLED === "1";
const template = JSON.parse(await readFile(new URL("./fixtures/order-created-v1.json", import.meta.url)));
const orders = "/admin/received-orders";
const webhook = "/webhooks/orders/v1";
const token = {};
const testCase = (name, fn) => test(name, { skip: disabled }, fn);
const event = (key = randomUUID()) => {
  const value = structuredClone(template);
  value.event_id = `event-${key}`;
  value.order.external_id = `ext-${key}`;
  value.order.number = `number-${key}`;
  return value;
};

async function api(path, { method = "GET", body, headers } = {}) {
  const response = await fetch(new URL(path, base), {
    method, headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}
const as = (role) => ({ authorization: `Bearer ${token[role]}` });
const receive = (body, scope = "a", secret = process.env[`ORDER_TEST_SECRET_${scope.toUpperCase()}`]) =>
  api(webhook, { method: "POST", body, headers: { authorization: `Bearer ${secret}`, "x-order-source": `fixture-${scope}` } });
const read = (id, role = "operator") => api(`${orders}/${id}`, { headers: as(role) });
const patch = (id, body, role = "operator") => api(`${orders}/${id}`, { method: "PATCH", headers: as(role), body });
const list = (query, role = "operator") => api(`${orders}?${new URLSearchParams(query)}`, { headers: as(role) });
function status(response, expected) {
  // Never print a response that may contain contact data.
  assert.equal(response.status, expected, response.body?.error?.code);
}

before(async () => {
  for (const role of ["operator", "reader", "other", "ungranted"]) {
    const response = await api("/auth/user/emailpass", {
      method: "POST", body: { email: `${role}@example.test`, password: process.env.ORDER_TEST_PASSWORD },
    });
    status(response, 200);
    token[role] = response.body.token;
  }
});

testCase("authenticated webhook persists order and lines; equivalent replay returns the same order", async () => {
  const input = event("durable-replay");
  const first = await receive(input);
  status(first, 201);
  assert.match(first.body.request_id, /^[a-f0-9-]{36}$/);
  assert.equal(first.body.replayed, false);
  const id = first.body.order.id;
  const result = await read(id);
  status(result, 200);
  assert.equal(result.body.order.items.length, 1);
  assert.equal(result.body.order.items[0].total, 23000);
  assert.equal(result.body.order.address.postal_code, "00100");
  assert.equal(result.body.order.buyer.name, template.order.buyer.name);
  assert.equal(result.body.order.external_id, input.order.external_id);
  assert.equal(result.body.order.event_id, input.event_id);
  assert.equal(result.body.order.payment_status, "pending");
  const replay = await receive({ order: input.order, type: input.type, event_id: "redelivery-event" });
  status(replay, 200);
  assert.equal(replay.body.order.id, id);
  assert.equal(replay.body.replayed, true);
  const listing = await list({
    number: input.order.number, source: "fixture-a", project_id: "ferready-hive",
    payment_status: "pending", logistics_status: "pending", status: "received",
    created_from: "2000-01-01T00:00:00Z", limit: "1", offset: "0",
  });
  status(listing, 200);
  assert.equal(listing.body.count, 1);
  assert.equal(listing.body.orders[0].id, id);
  assert.equal(listing.body.orders[0].recipient, undefined);
  const emptyPage = await list({ number: input.order.number, limit: "1", offset: "1" });
  assert.equal(emptyPage.body.count, 1);
  assert.deepEqual(emptyPage.body.orders, []);
});

testCase("authentication precedes parsing; body limit applies even without Content-Length", async () => {
  const bad = await receive("{unparseable", "a", "invalid-secret");
  status(bad, 401);
  assert.ok(bad.body.request_id);
  status(await receive(event(), "b", process.env.ORDER_TEST_SECRET_A), 401);
  status(await receive("{unparseable"), 400);
  status(await receive(" ".repeat(70_000)), 413);
  const chunked = await fetch(new URL(webhook, base), {
    method: "POST", duplex: "half",
    headers: { ...{ authorization: `Bearer ${process.env.ORDER_TEST_SECRET_A}`, "x-order-source": "fixture-a" }, "content-type": "application/json" },
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(40_000));
        controller.enqueue(new Uint8Array(40_000));
        controller.close();
      },
    }),
  });
  assert.equal(chunked.status, 413);
});

testCase("malformed orders, injected scope, and invalid money are rejected", async () => {
  const invalid = [
    (o) => delete o.recipient.phone,
    (o) => { o.items = []; },
    (o) => { o.items[0].quantity = 0; },
    (o) => { o.items[0].quantity = 1.5; },
    (o) => { o.items[0].unit_price = 1.5; },
    (o) => { o.items[0].total--; },
    (o) => { o.items[0].currency = "USD"; },
    (o) => { o.tax = -1; },
    (o) => { o.total++; },
    (o) => { o.discount = 0; },
    (o) => { o.amount_due = o.total + 1; },
    (o) => { o.payment_status = "paid"; },
    (o) => { o.currency = "XXX"; },
    (o) => { o.project_id = "untrusted"; },
    (o) => { o.tenant_id = "untrusted"; },
    (o) => { o.recipient.card_number = "test-only"; },
  ];
  for (const modify of invalid) {
    const input = event();
    modify(input.order);
    status(await receive(input), 422);
    assert.equal((await list({ number: input.order.number })).body.count, 0);
  }
});

testCase("identity conflicts do not overwrite snapshots and number uniqueness is scoped", async () => {
  const input = event();
  const created = await receive(input);
  status(created, 201);
  input.order.address.address_1 = "Changed fictional address";
  status(await receive(input), 409);
  assert.equal((await read(created.body.order.id)).body.order.address.address_1, template.order.address.address_1);
  const collision = event();
  collision.order.number = input.order.number;
  status(await receive(collision), 409);
  status(await receive(collision, "b"), 201);
});

testCase("concurrent delivery creates only one header and one set of lines", async () => {
  for (let round = 0; round < 8; round++) {
    const input = event();
    const scope = round % 2 === 0 ? "a" : "b";
    const role = scope === "a" ? "operator" : "other";
    const responses = await Promise.all(Array.from({ length: 4 }, () => receive(input, scope)));
    assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 200, 200, 201]);
    const ids = new Set(responses.map(({ body }) => body.order.id));
    assert.equal(ids.size, 1);
    assert.equal((await list({ number: input.order.number }, role)).body.count, 1);
    assert.equal((await read(responses[0].body.order.id, role)).body.order.items.length, 1);
  }
});

testCase("database failure on the second line rolls back the order and releases its idempotency key", async () => {
  const input = event();
  const line = { ...input.order.items[0], sku: "FIXTURE-DB-REJECT" };
  input.order.items.push(line);
  input.order.subtotal *= 2;
  input.order.discount *= 2;
  input.order.total += line.total;
  input.order.amount_due = input.order.total;
  const failed = await receive(input);
  status(failed, 500);
  assert.ok(failed.body.request_id);
  assert.equal((await list({ number: input.order.number })).body.count, 0);
  line.sku = "FIXTURE-DB-ACCEPT";
  const recovered = await receive(input);
  status(recovered, 201);
  assert.equal((await read(recovered.body.order.id)).body.order.items.length, 2);
});

testCase("channel isolation, permission grants, and contact redaction apply to reads and writes", async () => {
  const input = event();
  const created = await receive(input, "b");
  status(created, 201);
  const id = created.body.order.id;
  status(await api(orders), 401);
  status(await read(id, "ungranted"), 403);
  status(await list({}, "ungranted"), 403);
  status(await read(id, "other"), 200);
  status(await read(id), 404);
  status(await patch(id, { internal_notes: "Fixture" }), 404);
  assert.equal((await list({ number: input.order.number })).body.count, 0);
  assert.equal((await list({ sales_channel_id: fixtures.b })).body.count, 0);
  const own = await receive(event());
  status(own, 201);
  const ownId = own.body.order.id;
  status(await patch(ownId, { internal_notes: "Private test note" }), 200);
  const reader = await read(ownId, "reader");
  status(reader, 200);
  for (const field of ["recipient", "buyer", "address", "internal_notes", "delivery_issue", "tracking_number"]) {
    assert.equal(reader.body.order[field], undefined);
  }
  status(await patch(ownId, { internal_notes: "Not allowed" }, "reader"), 403);
  assert.equal((await read(ownId)).body.order.internal_notes, "Private test note");
});

testCase("native product changes do not modify the captured product and price", async () => {
  const input = event();
  input.order.items[0].product_id = fixtures.product;
  status(await receive(input, "b"), 422);
  const created = await receive(input);
  status(created, 201);
  const update = await api(`/admin/products/${fixtures.product}`, {
    method: "POST", headers: as("operator"), body: { title: "Updated fixture title" },
  });
  status(update, 200);
  const item = (await read(created.body.order.id)).body.order.items[0];
  assert.equal(item.product_id, fixtures.product);
  assert.equal(item.name, template.order.items[0].name);
  assert.equal(item.variant, template.order.items[0].variant);
  assert.equal(item.unit_price, template.order.items[0].unit_price);
  const deleted = await api(`/admin/products/${fixtures.product}`, {
    method: "DELETE", headers: as("operator"),
  });
  status(deleted, 200);
  status(await receive(input), 200);
  status(await read(created.body.order.id), 200);
});

testCase("shipment transitions do not mark an order as paid, and snapshots cannot be edited", async () => {
  const created = await receive(event());
  status(created, 201);
  const id = created.body.order.id;
  status(await patch(id, { logistics_status: "delivered", delivered_at: "2026-10-02T12:00:00Z" }), 409);
  status(await patch(id, { logistics_status: "dispatched", status: "confirmed" }), 422);
  status(await patch(id, {
    status: "confirmed", logistics_status: "dispatched",
    carrier: "Fixture carrier", tracking_number: "TEST-GUIDE", dispatched_at: "2026-10-01T12:00:00Z",
    estimated_delivery_at: "2026-10-03T12:00:00Z",
  }), 200);
  status(await patch(id, { status: "canceled" }), 409);
  status(await patch(id, { address: { city: "Not permitted" } }), 422);
  status(await patch(id, { items: [] }), 422);
  status(await patch(id, { delivered_at: "2026-09-30T12:00:00Z", logistics_status: "delivered" }), 422);
  status(await patch(id, {
    status: "completed", logistics_status: "delivered", delivered_at: "2026-10-02T12:00:00Z",
  }), 200);
  const delivered = await read(id);
  assert.equal(delivered.body.order.status, "completed");
  assert.equal(delivered.body.order.payment_status, "pending");
  assert.equal(delivered.body.order.amount_due, template.order.total);
  status(await patch(id, { payment_status: "paid" }), 200);
  const paid = (await read(id)).body.order;
  assert.equal(paid.amount_due, 0);
  assert.equal(paid.logistics_status, "delivered");
});

testCase("a bounded per-source quota returns 429 without affecting another source", async () => {
  const limited = await Promise.all(Array.from({ length: 61 }, () => receive("{", "b")));
  assert.ok(limited.some((result) => result.status === 429 && result.body.error.code === "rate_limit"));
  status(await receive(event()), 201);
});

test("the same order remains in PostgreSQL after restart and the webhook fails closed", { skip: !disabled }, async () => {
  const count = await list({ number: event("durable-replay").order.number });
  status(count, 200);
  assert.equal(count.body.count, 1);
  status(await read(count.body.orders[0].id), 200);
  const unavailable = await receive(event());
  status(unavailable, 503);
  assert.ok(unavailable.body.request_id);
});
