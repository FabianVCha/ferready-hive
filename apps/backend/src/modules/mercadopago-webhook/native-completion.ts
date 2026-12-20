import { randomUUID } from "node:crypto";
import type { MedusaContainer } from "@medusajs/framework/types";
import { ContainerRegistrationKeys, Modules, TransactionState } from "@medusajs/framework/utils";
import { ACCOUNTING_WORKFLOW, PLACEMENT_WORKFLOW } from "../../workflows/mercadopago-order-completion";
import { ATTEMPTS, type PaymentAttempt } from "./attempts";
import { MANUAL_PROVIDER, prepareApprovedOrder, wholeCop } from "./medusa-order";
import { completeApprovedAttempt, type CompletionPort, type CompletionRow } from "./order-completion";

type AmountRecord = { id: string; amount: unknown; currency_code: string };
type NativeAccounting = {
  payment_collections?: (AmountRecord & { status: string; captured_amount: unknown; payments?: (AmountRecord & {
    provider_id: string; captured_at?: unknown; canceled_at?: unknown; captures?: { id: string; amount: unknown }[];
  })[] })[];
  transactions?: (AmountRecord & { reference: string; reference_id: string })[];
};

export function checkNativeAccounting(order: NativeAccounting, amount: number) {
  const [collection] = order.payment_collections ?? [];
  const [payment] = collection?.payments ?? [];
  const [capture] = payment?.captures ?? [];
  if (order.payment_collections?.length !== 1 || collection.status !== "completed" || collection.currency_code !== "cop" ||
      wholeCop(collection.amount) !== amount || wholeCop(collection.captured_amount) !== amount ||
      collection.payments?.length !== 1 || payment.provider_id !== MANUAL_PROVIDER || payment.currency_code !== "cop" ||
      !payment.captured_at || payment.canceled_at || wholeCop(payment.amount) !== amount ||
      payment.captures?.length !== 1 || !capture.id || wholeCop(capture.amount) !== amount) return "native_accounting_unproven";

  const [transaction] = order.transactions ?? [];
  return order.transactions?.length === 1 && transaction.reference === "capture" && transaction.reference_id === capture.id &&
    transaction.currency_code === "cop" && wholeCop(transaction.amount) === amount ? "native_paid" : "native_transaction_unproven";
}

