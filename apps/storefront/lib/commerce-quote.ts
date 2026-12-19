export type CommerceQuoteRequest = { region_id: string } & (
  | { items: readonly { variant_id: string; quantity: number }[] }
  | { items: readonly { reference: string; quantity: number }[] }
);

type QuotedItem = {
  variantId: string;
  reference?: string;
  quantity: number;
  unitAmountMinor: number;
  lineAmountMinor: number;
  taxInclusive: boolean;
};

export type LineIssue = "variant_unavailable" | "reference_unavailable" | "price_unavailable" | "stock_unavailable";

export type MerchandiseQuoteState =
  | { status: "quoted"; items: QuotedItem[]; itemsAmountMinor: number }
  | { status: "line_unavailable"; variantId: string; issue: LineIssue }
  | { status: "line_unavailable"; reference: string; issue: LineIssue }
  | { status: "unavailable" };

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function amount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
const variantIdPattern = /^variant_[A-Za-z0-9]{1,80}$/;
export const quoteReferencePattern = /^\d{1,32}$/;

/** Validate and correlate the server response before exposing a merchandise snapshot. */
export function normalizeCommerceQuote(
  request: CommerceQuoteRequest,
  expectedSalesChannelId: string,
  status: number,
  body: unknown,
): MerchandiseQuoteState {
  const unavailable = { status: "unavailable" } as const;
  const byReference = request.items[0] && "reference" in request.items[0];
  const key = byReference ? "reference" : "variant_id";
  const identifiers = request.items.map(item => record(item)?.[key]);
  const identifierPattern = byReference ? quoteReferencePattern : variantIdPattern;
  if (!/^reg_[A-Za-z0-9]{1,80}$/.test(request.region_id) || !expectedSalesChannelId
    || request.items.length < 1 || request.items.length > 20
    || new Set(identifiers).size !== request.items.length
    || identifiers.some(id => typeof id !== "string" || !identifierPattern.test(id))
    || request.items.some(({ quantity }) => !Number.isInteger(quantity) || quantity < 1 || quantity > 100)) return unavailable;

  const response = record(body);
  if (!response) return unavailable;

  if (status === 409) {
    const error = record(response.error);
    const issue = error?.code;
    const id = byReference && issue === "stock_unavailable" && identifiers.length === 1
      && error?.reference === undefined && error?.variant_id === undefined
      ? identifiers[0] : error?.[key];
    if (typeof id === "string" && identifiers.includes(id)
      && ((byReference && issue === "reference_unavailable") || (!byReference && issue === "variant_unavailable")
        || issue === "price_unavailable" || issue === "stock_unavailable")) {
      return byReference
        ? { status: "line_unavailable", reference: id, issue }
        : { status: "line_unavailable", variantId: id, issue };
    }
    return unavailable;
  }

  const { items, items_amount_minor: itemsAmountMinor } = response;
  if (status !== 200 || response.currency_code !== "cop" || response.region_id !== request.region_id
    || response.sales_channel_id !== expectedSalesChannelId
    || !Array.isArray(items) || items.length !== request.items.length
    || !amount(itemsAmountMinor)) return unavailable;

  const parsed: QuotedItem[] = [];
  const variants = new Set<string>();
  let itemsTotal = 0;
  for (const [index, requested] of request.items.entries()) {
    const line = record(items[index]);
    if (!line) return unavailable;
    const { variant_id: variantId, quantity, unit_amount_minor: unitAmountMinor,
      line_amount_minor: lineAmountMinor, is_tax_inclusive: taxInclusive } = line;
    if (line[key] !== identifiers[index] || typeof variantId !== "string" || !variantIdPattern.test(variantId)
      || variants.has(variantId) || quantity !== requested.quantity
      || !amount(unitAmountMinor) || !amount(lineAmountMinor) || typeof taxInclusive !== "boolean"
      || lineAmountMinor !== unitAmountMinor * requested.quantity) return unavailable;

    variants.add(variantId);
    parsed.push({ variantId, ...("reference" in requested ? { reference: requested.reference } : {}),
      quantity: requested.quantity, unitAmountMinor, lineAmountMinor, taxInclusive });
    itemsTotal += lineAmountMinor;
    if (!Number.isSafeInteger(itemsTotal)) return unavailable;
  }
  return itemsTotal === itemsAmountMinor ? { status: "quoted", items: parsed, itemsAmountMinor } : unavailable;
}
