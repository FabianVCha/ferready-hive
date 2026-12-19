import { MercadoPagoError } from "../../lib/mercadopago/client";
import { decideOrder, inspectOrder, type Decision, type ExpectedOrder } from "../../lib/mercadopago/order-status";

export type DeliveryClaim = { delivery_id: string; provider_order_id: string; lease_id: string; retry_count: number };
export type Outcome = Decision | { code: "canonical_invalid" } |
  { code: "provider_not_found" | "provider_auth" | "provider_rate_limited" | "provider_unavailable" | "provider_invalid_response";
    retry: true; retryAfterSeconds?: number } | { code: "provider_http_error" };
export type FinishCheck = { outcome: Outcome } |
  { id: string; reference: string; evaluate: (attempt: ExpectedOrder | null) => Outcome };
export type FinishResult = { code: Outcome["code"] | "already_approved" | "terminal_conflict" | "payment_identity_conflict";
  disposition: "done" | "retry" | "exhausted"; retries: number };
export type InboxRepository = {
  claim: () => Promise<DeliveryClaim | null>;
  finish: (claim: DeliveryClaim, check: FinishCheck) => Promise<FinishResult | null>;
};
type Logger = Record<"info" | "warn" | "error", (message: string) => void>;

function providerFailure(error: unknown): Outcome {
  if (!(error instanceof MercadoPagoError) || error.code === "unavailable") return { code: "provider_unavailable", retry: true };
  if (error.code === "invalid_request" || error.status === 401 || error.status === 403) return { code: "provider_auth", retry: true };
  if (error.code === "invalid_response") return { code: "provider_invalid_response", retry: true };
  if (error.status === 404) return { code: "provider_not_found", retry: true };
  if (error.status === 429) return { code: "provider_rate_limited", retry: true,
    ...(error.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: error.retryAfterSeconds }) };
  if (error.status === 408 || (error.status ?? 0) >= 500) return { code: "provider_unavailable", retry: true };
  return { code: "provider_http_error" };
}

async function checkOrder(getOrder: (id: string) => Promise<unknown>, claim: DeliveryClaim, seller: string): Promise<FinishCheck> {
  let data: unknown;
  try { data = await getOrder(claim.provider_order_id); }
  catch (error) { return { outcome: providerFailure(error) }; }
  const proof = inspectOrder(data, claim.provider_order_id);
  if (!("order" in proof)) return { outcome: proof };
  const { order } = proof;
  return { id: order.id, reference: order.reference, evaluate: attempt => decideOrder(order, attempt, seller) };
}

export async function drainInbox(repo: InboxRepository, getOrder: (id: string) => Promise<unknown>, seller: string, logger: Logger) {
  for (let i = 0; i < 5; i++) {
    let claim: DeliveryClaim | null;
    try { claim = await repo.claim(); }
    catch { logger.error('[mercadopago:reconciliation] {"code":"db_claim_failed"}'); return; }
    if (!claim) return;
    const log = (level: keyof Logger, fields: Record<string, string | number>) =>
      logger[level](`[mercadopago:reconciliation] ${JSON.stringify({ delivery: claim.delivery_id, ...fields })}`);
    const check = await checkOrder(getOrder, claim, seller);
    let result: FinishResult | null;
    try { result = await repo.finish(claim, check); }
    catch { log("error", { code: "db_finish_failed" }); continue; }
    if (!result) { log("warn", { code: "lease_lost" }); continue; }
    const { code, disposition } = result;
    const level = disposition === "exhausted" || code.startsWith("provider_") ? "error" :
      code === "approved" || code === "already_approved" || code === "pending" ? "info" : "warn";
    log(level, result);
  }
}
