import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  buildPlan, fingerprint, prepareChanges, requireApprovedBatch, runReviewedPlan, verifyPlan,
  type Price, type ProductIdentity, type VariantIdentity,
} from "../ferready-first15-plan";

const catalog = JSON.parse(readFileSync(resolve("../../data/project/first15-truper.json"), "utf8"));
const batch = requireApprovedBatch(catalog.products);
const product: ProductIdentity = {
  id: "product", handle: batch[0].handle, reference: batch[0].reference,
  status: "draft", deleted: false, channels: ["channel"],
};
const variant: VariantIdentity = { id: "variant", sku: batch[0].reference, productId: product.id, deleted: false };
const cop: Price = { id: "base", currency: "cop", amount: "200000", min: null, max: null, list: null, rules: [] };
const usd: Price = {
  ...cop, id: "usd", currency: "usd", amount: "21.99", min: "2",
  rules: [{ id: "rule", attribute: "region_id", operator: "eq", value: "region" }],
};

function planWithPrices(prices: Price[]) {
  return buildPlan(batch, [product], [variant], new Map([[variant.id, [{
    id: "prices", ownerIds: [variant.id], prices,
  }]]]));
}

describe("Ferready first15 catalog maintenance", () => {
  it("rejects an extra reference, duplicate handle, or media from another SKU", () => {
    expect(batch).toHaveLength(14);
    expect(() => requireApprovedBatch([...batch, batch[0]])).toThrow("14 approved");
    expect(() => requireApprovedBatch([...batch.slice(1), batch[1]])).toThrow("14 approved");
    expect(() => requireApprovedBatch([{ ...batch[0], images: batch[1].images }, ...batch.slice(1)]))
      .toThrow("media");
  });

  it("plans new drafts and an in-place COP update, keeping other direct pricing by ID", () => {
    const listed = { ...usd, id: "list-price", list: "price-list" };
    const changes = prepareChanges(planWithPrices([cop, usd, listed]), "channel");
    expect(changes.products).toHaveLength(13);
    expect(changes.products[0]).toMatchObject({
      status: "draft",
      metadata: { pricing_status: "quote_required", availability_status: "unconfirmed" },
      sales_channels: [{ id: "channel" }],
      variants: [{ sku: batch[1].reference, prices: [{ currency_code: "cop", amount: 350_000 }] }],
    });
    expect(changes.updates).toEqual({
      previousVariantIds: [variant.id],
      variantPrices: [{ variant_id: variant.id, product_id: product.id, prices: [
        { id: usd.id }, { id: cop.id, amount: 350_000 },
      ] }],
    });
  });

  it("creates a neutral COP price without deleting an existing non-COP price", () => {
    expect(prepareChanges(planWithPrices([usd]), "channel").updates.variantPrices[0].prices)
      .toEqual([{ id: usd.id }, { currency_code: "cop", amount: 350_000 }]);
  });

  it("does not write when the saved COP price already matches", () => {
    const plan = planWithPrices([{ ...cop, amount: "350000" }]);
    expect(plan[0].action).toBe("unchanged");
    expect(prepareChanges(plan, "channel").updates.variantPrices).toEqual([]);
  });

  it.each(["published", "proposed", "rejected"])("aborts on any %s product", (status) => {
    expect(() => buildPlan(batch, [{ ...product, status }], [variant], new Map())).toThrow("only drafts");
  });

  it("aborts on collisions, extra variants or a shared price set", () => {
    expect(() => buildPlan(batch, [product, { ...product, id: "duplicate", handle: "another" }],
      [variant], new Map())).toThrow("Conflicting reference");
    expect(() => buildPlan(batch, [], [variant], new Map())).toThrow("Conflicting reference");
    expect(() => buildPlan(batch, [product], [variant, { ...variant, id: "second", sku: null }],
      new Map())).toThrow("Conflicting reference");
    expect(() => buildPlan(batch, [product], [variant], new Map([[variant.id, [{
      id: "prices", ownerIds: [variant.id, "another"], prices: [cop],
    }]]]))).toThrow("Conflicting price-set links");
  });

  it.each([
    [cop, { ...cop, id: "duplicate" }],
    [{ ...cop, min: "2" }],
    [{ ...cop, rules: usd.rules }],
    [{ ...cop, list: "price-list" }],
  ].map((prices) => [prices]))("aborts on ambiguous COP prices", (prices) => {
    expect(() => planWithPrices(prices)).toThrow("Ambiguous COP pricing");
  });

  it("only calls the writer for apply with a current reviewed fingerprint", async () => {
    const write = jest.fn(async () => {});
    const plan = planWithPrices([cop]);
    const reviewed = fingerprint(plan, { release: "approved" });
    const changed = fingerprint(planWithPrices([{ ...cop, amount: "344000" }]), { release: "approved" });
    await runReviewedPlan("preview", reviewed, "", write);
    await runReviewedPlan("check", reviewed, reviewed, write);
    await expect(runReviewedPlan("apply", changed, reviewed, write)).rejects.toThrow("fresh preview");
    expect(write).not.toHaveBeenCalled();
    await runReviewedPlan("apply", reviewed, reviewed, write);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("detects collateral pricing or missing products during verification", () => {
    const before = planWithPrices([cop, usd]);
    const after = planWithPrices([{ ...cop, amount: "350000" }, { ...usd, amount: "25" }]);
    expect(() => verifyPlan(before, after, "channel")).toThrow("Post-apply verification failed");
    expect(() => verifyPlan(before, [], "channel")).toThrow("Post-apply verification failed");
  });
});
