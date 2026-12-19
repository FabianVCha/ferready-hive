import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils";
import { HANDLES, PRICE_COP, SELECTION_MARKER, SELECTION_VERSION } from "../../../scripts/ferready-first15-plan";
import { eligibleFirst15 } from "../first15-eligibility";
import { GET, POST } from "../route";

const pilot = "104412-a12-rot-1";
const pilotIndex = HANDLES.indexOf(pilot);

function harness() {
  const products = HANDLES.map((handle, index) => {
    const reference = handle.split("-")[0];
    return {
      id: `prod_${index}`, handle, status: "draft",
      metadata: { reference, approved_by: "Fixture", pricing_status: "quote_required", [SELECTION_MARKER]: SELECTION_VERSION },
      variants: [{ id: `variant_${index}`, sku: reference }],
    };
  });
  const links = products.map((_, index) => ({ variant_id: `variant_${index}`, price_set_id: `pset_${index}` }));
  const priceSets = links.map(({ price_set_id: id }) => ({ id, prices: [{ currency_code: "cop", amount: PRICE_COP }] }));
  const service = { listSelectionLines: jest.fn(async () => []), createSelectionLines: jest.fn(async () => undefined) };
  const scope = { resolve: (key: string) => {
    if (key === Modules.PRODUCT) return { listProducts: async () => products };
    if (key === ContainerRegistrationKeys.QUERY) return { graph: async ({ filters }: { filters: { variant_id: string[] } }) =>
      ({ data: links.filter(({ variant_id }) => filters.variant_id.includes(variant_id)) }) };
    if (key === Modules.PRICING) return { listPriceSets: async ({ id }: { id: string[] }) =>
      priceSets.filter((set) => id.includes(set.id)) };
    return service;
  } };
  const req = { scope, headers: { "x-selection-token": "a".repeat(64) }, body: { slug: pilot, quantity: 1 } };
  const res = { status: jest.fn(), json: jest.fn(), setHeader: jest.fn() };
  res.status.mockReturnValue(res);
  return { products, links, priceSets, scope, req, res, service };
}

test("a changed pilot price leaves the other 13 eligible and addable, with checkout still disabled", async () => {
  const { priceSets, req, res, service } = harness();
  priceSets[pilotIndex].prices[0].amount = 270_000;
  const remaining = HANDLES.filter((handle) => handle !== pilot).sort();

  await GET(req as never, res as never);
  expect(remaining).toHaveLength(13);
  expect(res.json).toHaveBeenLastCalledWith({
    pricing_status: "pending", checkout_allowed: false, eligible_slugs: remaining, items: [],
  });

  await POST(req as never, res as never);
  expect(res.status).toHaveBeenCalledWith(404);
  expect(service.createSelectionLines).not.toHaveBeenCalled();
  req.body.slug = remaining[0];
  await POST(req as never, res as never);
  expect(service.createSelectionLines).toHaveBeenCalledWith(expect.objectContaining({ slug: remaining[0], quantity: 1 }));
});

test.each(["published", "missing product", "duplicate handle", "missing price link", "duplicate price link", "missing price set"])(
  "isolates an ineligible reference with %s",
  async (problem) => {
    const { products, links, priceSets, scope } = harness();
    if (problem === "published") products[pilotIndex].status = "published";
    if (problem === "missing product") products.splice(pilotIndex, 1);
    if (problem === "duplicate handle") products.push({ ...products[pilotIndex] });
    if (problem === "missing price link") links.splice(pilotIndex, 1);
    if (problem === "duplicate price link") links.push({ ...links[pilotIndex] });
    if (problem === "missing price set") priceSets.splice(pilotIndex, 1);
    const eligible = await eligibleFirst15(scope as never);
    expect([...eligible.keys()].sort()).toEqual(HANDLES.filter((handle) => handle !== pilot).sort());
  },
);

test("does not reuse a price set shared by two references; unrelated references stay eligible", async () => {
  const { links, products, scope } = harness();
  const other = pilotIndex === 0 ? 1 : 0;
  links[other].price_set_id = links[pilotIndex].price_set_id;
  const eligible = await eligibleFirst15(scope as never);
  expect(eligible.has(pilot)).toBe(false);
  expect(eligible.has(products[other].handle)).toBe(false);
  expect(eligible.size).toBe(12);
});
