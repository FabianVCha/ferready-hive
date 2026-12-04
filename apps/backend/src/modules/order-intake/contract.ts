import { z } from "@medusajs/framework/zod";

export class IntakeError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export const identifier = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/);
const text = (max: number) => z.string().trim().min(1).max(max)
  .refine((value) => !value.includes("\0") && !/[\uD800-\uDFFF]/u.test(value), "Invalid text");
const phone = z.string().trim().regex(/^\+?[0-9 ()-]{5,32}$/).refine((value) => /\d{5}/.test(value.replace(/\D/g, "")));
const email = z.string().trim().max(254).pipe(z.email());
const money = z.number().int().min(0).max(1_000_000_000_000);
const date = z.iso.datetime({ offset: true, precision: 0 });
const paymentStatus = z.enum(["pending", "paid", "failed"]);
const logisticsStatus = z.enum(["pending", "dispatched", "delivered"]);
const orderStatus = z.enum(["received", "confirmed", "completed", "canceled"]);

const line = z.strictObject({
  product_id: identifier.optional(),
  sku: text(100),
  name: text(200),
  variant: text(200).optional(),
  quantity: z.number().int().min(1).max(10_000),
  unit_price: money,
  discount: money.default(0),
  total: money,
});

export const orderCreated = z.strictObject({
  type: z.literal("order.created"),
  event_id: identifier.optional(),
  order: z.strictObject({
    external_id: identifier,
    number: identifier,
    recipient: z.strictObject({
      first_name: text(100), last_name: text(100), phone,
      alternate_phone: phone.optional(), email: email.optional(),
    }),
    buyer: z.strictObject({ name: text(200), email: email.optional(), phone: phone.optional() }).optional(),
    address: z.strictObject({
      country: z.string().regex(/^[A-Z]{2}$/),
      region: text(120), city: text(120), address_1: text(220),
      complement: text(120).optional(), neighborhood: text(120).optional(),
      postal_code: text(20).optional(), instructions: text(500).optional(),
    }),
    currency: z.literal("COP"),
    subtotal: money,
    discount: money.default(0),
    shipping: money.default(0),
    tax: money.default(0),
    total: money,
    payment_method: identifier,
    payment_status: paymentStatus,
    amount_due: money,
    items: z.array(line).min(1).max(100),
  }),
});

export type CreatedEvent = z.infer<typeof orderCreated>;

export function validateTotals(order: CreatedEvent["order"]) {
  let subtotal = 0n;
  let discounts = 0n;
  for (const item of order.items) {
    const gross = BigInt(item.quantity) * BigInt(item.unit_price);
    const discount = BigInt(item.discount);
    if (discount > gross || gross - discount !== BigInt(item.total)) {
      throw new IntakeError(422, "invalid_totals", "A line total does not match quantity, price and discount");
    }
    subtotal += gross;
    discounts += discount;
  }
  if (subtotal !== BigInt(order.subtotal) || discounts > BigInt(order.discount) ||
      order.discount > order.subtotal ||
      subtotal - BigInt(order.discount) + BigInt(order.shipping) + BigInt(order.tax) !== BigInt(order.total) ||
      order.amount_due > order.total || (order.payment_status === "paid" && order.amount_due !== 0)) {
    throw new IntakeError(422, "invalid_totals", "Order totals or amount due are inconsistent");
  }
}

const page = (max: number) => z.string().regex(/^(0|[1-9]\d{0,6})$/)
  .transform(Number).pipe(z.number().int().min(0).max(max));

export const orderFilters = z.strictObject({
  number: identifier.optional(),
  source: identifier.optional(),
  project_id: identifier.optional(),
  sales_channel_id: identifier.optional(),
  status: orderStatus.optional(),
  payment_status: paymentStatus.optional(),
  logistics_status: logisticsStatus.optional(),
  created_from: date.optional(),
  created_before: date.optional(),
  limit: page(100).pipe(z.number().min(1)).default(25),
  offset: page(10_000).default(0),
}).refine((filters) => !filters.created_from || !filters.created_before ||
  Date.parse(filters.created_from) < Date.parse(filters.created_before));

export const operationalPatch = z.strictObject({
  status: orderStatus.optional(),
  payment_status: paymentStatus.optional(),
  amount_due: money.optional(),
  logistics_status: logisticsStatus.optional(),
  carrier: text(120).nullable().optional(),
  tracking_number: text(120).nullable().optional(),
  dispatched_at: date.optional(),
  estimated_delivery_at: date.nullable().optional(),
  delivered_at: date.optional(),
  delivery_issue: text(500).nullable().optional(),
  internal_notes: text(2000).nullable().optional(),
}).refine((patch) => Object.keys(patch).length > 0);

export type OrderFilters = z.infer<typeof orderFilters>;
export type OperationalPatch = z.infer<typeof operationalPatch>;
