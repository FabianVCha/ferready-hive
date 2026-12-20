import type { MedusaContainer } from "@medusajs/framework/types";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import { drainOrderCompletions } from "../modules/mercadopago-webhook/native-completion";

export const config = { name: "mercadopago-order-completion", schedule: "* * * * *" };

export default async function job(container: MedusaContainer) {
  try {
    await drainOrderCompletions(container);
  } catch {
    container.resolve(ContainerRegistrationKeys.LOGGER).error('[mercadopago:completion] {"code":"completion_job_failed"}');
  }
}
