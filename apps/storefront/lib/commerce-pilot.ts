import type { CartQuote, GuestCartState } from "./cart-quote";

export const pilotCartAPI = "/api/commerce/pilot-cart";
export const pilotCartPath = "/carrito/comercial";

export function parsePilotQuantity(value: string | null) {
  return value && /^(?:[1-9]\d?|100)$/.test(value) ? Number(value) : null;
}

export type PilotCartReply = {
  quote?: CartQuote;
  revision?: string;
  guestCart?: GuestCartState;
  reconfirm?: true;
  recovery?: "manual";
};
