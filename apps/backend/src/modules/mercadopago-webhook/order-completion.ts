import type { PaymentAttempt } from "./attempts";

export type PreflightFailure = "attempt_not_approved" | "cart_snapshot_mismatch" | "native_order_exists" |
  "native_payment_collection_exists" | "shipping_method_missing" | "shipping_profile_mismatch" |
  "manual_provider_enabled" | "preflight_unavailable";

type ProofFailure = "native_order_unproven" | "native_order_unlinked" | "native_placement_unproven" | "native_accounting_unproven" |
  "native_transaction_unproven";

type Outcome = { code: PreflightFailure | ProofFailure | "completion_claim_lost" } |
  { code: "native_paid"; orderId: string };

export type CompletionIntent = { orderId: string; accounting: boolean };
export type CompletionRow = PaymentAttempt & {
  completion_order_id: string | null;
  completion_accounting_at: Date | null;
  completion_finished_at: Date | null;
  completion_next_at: Date;
  completion_code: string | null;
};

export interface CompletionPort {
  preflight(attempt: PaymentAttempt): Promise<{ code: PreflightFailure | "preflight_checks_passed" }>;
  arm(attempt: PaymentAttempt): Promise<string | undefined>;
  place(attempt: PaymentAttempt, orderId: string): Promise<void>;
  placement(attempt: PaymentAttempt, orderId: string): Promise<"ready" | ProofFailure>;
  armAccounting(attempt: PaymentAttempt, orderId: string): Promise<boolean>;
  account(attempt: PaymentAttempt, orderId: string): Promise<void>;
  prove(attempt: PaymentAttempt, orderId: string): Promise<Outcome>;
}

export function isApprovedAttempt(attempt?: PaymentAttempt): attempt is PaymentAttempt {
  return !!attempt && attempt.state === "approved" && !!attempt.approved_at && !!attempt.provider_order_id_raw &&
    attempt.provider_order_id === attempt.provider_order_id_raw.toLowerCase() && !!attempt.provider_payment_id;
}

export async function completeApprovedAttempt(attempt: PaymentAttempt, intent: CompletionIntent | undefined,
  port: CompletionPort): Promise<Outcome> {
  if (!isApprovedAttempt(attempt)) return { code: "attempt_not_approved" };

  let orderId = intent?.orderId;
  if (!orderId) {
    const { code } = await port.preflight(attempt);
    if (code !== "preflight_checks_passed") return { code };
    orderId = await port.arm(attempt);
    if (!orderId) return { code: "completion_claim_lost" };
    try { await port.place(attempt, orderId); } catch { /* Inspect durable evidence, not the thrown error. */ }
  }

  if (!intent?.accounting) {
    const placement = await port.placement(attempt, orderId);
    if (placement !== "ready") return { code: placement };
    if (!await port.armAccounting(attempt, orderId)) return { code: "completion_claim_lost" };
    try { await port.account(attempt, orderId); } catch { /* Never replay an uncertain local capture. */ }
  }

  return port.prove(attempt, orderId);
}
