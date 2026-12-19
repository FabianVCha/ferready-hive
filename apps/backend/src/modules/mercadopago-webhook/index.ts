import { Module } from "@medusajs/framework/utils";

// The module owns the migration; ingress writes through the shared PG connection.
class MercadoPagoWebhookService {}

export default Module("mercadoPagoWebhook", { service: MercadoPagoWebhookService });
