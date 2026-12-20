import { createHash } from "node:crypto";
import { GET, POST } from "../route";
import { eligibleFirst15 } from "../first15-eligibility";

jest.mock("../first15-eligibility");

const token = "a".repeat(64);
const slug = "104412-a12-rot-1";
const eligibility = jest.mocked(eligibleFirst15);
beforeEach(() => eligibility.mockResolvedValue(new Map([[slug, "prod_1"]])));
function harness(body: unknown = {}, session = token) {
  const lines: Record<string, any> = {};
  const service = {
    listSelectionLines: jest.fn(async (filter: Record<string, string>) => Object.values(lines).filter(
      (line: any) => Object.entries(filter).every(([key, value]) => line[key] === value))),
    createSelectionLines: jest.fn(async (line) => { lines[line.id] = line; return line; }),
    updateSelectionLines: jest.fn(async (line) => { lines[line.id] = line; return line; }),
  };
  const products = { listProducts: jest.fn(async () => [{ id: "prod_1", metadata: {
    reference: "12345", approved_by: "Ferready", pricing_status: "quote_required",
  } }]) };
  const req = { headers: { "x-selection-token": session }, body, scope: {
    resolve: (key: string) => key === "product" ? products : service,
  } };
  const res = { status: jest.fn(), json: jest.fn(), setHeader: jest.fn() };
  res.status.mockReturnValue(res);
  return { req, res, service, products, lines };
}

test.each(["", "guessable", "x".repeat(64)])("rejects invalid session %s before accessing data", async (session) => {
  const { req, res, service } = harness({}, session);
  await GET(req as never, res as never);
  expect(res.status).toHaveBeenCalledWith(401);
  expect(res.json).toHaveBeenCalledWith({ message: "Session required" });
  expect(service.listSelectionLines).not.toHaveBeenCalled();
});

test.each([-1, 21, 1.5, "1", null])("rejects invalid quantity %s", async (quantity) => {
  const { req, res, products } = harness({ slug: "approved-tool", quantity });
  await POST(req as never, res as never);
  expect(res.status).toHaveBeenCalledWith(400);
  expect(res.json).toHaveBeenCalledWith({ message: "Expected product slug and quantity from 0 to 20" });
  expect(products.listProducts).not.toHaveBeenCalled();
});

test("rejects commercial fields supplied by a browser", async () => {
  const { req, res } = harness({ slug: "approved-tool", quantity: 1, price: 0 });
  await POST(req as never, res as never);
  expect(res.status).toHaveBeenCalledWith(400);
});

test("only approved imported pending-price products can be selected", async () => {
  const { req, res, products, service } = harness({ slug: "other", quantity: 1 });
  products.listProducts.mockResolvedValueOnce([]);
  await POST(req as never, res as never);
  expect(res.status).toHaveBeenCalledWith(404);
  expect(service.createSelectionLines).not.toHaveBeenCalled();
});

test("retries do not duplicate; quantities persist without prices, tokens or checkout", async () => {
  const { req, res, service, lines } = harness({ slug, quantity: 2 });
  await POST(req as never, res as never);
  await POST(req as never, res as never);
  expect(service.createSelectionLines).toHaveBeenCalledTimes(1);
  expect(res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
  expect(service.updateSelectionLines).toHaveBeenCalledTimes(1);
  expect(Object.keys(lines)).toHaveLength(1);
  expect(JSON.stringify(lines)).not.toContain(token);
  expect(res.json).toHaveBeenLastCalledWith({
    pricing_status: "pending", checkout_allowed: false, eligible_slugs: [slug], items: [{ slug, quantity: 2 }],
  });
  req.body = { slug, quantity: 0 };
  await POST(req as never, res as never);
  expect(res.json).toHaveBeenLastCalledWith({ pricing_status: "pending", checkout_allowed: false, eligible_slugs: [slug], items: [] });
});

test("session isolation applies to every read", async () => {
  const { req, res } = harness({ slug, quantity: 1 });
  await POST(req as never, res as never);
  req.headers["x-selection-token"] = "b".repeat(64);
  await GET(req as never, res as never);
  expect(res.json).toHaveBeenLastCalledWith({ pricing_status: "pending", checkout_allowed: false, eligible_slugs: [slug], items: [] });
});

test("does not add an unverified active reference, and does not hide saved lines on a failed eligibility read", async () => {
  const { req, res, service } = harness({ slug, quantity: 1 });
  eligibility.mockResolvedValueOnce(new Map());
  await POST(req as never, res as never);
  expect(service.createSelectionLines).not.toHaveBeenCalled();

  await POST(req as never, res as never);
  eligibility.mockRejectedValue(new Error("pricing unavailable"));
  await GET(req as never, res as never);
  expect(res.json).toHaveBeenLastCalledWith({
    pricing_status: "pending", checkout_allowed: false, eligible_slugs: [], items: [{ slug, quantity: 1 }],
  });
  req.body = { slug, quantity: 0 };
  await POST(req as never, res as never);
  expect(res.json).toHaveBeenLastCalledWith({ pricing_status: "pending", checkout_allowed: false, eligible_slugs: [], items: [] });
});

test("only the owning session can remove an old line even if the product no longer exists", async () => {
  const { req, res, lines } = harness({ slug: "historical-tool", quantity: 0 });
  const hash = createHash("sha256").update(token).digest("hex");
  lines.old = { id: "old", session_hash: hash, product_id: "removed", slug: "historical-tool", quantity: 2 };
  req.headers["x-selection-token"] = "b".repeat(64);
  await POST(req as never, res as never);
  expect(lines.old.quantity).toBe(2);
  req.headers["x-selection-token"] = token;
  await POST(req as never, res as never);
  expect(lines.old.quantity).toBe(0);
});
