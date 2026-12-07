import "server-only";

import { createHash } from "node:crypto";
import { normalizeCommerceQuote, quoteReferencePattern } from "./commerce-quote.ts";
import type { CartQuote, QuoteCartLine } from "./cart-quote";

export function cartQuoteConfig(env = process.env) {
  const { FERREADY_COMMERCE_REGION_ID: regionId, FERREADY_COMMERCE_SALES_CHANNEL_ID: salesChannelId,
    MEDUSA_PUBLISHABLE_KEY: publishableKey, MEDUSA_BACKEND_URL: backendURL } = env;
  if (env.FERREADY_COMMERCE_QUOTE_ENABLED !== "1" || !regionId || !/^reg_[A-Za-z0-9]{1,80}$/.test(regionId)
    || !salesChannelId || !/^sc_[A-Za-z0-9]{1,80}$/.test(salesChannelId)
    || !publishableKey?.trim() || !backendURL) return null;
  try {
    const url = new URL(backendURL);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password
      || url.pathname !== "/" || url.search || url.hash) return null;
    return { origin: url.origin, publishableKey, regionId, salesChannelId };
  } catch {
    return null;
  }
}

export function isStorefrontCommerceRequest(request: Request, storefrontOrigin: string | undefined, requiresOrigin: boolean) {
  const origin = request.headers.get("origin");
  const site = request.headers.get("sec-fetch-site");
  return (!requiresOrigin || Boolean(storefrontOrigin && origin === storefrontOrigin))
    && (!origin || origin === storefrontOrigin)
    && (!site || site === "same-origin" || site === "none");
}

export async function readBoundedCartJSON(response: Response, signal: AbortSignal): Promise<unknown> {
  if (!response.body) throw new Error("Missing response body");
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", abort, { once: true });
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) return JSON.parse(text + decoder.decode()) as unknown;
      bytes += value.byteLength;
      if (bytes > 32_768) throw new Error("Response body too large");
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    signal.removeEventListener("abort", abort);
    abort();
    reader.releaseLock();
  }
}

type QuoteConfig = NonNullable<ReturnType<typeof cartQuoteConfig>>;

export function prepareCartQuote(
  config: QuoteConfig,
  cart: readonly QuoteCartLine[],
  approvedReferences: ReadonlyMap<string, string>,
) {
  if (!cart.length || cart.length > 20) return null;
  const slugByReference = new Map<string, string>();
  const items = [];
  for (const { slug, quantity } of cart) {
    const reference = approvedReferences.get(slug);
    if (!reference || !quoteReferencePattern.test(reference) || slugByReference.has(reference)
      || !Number.isInteger(quantity) || quantity < 1 || quantity > 100) return null;
    slugByReference.set(reference, slug);
    items.push({ reference, quantity });
  }
  items.sort((left, right) => left.reference.localeCompare(right.reference));
  const request = { region_id: config.regionId, items };
  const revision = createHash("sha256")
    .update(JSON.stringify({ request, salesChannelId: config.salesChannelId })).digest("hex");
  return { request, slugByReference, revision };
}

type PreparedCartQuote = NonNullable<ReturnType<typeof prepareCartQuote>>;
const unavailable = { status: "unavailable" } as const;

function interpretCartQuote(config: QuoteConfig, selection: PreparedCartQuote, status: number, body: unknown): CartQuote {
  const quote = normalizeCommerceQuote(selection.request, config.salesChannelId, status, body);
  if (quote.status === "quoted") {
    return {
      status: "quoted",
      itemsAmountMinor: quote.itemsAmountMinor,
      items: quote.items.map(({ quantity, unitAmountMinor, lineAmountMinor, taxInclusive }, index) =>
        ({ slug: selection.slugByReference.get(selection.request.items[index].reference)!,
          quantity, unitAmountMinor, lineAmountMinor, taxInclusive })),
    };
  }
  if (quote.status === "line_unavailable" && "reference" in quote) {
    const slug = selection.slugByReference.get(quote.reference);
    if (slug) return { status: "line_unavailable", slug, issue: quote.issue };
  }
  return unavailable;
}

export async function quoteSavedCart(
  config: QuoteConfig | null,
  cart: readonly QuoteCartLine[],
  approvedReferences: ReadonlyMap<string, string>,
  { fetcher = fetch, signal = AbortSignal.timeout(5_000) }: { fetcher?: typeof fetch; signal?: AbortSignal } = {},
): Promise<CartQuote> {
  if (!config || cart.some(({ quantity }) => quantity > 20)) return unavailable;
  const selection = prepareCartQuote(config, cart, approvedReferences);
  if (!selection) return unavailable;
  return quotePreparedCart(config, selection, { fetcher, signal });
}

export async function quotePreparedCart(
  config: QuoteConfig,
  selection: PreparedCartQuote,
  { fetcher = fetch, signal = AbortSignal.timeout(5_000) }: { fetcher?: typeof fetch; signal?: AbortSignal } = {},
): Promise<CartQuote> {
  try {
    signal.throwIfAborted();
    const response = await fetcher(`${config.origin}/store/commerce/quote`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-publishable-api-key": config.publishableKey },
      body: JSON.stringify(selection.request),
      cache: "no-store",
      redirect: "error",
      signal,
    });
    if (response.status !== 200 && response.status !== 409) {
      void response.body?.cancel().catch(() => {});
      return unavailable;
    }
    return interpretCartQuote(config, selection, response.status, await readBoundedCartJSON(response, signal));
  } catch {
    // The selection stays usable when the commercial service cannot return a valid quote.
  }
  return unavailable;
}
