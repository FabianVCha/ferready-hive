import { createHmac } from "node:crypto";
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import middlewares from "../../../middlewares";
import { POST } from "../route";

const path = "/webhooks/mercadopago";
const query = "?data.id=ORDSynthetic42&type=order";
const fixtureSecret = "synthetic-test-fixture-only";
const ts = "1700000000"; // Older retries must still be accepted.
const proof = (id = "fixture-request-1", manifest = `id:ordsynthetic42;request-id:${id};ts:${ts};`) => ({
  "x-request-id": id,
  "x-signature": `ts=${ts},v1=${createHmac("sha256", fixtureSecret).update(manifest).digest("hex")}`,
});

type Receipt = { delivery_id: string; provider_order_id: string; processed_at?: string };
const env = process.env;
beforeEach(() => { process.env = { MERCADOPAGO_WEBHOOK_SECRET: fixtureSecret }; });
afterEach(() => { process.env = env; jest.useRealTimers(); });

function harness() {
  const receipts = new Map<string, Receipt>();
  const returning = jest.fn(async (row: Receipt) => {
    if (receipts.has(row.delivery_id)) return [];
    receipts.set(row.delivery_id, row);
    return [{ delivery_id: row.delivery_id }];
  });
  const insert = jest.fn((row: Receipt) => ({ onConflict: (key: string) => {
    expect(key).toBe("delivery_id");
    return { ignore: () => ({ returning: (column: string) => {
      expect(column).toBe("delivery_id");
      return returning(row);
    } }) };
  } }));
  const db = jest.fn(() => ({ insert }));
  const resolve = jest.fn(() => db);
  const send = (qs = query, headers: MedusaRequest["headers"] = proof()) => {
    const req = {
      originalUrl: path + qs, url: path + qs, headers, scope: { resolve },
      get body() { throw new Error("Untrusted body was read"); },
    };
    const res = { status: jest.fn().mockReturnThis(), end: jest.fn(), setHeader: jest.fn() };
    const complete = POST(req as unknown as MedusaRequest, res as unknown as MedusaResponse);
    return { complete, req, res };
  };
  return { db, resolve, send, insert, returning, receipts };
}

test("opts out of body parsing for this POST (not the other webhook)", () => {
  expect(middlewares.routes).toEqual(expect.arrayContaining([
    expect.objectContaining({ matcher: path, methods: ["POST"], bodyParser: false }),
    expect.objectContaining({ matcher: "/webhooks/orders/v1", methods: ["POST"], bodyParser: false }),
  ]));
});

test("waits before acknowledging; preserves the original ID; retry cannot reset a processed receipt", async () => {
  const { send, resolve, db, insert, returning, receipts } = harness();
  let unblock!: (rows: { delivery_id: string }[]) => void;
  returning.mockImplementationOnce((row) => new Promise((finish) => {
    unblock = (rows) => { receipts.set(row.delivery_id, row); finish(rows); };
  }));
  const initial = send(); // No content type.
  expect(initial.res.status).not.toHaveBeenCalled();
  expect(initial.res.end).not.toHaveBeenCalled();
  expect(resolve).toHaveBeenCalledWith(ContainerRegistrationKeys.PG_CONNECTION);
  expect(db).toHaveBeenCalledWith("mercadopago_webhook_inbox");
  const initialRow = insert.mock.calls[0][0];
  expect(initialRow).toEqual({ delivery_id: expect.stringMatching(/^[0-9a-f]{64}$/), provider_order_id: "ORDSynthetic42" });
  unblock([{ delivery_id: initialRow.delivery_id }]);
  await initial.complete;
  expect(initial.res.status).toHaveBeenCalledWith(201);
  expect(initial.res.end).toHaveBeenCalledWith();
  expect(initial.res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
  expect([initial.req.url, initial.req.originalUrl]).toEqual([path, path]);
  initialRow.processed_at = "2020-01-01";

  for (const qs of [query, "?type=order&data.id=ordsynthetic42"]) {
    const retry = send(qs);
    await retry.complete;
    expect(retry.res.status).toHaveBeenCalledWith(200);
    expect(receipts.size).toBe(1);
    expect(receipts.get(initialRow.delivery_id)).toEqual(initialRow);
    expect(initialRow.processed_at).toBe("2020-01-01");
  }
  const fresh = send(query, proof("fixture-request-2"));
  await fresh.complete;
  expect(fresh.res.status).toHaveBeenCalledWith(201);
  expect(receipts.size).toBe(2);
});

test.each([
  ["missing ID", "?type=order", proof(), 400],
  ["other topic", "?data.id=ORDSynthetic42&type=payment", proof(), 400],
  ["duplicate ID", `${query}&data%2Eid=ORDSynthetic42`, proof(), 400],
  ["duplicate type", `${query}&type=order`, proof(), 400],
  ["malformed ID", "?type=order&data.id=ORD%ZZ", proof(), 400],
  ["oversized query", `${query}&extra=${"x".repeat(4096)}`, proof(), 400],
  ["missing proof", query, {}, 401],
  ["duplicate request ID", query, { ...proof(), "x-request-id": "a, b" }, 400],
  ["duplicate timestamp", query, { ...proof(), "x-signature": `${proof()["x-signature"]},ts=${ts}` }, 400],
  ["duplicate digest", query, { ...proof(), "x-signature": `${proof()["x-signature"]},v1=${"0".repeat(64)}` }, 400],
  ["malformed digest", query, { ...proof(), "x-signature": `ts=${ts},v1=ff` }, 400],
  ["wrong digest", query, { ...proof(), "x-signature": `ts=${ts},v1=${"0".repeat(64)}` }, 401],
  ["wrong ID casing in manifest", query, proof("fixture-request-1", `id:ORDSynthetic42;request-id:fixture-request-1;ts:${ts};`), 401],
] as const)("rejects %s and does not write", async (_case, qs, headers, status) => {
  const { send, resolve, receipts } = harness();
  const result = send(qs, headers);
  await result.complete;
  expect(result.res.status).toHaveBeenCalledWith(status);
  expect(result.res.end).toHaveBeenCalledWith();
  expect([result.req.url, result.req.originalUrl]).toEqual([path, path]);
  expect(resolve).not.toHaveBeenCalled();
  expect(receipts.size).toBe(0);
});

test("returns a bare unavailable response on absent secret, failed write or stalled inbox", async () => {
  jest.useFakeTimers();
  const { send, returning, receipts } = harness();
  delete process.env.MERCADOPAGO_WEBHOOK_SECRET;
  const missing = send();
  await missing.complete;
  expect(returning).not.toHaveBeenCalled();
  process.env.MERCADOPAGO_WEBHOOK_SECRET = fixtureSecret;

  returning.mockRejectedValueOnce(new Error("synthetic SQL diagnostic"));
  const failure = send();
  await failure.complete;
  returning.mockImplementationOnce(() => new Promise(() => {}));
  const slow = send();
  expect(slow.res.status).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(6_000);
  await slow.complete;
  for (const { res } of [missing, failure, slow]) {
    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.end).toHaveBeenCalledWith();
  }
  expect(receipts.size).toBe(0);
});
