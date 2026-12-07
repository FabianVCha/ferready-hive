import type { CartQuote, GuestCartState } from "./cart-quote";

export const pilotCartAPI = "/api/commerce/pilot-cart";
export const pilotProductSlug = "104412-a12-rot-1";
export const storefrontCartPath = "/carrito";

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

export type PendingPilotAttempt = { quantity: number; revision: string; manual?: true };

export function parsePendingPilotAttempt(raw: string | null): PendingPilotAttempt | null {
  try {
    const attempt = JSON.parse(raw ?? "null") as Partial<PendingPilotAttempt> | null;
    if (attempt && typeof attempt.quantity === "number" && parsePilotQuantity(String(attempt.quantity))
      && typeof attempt.revision === "string" && /^[a-f0-9]{64}$/.test(attempt.revision)) {
      return { quantity: attempt.quantity, revision: attempt.revision, ...(attempt.manual === true ? { manual: true } : {}) };
    }
  } catch { /* Treat invalid browser state as an empty attempt. */ }
  return null;
}
