import type { MedusaResponse, MedusaStoreRequest } from "@medusajs/framework/http";
import { BigNumber, QueryContext } from "@medusajs/framework/utils";
import { approvedCommerceReferences } from "../../../../../lib/approved-commerce-references";
import { POST } from "../route";

const input = { region_id: "reg_CO", items: [{ variant_id: "variant_TOOL", quantity: 2 }] };
const channel = "sc_commercial";

function fixture(id = "variant_TOOL") {
  return {
    id,
    product: { status: "published", metadata: { pricing_status: "approved", checkout_test: false }, sales_channels: [{ id: channel }] },
    manage_inventory: true,
    allow_backorder: false,
    inventory_items: [{ inventory_item_id: "iitem_shared", required_quantity: 1 }],
    calculated_price: { raw_calculated_amount: { value: "15.25" }, currency_code: "cop", is_calculated_price_tax_inclusive: false },
  };
}

describe("POST /store/commerce/quote", () => {
  let variants: ReturnType<typeof fixture>[];
  let graph: jest.Mock;
  let stock: jest.Mock;
  let regions: jest.Mock;
  let logger: { error: jest.Mock };

  beforeEach(() => {
    variants = [fixture()];
    graph = jest.fn(async ({ entity, filters }) => {
      if (entity === "sales_channel_locations") return { data: [{ stock_location_id: "sloc_commercial" }] };
      if (entity === "variant") return { data: variants.filter(({ id }) => id === filters.id) };
      throw new Error(`Unexpected graph entity ${entity}`);
    });
    stock = jest.fn().mockResolvedValue(new BigNumber(2));
    regions = jest.fn().mockResolvedValue([{ id: "reg_CO", currency_code: "cop", countries: [{ iso_2: "co" }] }]);
    logger = { error: jest.fn() };
  });

  async function quote(body: unknown = input, channels = [channel]) {
    const services = { query: { graph }, inventory: { retrieveAvailableQuantity: stock }, region: { listRegions: regions }, logger };
    const req = { body, publishable_key_context: { sales_channel_ids: channels },
      scope: { resolve: (key: keyof typeof services) => services[key] } } as unknown as MedusaStoreRequest;
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn(), setHeader: jest.fn() };
    await POST(req, res as unknown as MedusaResponse);
    return { status: res.status.mock.calls[0]?.[0] ?? 200, body: res.json.mock.calls[0][0], res };
  }

  it("quotes only current server amounts, using request quantity and the key's sales channel", async () => {
    const result = await quote();
    expect(result.status).toBe(200);
    expect(result.res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
    expect(result.body).toEqual({
      region_id: "reg_CO", sales_channel_id: channel, currency_code: "cop", items_amount_minor: 3050,
      items: [{ ...input.items[0], unit_amount_minor: 1525, line_amount_minor: 3050, is_tax_inclusive: false }],
    });
    expect(graph).toHaveBeenCalledWith(expect.objectContaining({
      entity: "variant",
      context: { calculated_price: QueryContext({ region_id: input.region_id, currency_code: "cop", sales_channel_id: channel, quantity: 2 }) },
    }));
    expect(stock).toHaveBeenCalledWith("iitem_shared", ["sloc_commercial"]);
  });

  it.each([
    { ...input, items: [input.items[0], input.items[0]] },
    { ...input, items: [{ ...input.items[0], unit_amount_minor: 1 }] },
    { ...input, items: [{ ...input.items[0], quantity: "2" }] },
    { ...input, sales_channel_id: "sc_other" },
  ])("rejects malformed, duplicate and client-priced selections before reading commerce data", async (body) => {
    expect(await quote(body)).toMatchObject({ status: 400, body: { error: { code: "invalid_input" } } });
    expect(regions).not.toHaveBeenCalled();
  });

  it("fails closed when the key is unscoped or ambiguous", async () => {
    for (const channels of [[], [channel, "sc_other"]]) {
      expect(await quote(input, channels)).toMatchObject({ status: 403, body: { error: { code: "invalid_sales_channel" } } });
    }
    expect(regions).not.toHaveBeenCalled();
  });

  it("rejects ambiguous native bindings for an approved reference", async () => {
    const [reference] = approvedCommerceReferences().keys();
    graph.mockResolvedValueOnce({ data: [{ stock_location_id: "sloc_commercial" }] })
      .mockResolvedValueOnce({ data: [fixture(), fixture("variant_OTHER")] });
    expect(await quote({ ...input, items: [{ reference, quantity: 1 }] }))
      .toMatchObject({ status: 409, body: { error: { code: "reference_unavailable", reference } } });
    expect(stock).not.toHaveBeenCalled();
  });

  it("excludes sandbox regions before reading products", async () => {
    regions.mockResolvedValueOnce([{ id: input.region_id, currency_code: "cop", metadata: { checkout_test: true }, countries: [{ iso_2: "co" }] }]);
    expect(await quote()).toMatchObject({ status: 400, body: { error: { code: "invalid_region" } } });
    expect(graph).not.toHaveBeenCalled();
  });

  it.each(["draft", "unpublished", "sandbox", "other channel", "missing"] as const)("rejects %s variants", async (state) => {
    if (state === "sandbox") variants[0].product.metadata.checkout_test = true;
    else if (state === "other channel") variants[0].product.sales_channels = [{ id: "sc_other" }];
    else if (state === "missing") variants = [];
    else variants[0].product.status = state;
    expect(await quote()).toMatchObject({ status: 409, body: { error: { code: "variant_unavailable", variant_id: "variant_TOOL" } } });
    expect(stock).not.toHaveBeenCalled();
  });

  it.each(["0", "", "15.251", "90071992547409.92"])("rejects an unusable COP price (%s)", async (value) => {
    variants[0].calculated_price.raw_calculated_amount.value = value;
    expect(await quote()).toMatchObject({ status: 409, body: { error: { code: "price_unavailable" } } });
    expect(stock).not.toHaveBeenCalled();
  });

  it("does not treat the informational import price as commercially approved", async () => {
    variants[0].product.metadata.pricing_status = "quote_required";
    expect(await quote()).toMatchObject({ status: 409, body: { error: { code: "price_unavailable" } } });
  });

  it("fails closed without inventory tracking or with backorders enabled", async () => {
    variants[0].manage_inventory = false;
    expect(await quote()).toMatchObject({ status: 409, body: { error: { code: "stock_unavailable" } } });
    variants[0].manage_inventory = true;
    variants[0].allow_backorder = true;
    expect(await quote()).toMatchObject({ status: 409, body: { error: { code: "stock_unavailable" } } });
    expect(stock).not.toHaveBeenCalled();
  });

  it("re-reads price and stock for every request, rejecting a stale selection", async () => {
    expect((await quote()).body.items_amount_minor).toBe(3050);
    variants[0].calculated_price.raw_calculated_amount.value = "20";
    expect((await quote()).body.items_amount_minor).toBe(4000);
    stock.mockResolvedValueOnce(new BigNumber(1));
    expect(await quote()).toMatchObject({ status: 409, body: { error: { code: "stock_unavailable" } } });
    expect(stock).toHaveBeenCalledTimes(3);
  });

  it("counts shared and fractional inventory against the whole selection once", async () => {
    variants.push(fixture("variant_OTHER"));
    variants[0].inventory_items[0].required_quantity = 0.1;
    variants[1].inventory_items[0].required_quantity = 0.1;
    const body = { ...input, items: [...input.items, { variant_id: "variant_OTHER", quantity: 1 }] };
    stock.mockResolvedValueOnce(new BigNumber("0.29")).mockResolvedValueOnce(new BigNumber("0.3"));
    expect(await quote(body)).toMatchObject({ status: 409, body: { error: { code: "stock_unavailable" } } });
    expect((await quote(body)).body.items.map(({ variant_id }: { variant_id: string }) => variant_id))
      .toEqual(["variant_TOOL", "variant_OTHER"]);
    expect(stock).toHaveBeenCalledTimes(2);
  });

  it("does not expose provider errors or return a fallback price", async () => {
    graph.mockRejectedValueOnce(new Error("internal database details"));
    expect(await quote()).toMatchObject({
      status: 503, body: { error: { code: "quote_unavailable", message: "The quote is temporarily unavailable." } },
    });
    expect(logger.error).toHaveBeenCalledWith("Commercial quote lookup failed.");
  });
});
