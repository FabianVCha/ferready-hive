import { Module } from "@medusajs/framework/utils";

// Only stores guest ownership and idempotency claims. Native Medusa owns the cart.
class CommerceCartAccessService {}

export default Module("commerceCartAccess", { service: CommerceCartAccessService });
