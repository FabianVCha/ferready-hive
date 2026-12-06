import type { LineIssue } from "./commerce-quote";

export type QuoteCartLine = { slug: string; quantity: number };
export type GuestCartState = "saved" | "unresolved" | "changed" | "unavailable";
export type CartQuote =
  | { status: "quoted"; items: (QuoteCartLine & { unitAmountMinor: number; lineAmountMinor: number; taxInclusive: boolean })[]; itemsAmountMinor: number }
  | { status: "line_unavailable"; slug: string; issue: LineIssue }
  | { status: "unavailable" };

export function cartMatchesQuoteSnapshot(cart: readonly QuoteCartLine[], snapshot: unknown) {
  if (!Array.isArray(snapshot) || !cart.length || cart.length !== snapshot.length || cart.length > 20) return false;
  const quantities = new Map(cart.map(({ slug, quantity }) => [slug, quantity]));
  if (quantities.size !== cart.length) return false;
  for (const line of snapshot) {
    if (typeof line?.slug !== "string" || !quantities.has(line.slug) || quantities.get(line.slug) !== line.quantity) return false;
    quantities.delete(line.slug);
  }
  return quantities.size === 0;
}
