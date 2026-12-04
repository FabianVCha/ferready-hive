type PricedItem = { sku: string; title: string; unit_amount: number };
export type Item = PricedItem & { available_quantity: number; initial_stock: 10 };
export type Line = PricedItem & { quantity: number; subtotal: number };
export type Summary = { items: Line[]; shipping: number; tax: number; total: number; currency_code: 'cop' };
export type Receipt = Summary & { order_id: string; reference: string };
export type Catalog = { environment: 'test'; currency_code: 'cop'; items: Item[]; delivery_options: { id: string; label: string; amount: number }[] };
export type Session = { environment: 'test'; currency_code: 'cop'; checkout_id: string; status: string; summary: Summary | null; receipt: Receipt | null };
export type Started = Omit<Session, 'receipt'> & { redirect_url: string | null };
export type CheckoutInput = { items: { sku: string; quantity: number }[]; email: string; shipping_address: Record<string, string>; delivery_option_id: string };

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid object');
  return value as Record<string, unknown>;
}
function text(value: unknown, max = 200): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) throw new Error('Invalid text');
  return value;
}
export function checkoutId(value: unknown): string {
  const result = text(value, 128);
  if (!/^[a-zA-Z0-9_-]+$/.test(result)) throw new Error('Invalid identifier');
  return result;
}
function money(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('Invalid money');
  return value;
}
function quantity(value: unknown): number {
  const result = money(value);
  if (result < 1 || result > 20) throw new Error('Invalid quantity');
  return result;
}
function list<T>(value: unknown, parse: (v: unknown) => T, empty = false): T[] {
  if (!Array.isArray(value) || value.length > 50 || (!empty && !value.length)) throw new Error('Invalid list');
  return value.map(parse);
}
function only(value: Record<string, unknown>, keys: string[]) {
  if (Object.keys(value).some(key => !keys.includes(key))) throw new Error('Unexpected field');
}
function environment(value: Record<string, unknown>) {
  if (value.environment !== 'test' || value.currency_code !== 'cop') throw new Error('Not sandbox COP');
}
function item(value: unknown): PricedItem {
  const v = record(value);
  return { sku: checkoutId(v.sku), title: text(v.title), unit_amount: money(v.unit_amount) };
}
function summary(value: unknown): Summary {
  const v = record(value);
  if (v.currency_code !== 'cop') throw new Error('Invalid currency');
  const items = list(v.items, line => {
    const l = record(line);
    const result = { ...item(l), quantity: quantity(l.quantity), subtotal: money(l.subtotal) };
    if (result.unit_amount * result.quantity !== result.subtotal) throw new Error('Invalid subtotal');
    return result;
  });
  const result: Summary = { items, shipping: money(v.shipping), tax: money(v.tax), total: money(v.total), currency_code: 'cop' };
  if (items.reduce((sum, line) => sum + line.subtotal, result.shipping + result.tax) !== result.total) throw new Error('Invalid total');
  return result;
}
export function parseCatalog(value: unknown): Catalog {
  const v = record(value);
  environment(v);
  return { environment: 'test', currency_code: 'cop', items: list(v.items, value => {
    const i = record(value);
    if (i.initial_stock !== 10) throw new Error('Invalid initial stock');
    return { ...item(i), available_quantity: money(i.available_quantity), initial_stock: 10 as const };
  }, true), delivery_options: list(v.delivery_options, option => {
    const o = record(option);
    return { id: checkoutId(o.id), label: text(o.label), amount: money(o.amount) };
  }, true) };
}
export function providerRedirect(value: unknown): string {
  const url = new URL(text(value, 2048));
  const checkoutPath = (url.hostname === 'www.mercadopago.com.co' && url.pathname.startsWith('/checkout/')) ||
    (url.hostname === 'www.mercadopago.com' && url.pathname.startsWith('/mco/checkout/'));
  if (url.protocol !== 'https:' || !checkoutPath || url.port || url.username || url.password || url.hash) throw new Error('Invalid provider URL');
  return url.href;
}
function baseSession(value: unknown) {
  const v = record(value);
  environment(v);
  const status = text(v.status, 24);
  if (!['pending', 'processing', 'paid', 'failed', 'cancelled', 'expired', 'refunded', 'disputed'].includes(status)) throw new Error('Invalid status');
  const totals = v.summary === null && status === 'processing' ? null : summary(v.summary);
  return { environment: 'test' as const, currency_code: 'cop' as const, checkout_id: checkoutId(v.checkout_id), status, summary: totals };
}
export function parseStarted(value: unknown): Started {
  const v = record(value);
  const base = baseSession(v);
  return { ...base, redirect_url: v.redirect_url === null ? null : providerRedirect(v.redirect_url) };
}
export function parseSession(value: unknown): Session {
  const v = record(value);
  const base = baseSession(v);
  let receipt: Receipt | null = null;
  if (base.status === 'paid' || (['refunded', 'disputed'].includes(base.status) && v.receipt !== null)) {
    const r = record(v.receipt);
    receipt = { ...summary(r), order_id: checkoutId(r.order_id), reference: text(r.reference, 128) };
    if (JSON.stringify(summary(r)) !== JSON.stringify(base.summary)) throw new Error('Receipt mismatch');
  } else if (v.receipt !== null) throw new Error('Premature receipt');
  return { ...base, receipt };
}
export function parseInput(value: unknown): CheckoutInput {
  const v = record(value);
  only(v, ['items', 'email', 'shipping_address', 'delivery_option_id']);
  const email = text(v.email, 254);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Invalid email');
  const address = record(v.shipping_address);
  const required = ['first_name', 'last_name', 'address_1', 'city', 'postal_code', 'country_code', 'phone'];
  only(address, [...required, 'province', 'address_2']);
  const shipping_address: Record<string, string> = {};
  for (const key of required) shipping_address[key] = text(address[key], key === 'address_1' ? 200 : 100);
  if (shipping_address.country_code !== 'co') throw new Error('Invalid country');
  for (const key of ['province', 'address_2']) if (address[key] !== undefined && address[key] !== '') shipping_address[key] = text(address[key]);
  const items = list(v.items, line => {
    const l = record(line);
    only(l, ['sku', 'quantity']);
    const count = quantity(l.quantity);
    if (count > 10) throw new Error('Invalid checkout quantity');
    return { sku: checkoutId(l.sku), quantity: count };
  });
  if (new Set(items.map(i => i.sku)).size !== items.length) throw new Error('Duplicate SKU');
  if (items.length !== 1) throw new Error('Select one SKU');
  return { items, email, shipping_address, delivery_option_id: checkoutId(v.delivery_option_id) };
}
