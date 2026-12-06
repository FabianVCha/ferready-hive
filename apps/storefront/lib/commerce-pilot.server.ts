import "server-only";

import { approvedCatalog, usesApprovedCatalog } from "./approved-catalog";
import { isDemoEnabled } from "./prototype.mjs";
import { cartQuoteConfig, nativeGuestCart, ownedCartIdPattern, prepareCartQuote } from "./cart-quote.server";
import { parsePilotQuantity } from "./commerce-pilot";

const pilotSlug = "104412-a12-rot-1";
export const pilotOwnerCookie = "ferready-commerce-pilot-guest";
export const pilotCartCookie = "ferready-commerce-pilot-cart";
export const pilotOwnerPattern = /^[a-f0-9]{64}$/;

export function commercialPilot() {
  if (process.env.FERREADY_COMMERCE_PILOT_SLUG !== pilotSlug || !usesApprovedCatalog
    || isDemoEnabled(process.env.FERREADY_DEMO)) return null;
  const config = cartQuoteConfig();
  const product = approvedCatalog.products.find(({ handle }) => handle === pilotSlug);
  return config && product ? { config, product } : null;
}

type Pilot = NonNullable<ReturnType<typeof commercialPilot>>;

export function preparePilotSelection(pilot: Pilot, quantity: number) {
  const { config, product } = pilot;
  return prepareCartQuote(config, [{ slug: product.handle, quantity }], new Map([[product.handle, product.reference]]));
}

export async function readOwnedPilotCart(pilot: Pilot, owner: string | undefined, stored: string | undefined) {
  if (!owner || !pilotOwnerPattern.test(owner) || !stored) return null;
  const [id, value, extra] = stored.split(".");
  const quantity = parsePilotQuantity(value ?? null);
  if (!ownedCartIdPattern.test(id) || !quantity || extra !== undefined) return null;
  const selection = preparePilotSelection(pilot, quantity);
  return selection ? { quantity, ...await nativeGuestCart(pilot.config, selection, owner, { mode: "read", cartId: id }) } : null;
}
