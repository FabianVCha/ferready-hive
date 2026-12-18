import type { UpdateCartDataDTO } from "@medusajs/framework/types";
import { z } from "zod";

function line(max: number) {
  return z.string().refine(value => !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(value)).trim().min(1).max(max);
}

const contactSchema = z.strictObject({
  email: line(254).pipe(z.email()),
  address: z.strictObject({
    state: line(120),
    city: line(120),
    // TODO(shipping): Revisit the required address fields before enabling delivery or shipping quotes.
    street_name: line(120).optional(),
    street_number: line(32).optional(),
    neighborhood: line(120).optional(),
    zip_code: line(6).regex(/^[0-9]{6}$/).optional(),
    complement: line(120).optional(),
  }),
});

export type CheckoutContact = z.infer<typeof contactSchema>;

export function parseCheckoutContact(body: unknown): CheckoutContact | null {
  const result = contactSchema.safeParse(body);
  return result.success ? result.data : null;
}

export function cartContact({ email, address }: CheckoutContact): Pick<UpdateCartDataDTO, "email" | "shipping_address"> {
  const { state, city, street_name, street_number, neighborhood, zip_code, complement } = address;
  const street = [street_name, street_number].filter(Boolean).join(" ");
  const detail = [neighborhood, complement].filter(Boolean).join(", ");
  return {
    email,
    shipping_address: {
      country_code: "co",
      province: state,
      city,
      ...(street ? { address_1: street } : {}),
      ...(detail ? { address_2: detail } : {}),
      ...(zip_code ? { postal_code: zip_code } : {}),
    },
  };
}
