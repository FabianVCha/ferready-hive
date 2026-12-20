import type { MedusaContainer } from "@medusajs/framework/types";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import { isMercadoPagoAccessToken, MercadoPagoClient, MercadoPagoError } from "../lib/mercadopago/client";
import { isSellerId } from "../lib/mercadopago/order-status";
import { reconciliationInbox } from "../modules/mercadopago-webhook/inbox";
import { drainInbox } from "../modules/mercadopago-webhook/reconciliation";

export const config = { name: "mercadopago-reconciliation", schedule: "* * * * *" };

export default async function job(container: MedusaContainer) {
  const seller = process.env.MERCADOPAGO_RECONCILIATION_SELLER_ID;
  if (!seller) return;
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER);
  if (!isSellerId(seller)) { logger.error('[mercadopago:reconciliation] {"code":"reconciliation_config_invalid"}'); return; }
  const token = process.env.MERCADOPAGO_ACCESS_TOKEN;
  const client = isMercadoPagoAccessToken(token) ? new MercadoPagoClient(token) : undefined;
  try {
    await drainInbox(reconciliationInbox(container.resolve(ContainerRegistrationKeys.PG_CONNECTION)), async id => {
      if (!client) throw new MercadoPagoError("invalid_request");
      return client.getOrder(id);
    }, seller, logger);
  } catch {
    logger.error('[mercadopago:reconciliation] {"code":"db_job_failed"}');
  }
}
