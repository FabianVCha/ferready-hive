import { z } from "zod";
import { CheckoutError } from "./config";
import { readTestCatalog } from "./catalog";
const text = z.string().trim().min(1).max(200);
export const startSchema = z.object({
  items: z.array(z.object({ sku: text, quantity: z.number().int().min(1).max(10) }).strict()).length(1),
  email: z.string().email().max(254),
  delivery_option_id: text,
  shipping_address: z.object({
    first_name: text, last_name: text, address_1: text, city: text,
    postal_code: text, country_code: z.literal("co"), phone: text,
    province: text.optional(), address_2: text.optional(),
  }).strict(),
}).strict();
export type StartInput = z.infer<typeof startSchema>;
export function parseInput(body: unknown): StartInput {
  const result = startSchema.safeParse(body);
  if (!result.success || !readTestCatalog().some(item => item.sku === result.data.items[0].sku)) {
    throw new CheckoutError("invalid_input", 400, "Invalid sandbox checkout input.");
  }
  return result.data;
}
