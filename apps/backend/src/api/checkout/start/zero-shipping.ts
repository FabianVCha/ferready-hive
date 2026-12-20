import { BigNumber } from "@medusajs/framework/utils";

type ShippingAdapter = {
  list: () => Promise<unknown>;
  add: (optionId: string) => Promise<void>;
  read: () => Promise<unknown>;
};

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function isZero(value: unknown): boolean {
  const amount = value instanceof BigNumber ? value.raw?.value : value;
  return amount === 0 || (typeof amount === "string" && /^0(?:\.0+)?$/.test(amount));
}

export function hasZeroShipping(cart: unknown, optionId: string): boolean {
  const { shipping_methods, shipping_total } = fields(cart);
  if (!isZero(shipping_total) || !Array.isArray(shipping_methods) || shipping_methods.length !== 1) return false;
  const method = fields(shipping_methods[0]);
  return method.shipping_option_id === optionId && isZero(method.amount);
}

export async function prepareZeroShipping(optionId: string, cart: unknown, native: ShippingAdapter): Promise<boolean> {
  if (!/^so_[A-Za-z0-9_-]{1,100}$/.test(optionId)) return false;
  const options = await native.list();
  if (!Array.isArray(options)) return false;
  const matches = options.map(fields).filter(option => option.id === optionId);
  if (matches.length !== 1 || !isZero(fields(matches[0].calculated_price).calculated_amount)) return false;
  if (hasZeroShipping(cart, optionId)) return true;
  // Never replace a different method or repair an unexpected paid total during payment initiation.
  const { shipping_methods, shipping_total } = fields(cart);
  if (!isZero(shipping_total) || !Array.isArray(shipping_methods) || shipping_methods.length !== 0) return false;
  await native.add(optionId);
  return hasZeroShipping(await native.read(), optionId);
}
