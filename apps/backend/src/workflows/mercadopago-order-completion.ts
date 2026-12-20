import {
  authorizePaymentSessionStep, capturePaymentWorkflow, confirmVariantInventoryWorkflow, createOrdersStep,
  createOrderPaymentCollectionWorkflow, createPaymentSessionStep, createRemoteLinkStep, emitEventStep,
  reserveInventoryStep, updateCartsStep,
} from "@medusajs/medusa/core-flows";
import { ContainerRegistrationKeys, Modules, OrderWorkflowEvents, ReservationItemWorkflowEvents } from "@medusajs/framework/utils";
import { createStep, createWorkflow, StepResponse, transform, WorkflowResponse } from "@medusajs/framework/workflows-sdk";
import { ATTEMPTS } from "../modules/mercadopago-webhook/attempts";
import { MANUAL_PROVIDER, prepareApprovedOrder, wholeCop } from "../modules/mercadopago-webhook/medusa-order";
import { isApprovedAttempt, type CompletionRow } from "../modules/mercadopago-webhook/order-completion";

export const PLACEMENT_WORKFLOW = "ferready-mercadopago-place-order";
export const ACCOUNTING_WORKFLOW = "ferready-mercadopago-record-payment";
const retentionTime = 7 * 24 * 60 * 60;
export type CompletionWorkflowInput = { reference: string; orderId: string };

const loadPlacement = createStep("load-verified-mercadopago-snapshot", async (input: CompletionWorkflowInput, { container }) => {
  const db = container.resolve(ContainerRegistrationKeys.PG_CONNECTION);
  const attempt = await db<CompletionRow>(ATTEMPTS).where({ external_reference: input.reference,
    state: "approved", completion_order_id: input.orderId }).whereNull("completion_accounting_at").first();
  if (!isApprovedAttempt(attempt)) throw new Error("attempt_not_approved");
  const prepared = await prepareApprovedOrder(container, attempt, true);
  if (prepared.code !== "preflight_checks_passed") throw new Error(prepared.code);
  // The installed Order module preserves explicit IDs in createOrders. Retain it before invocation so
  // even an order committed before links/workflow checkpoint can be located without a metadata scan.
  const orders = [{ ...prepared.order, id: input.orderId }];
  return new StepResponse({ orders, cartId: attempt.cart_id, variants: prepared.variants,
    salesChannelId: attempt.cart_snapshot.sales_channel_id });
});

export const placeMercadoPagoOrder = createWorkflow({ name: PLACEMENT_WORKFLOW, store: true, retentionTime }, (input: CompletionWorkflowInput) => {
  const prepared = loadPlacement(input);
  const orders = createOrdersStep(prepared.orders);
  const inventoryInput = transform({ orders, prepared }, ({ orders, prepared }) => {
    const items = orders[0]?.items;
    if (!items?.length) throw new Error("native_order_unproven");
    return { sales_channel_id: prepared.salesChannelId, variants: prepared.variants,
      items: items.map(({ id, variant_id, quantity }) => {
        if (!variant_id) throw new Error("native_order_unproven");
        return { id, variant_id, quantity };
      }),
    };
  });
  const inventory = confirmVariantInventoryWorkflow.runAsStep({ input: inventoryInput });
  const reservations = reserveInventoryStep(inventory);
  const links = transform({ orders, prepared }, ({ orders, prepared }) => [{
    [Modules.ORDER]: { order_id: orders[0].id }, [Modules.CART]: { cart_id: prepared.cartId },
  }]);
  createRemoteLinkStep(links);
  updateCartsStep(transform(prepared, ({ cartId }) => [{ id: cartId, completed_at: new Date() }]));
  emitEventStep({ eventName: ReservationItemWorkflowEvents.CREATED, data: transform({ reservations, orders },
    ({ reservations, orders }) => reservations.map(({ id }) => ({ id, order_id: orders[0].id }))) });
  return new WorkflowResponse(transform({ orders }, ({ orders }) => ({ id: orders[0].id })));
});

const loadAccounting = createStep("load-verified-mercadopago-amount", async (input: CompletionWorkflowInput, { container }) => {
  const db = container.resolve(ContainerRegistrationKeys.PG_CONNECTION);
  const attempt = await db<CompletionRow>(ATTEMPTS).where({ external_reference: input.reference,
    state: "approved", completion_order_id: input.orderId }).whereNotNull("completion_accounting_at")
    .whereNull("completion_finished_at").first();
  const amount = wholeCop(attempt?.expected_amount);
  if (!isApprovedAttempt(attempt) || !amount || attempt.currency !== "COP") throw new Error("attempt_not_approved");
  return new StepResponse({ amount, order_id: input.orderId });
});

export const recordMercadoPagoPayment = createWorkflow({ name: ACCOUNTING_WORKFLOW, store: true, retentionTime }, (input: CompletionWorkflowInput) => {
  const data = loadAccounting(input);
  // Order-only collection: never link it to the checkout cart or enable the manual provider in the region.
  // These writes must not be compensated after a local capture that may already have committed.
  const collections = createOrderPaymentCollectionWorkflow.runAsStep({ input: data }).config({ noCompensation: true });
  const session = createPaymentSessionStep(transform({ collections, data }, ({ collections, data }) => ({
    payment_collection_id: collections[0].id, currency_code: "cop", provider_id: MANUAL_PROVIDER, amount: data.amount,
  }))).config({ noCompensation: true });
  const payment = authorizePaymentSessionStep({ id: session.id }).config({ noCompensation: true });
  const captured = capturePaymentWorkflow.runAsStep({ input: transform({ payment, data }, ({ payment, data }) => {
    if (!payment?.id || payment.provider_id !== MANUAL_PROVIDER) throw new Error("native_accounting_unproven");
    return { payment_id: payment.id, amount: data.amount };
  }) }).config({ noCompensation: true });
  emitEventStep({ eventName: OrderWorkflowEvents.PLACED, data: transform({ captured, data }, ({ captured, data }) => {
    if (!captured?.captured_at) throw new Error("native_accounting_unproven");
    return { id: data.order_id };
  }) });
  return new WorkflowResponse(captured);
});
