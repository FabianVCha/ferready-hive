export const contactLimits = {
  email: 254, state: 120, city: 120, street_name: 120, street_number: 32,
  neighborhood: 120, zip_code: 6, complement: 120,
} as const;

type ContactField = keyof typeof contactLimits;
export const requiredAddressFields = ["state", "city"] as const;
const optionalAddressFields = ["street_name", "street_number", "neighborhood", "zip_code", "complement"] as const;
type Address = Record<typeof requiredAddressFields[number], string> & Partial<Record<typeof optionalAddressFields[number], string>>;
export type CheckoutContact = { email: string; address: Address };

// Match the Medusa checkout schema's email format, including for native form validation.
export const checkoutEmailPattern = String.raw`(?!\.)(?!.*\.\.)([A-Za-z0-9_'+\-\.]*)[A-Za-z0-9_+\-]@([A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}`;
const emailFormat = new RegExp(`^${checkoutEmailPattern}$`);
export const checkoutPostalPattern = "[0-9]{6}";
const postalFormat = new RegExp(`^${checkoutPostalPattern}$`);

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function line(data: Record<string, unknown>, field: ContactField) {
  const value = Object.hasOwn(data, field) ? data[field] : null;
  if (typeof value !== "string" || /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(value)) return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= contactLimits[field] ? trimmed : null;
}

export function parseCheckoutContact(value: unknown): CheckoutContact | null {
  const data = record(value);
  if (!data || !Object.hasOwn(data, "address") || Object.keys(data).some(key => key !== "email" && key !== "address")) return null;
  const address = record(data.address);
  if (!address || Object.keys(address).some(key => key === "email" || !Object.hasOwn(contactLimits, key))) return null;

  const email = line(data, "email");
  const state = line(address, "state"), city = line(address, "city");
  if (!email || !emailFormat.test(email) || !state || !city) return null;
  const parsed: Address = { state, city };
  for (const field of optionalAddressFields) {
    if (!Object.hasOwn(address, field)) continue;
    const value = line(address, field);
    if (!value || (field === "zip_code" && !postalFormat.test(value))) return null;
    parsed[field] = value;
  }
  return { email, address: parsed };
}
