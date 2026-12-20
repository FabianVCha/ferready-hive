export type CommerceCart = {
  mode: "commerce";
  prices: Record<string, number>;
  items: { slug: string; quantity: number; unit_price: number | null; total: number | null }[];
  totals: { currency_code: "cop"; subtotal: number; total: number; tax_total: number; shipping_total: number };
};

export function parseCommerceCart(input: unknown, allowed: string[]): CommerceCart | null {
  const data = input as Record<string, unknown> | null;
  if (!data || data.mode !== "commerce") return null;
  const amount = (value: unknown): number => {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new Error("Invalid commercial amount");
    return value;
  };
  if (data.checkout_allowed !== false || !data.prices || typeof data.prices !== "object" ||
      Array.isArray(data.prices) || !Array.isArray(data.items)) throw new Error("Invalid commercial cart");
  const prices = Object.fromEntries(Object.entries(data.prices).map(([slug, price]) => {
    if (!allowed.includes(slug)) throw new Error("Unknown commercial reference");
    return [slug, amount(price)];
  }));
  const seen = new Set<string>();
  const items = data.items.map((item) => {
    if (!item || typeof item.slug !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(item.slug) ||
        seen.has(item.slug) || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 20) throw new Error("Invalid cart item");
    seen.add(item.slug);
    if (item.unit_price === null && item.total === null) return { slug: item.slug, quantity: item.quantity, unit_price: null, total: null };
    if (!allowed.includes(item.slug)) throw new Error("Unknown priced item");
    return { slug: item.slug, quantity: item.quantity, unit_price: amount(item.unit_price), total: amount(item.total) };
  });
  const totals = data.totals as Record<string, unknown> | undefined;
  if (totals?.currency_code !== "cop") throw new Error("Invalid cart currency");
  return { mode: "commerce", prices, items, totals: {
    currency_code: "cop", subtotal: amount(totals.subtotal), total: amount(totals.total),
    tax_total: amount(totals.tax_total), shipping_total: amount(totals.shipping_total),
  } };
}

export function overlayPrices<T extends { slug: string; price: number | null }>(products: T[], prices: Record<string, number>): T[] {
  return products.map((product) => ({ ...product, price: prices[product.slug] ?? null }));
}