export async function drainOrderCompletions(scope: MedusaContainer) {
  const db = scope.resolve(ContainerRegistrationKeys.PG_CONNECTION);
  const query = scope.resolve(ContainerRegistrationKeys.QUERY);
  const engine = scope.resolve(Modules.WORKFLOW_ENGINE);
  const logger = scope.resolve(ContainerRegistrationKeys.LOGGER);
  const due = await db<CompletionRow>(ATTEMPTS).where({ state: "approved" }).whereNull("completion_finished_at")
    .where("completion_next_at", "<=", db.fn.now()).orderBy(["completion_next_at", "approved_at", "external_reference"]).limit(5);
  const rowFor = (attempt: PaymentAttempt) => db<CompletionRow>(ATTEMPTS)
    .where({ external_reference: attempt.external_reference, state: "approved" }).whereNull("completion_finished_at");
  const defer = () => new Date(Date.now() + 5 * 60_000);

  async function linkedOrder(attempt: PaymentAttempt, orderId: string, fields: string[]) {
    const { data: links } = await query.graph({ entity: "order_cart", fields: ["cart_id", "order_id"],
      filters: { cart_id: attempt.cart_id } });
    if (links.length !== 1 || links[0].order_id !== orderId) return;
    const { data: orders } = await query.graph({ entity: "order", fields: ["id", "currency_code", "total", "shipping_total", ...fields],
      filters: { id: orderId } });
    const [order] = orders;
    if (orders.length === 1 && order.id === orderId && order.currency_code === "cop" &&
        wholeCop(order.shipping_total) === 0 && wholeCop(order.total) === wholeCop(attempt.expected_amount)) return order;
  }

  const run = async (workflowId: string, attempt: PaymentAttempt, orderId: string) => {
    await engine.run(workflowId, { transactionId: orderId, input: { reference: attempt.external_reference, orderId }, logOnError: false });
  };

  const port: CompletionPort = {
    preflight: attempt => prepareApprovedOrder(scope, attempt),
    async arm(attempt) {
      const orderId = `order_${randomUUID()}`;
      const updated = await rowFor(attempt).whereNull("completion_order_id")
        .update({ completion_order_id: orderId, completion_next_at: defer(), completion_code: "placement_started" });
      return updated === 1 ? orderId : undefined;
    },
    async place(attempt, orderId) {
      // Same cart lock as Medusa cart workflows. The stored workflow revalidates inside it and
      // copies only verified economics/contact, not mutable cart adjustments or metadata.
      await scope.resolve(Modules.LOCKING).execute(attempt.cart_id, () => run(PLACEMENT_WORKFLOW, attempt, orderId), { timeout: 30 });
    },
    async placement(attempt, orderId) {
      if (!await linkedOrder(attempt, orderId, [])) {
        const { data } = await query.graph({ entity: "order", fields: ["id"], filters: { id: orderId } });
        return data.length === 1 && data[0].id === orderId ? "native_order_unlinked" : "native_order_unproven";
      }
      const { data: carts } = await query.graph({ entity: "cart", fields: ["id", "completed_at", "payment_collection.id"],
        filters: { id: attempt.cart_id } });
      if (carts.length !== 1 || !carts[0].completed_at || carts[0].payment_collection?.id) return "native_placement_unproven";
      const executions = await engine.listWorkflowExecutions({ workflow_id: PLACEMENT_WORKFLOW, transaction_id: orderId },
        { select: ["state"] });
      return executions.length === 1 && executions[0].state === TransactionState.DONE ? "ready" : "native_placement_unproven";
    },
    async armAccounting(attempt, orderId) {
      return (await rowFor(attempt).where({ completion_order_id: orderId }).whereNull("completion_accounting_at")
        .update({ completion_accounting_at: db.fn.now(), completion_next_at: defer(), completion_code: "accounting_started" })) === 1;
    },
    account: (attempt, orderId) => run(ACCOUNTING_WORKFLOW, attempt, orderId),
    async prove(attempt, orderId) {
      const order = await linkedOrder(attempt, orderId, ["payment_collections.id", "payment_collections.amount",
        "payment_collections.currency_code", "payment_collections.status", "payment_collections.captured_amount",
        ...["id", "amount", "currency_code", "provider_id", "captured_at", "canceled_at", "captures.id", "captures.amount"]
          .map(field => `payment_collections.payments.${field}`),
        "transactions.id", "transactions.amount", "transactions.currency_code", "transactions.reference", "transactions.reference_id",
      ]);
      if (!order) return { code: "native_order_unproven" };
      const amount = wholeCop(attempt.expected_amount);
      const code = amount ? checkNativeAccounting(order as NativeAccounting, amount) : "native_accounting_unproven";
      return code === "native_paid" ? { code, orderId } : { code };
    },
  };

  for (const attempt of due) {
    const orderId = attempt.completion_order_id;
    const intent = orderId ? { orderId, accounting: !!attempt.completion_accounting_at } : undefined;
    try {
      const outcome = await completeApprovedAttempt(attempt, intent, port);
      if (outcome.code === "completion_claim_lost") continue;
      if (outcome.code === "native_paid") {
        await rowFor(attempt).where({ completion_order_id: outcome.orderId }).whereNotNull("completion_accounting_at")
          .update({ completion_finished_at: db.fn.now(), completion_code: outcome.code });
      } else {
        const updated = await rowFor(attempt).update({ completion_next_at: defer(), completion_code: outcome.code });
        if (updated && attempt.completion_code !== outcome.code) {
          logger.error(`[mercadopago:completion] ${JSON.stringify({ code: outcome.code, reference: attempt.external_reference })}`);
        }
      }
    } catch {
      logger.error(`[mercadopago:completion] ${JSON.stringify({ code: "completion_run_failed", reference: attempt.external_reference })}`);
    }
  }
}
