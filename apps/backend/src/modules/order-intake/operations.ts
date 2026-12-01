import { IntakeError, type OperationalPatch } from "./contract";

type Current = Required<Omit<OperationalPatch, "dispatched_at" | "delivered_at" | "estimated_delivery_at">> & {
  dispatched_at: Date | null;
  delivered_at: Date | null;
  estimated_delivery_at: Date | null;
  total: number;
};

const orderTransitions = {
  received: ["confirmed", "canceled"], confirmed: ["completed", "canceled"], completed: [], canceled: [],
};
const paymentTransitions = { pending: ["paid", "failed"], failed: ["pending"], paid: [] };
const logisticsTransitions = { pending: ["dispatched"], dispatched: ["delivered"], delivered: [] };

function transition<S extends string>(graph: Record<S, string[]>, current: S, next: S) {
  if (next !== current && !graph[current].includes(next)) {
    throw new IntakeError(409, "invalid_transition", "The requested status transition is not allowed");
  }
}

export function operationalChanges(current: Current, patch: OperationalPatch) {
  const status = patch.status ?? current.status;
  const payment = patch.payment_status ?? current.payment_status;
  const logistics = patch.logistics_status ?? current.logistics_status;
  transition(orderTransitions, current.status, status);
  transition(paymentTransitions, current.payment_status, payment);
  transition(logisticsTransitions, current.logistics_status, logistics);

  if (current.status === "canceled" && Object.keys(patch).some((key) => key !== "internal_notes")) {
    throw new IntakeError(409, "order_canceled", "A canceled order only accepts internal notes");
  }
  if (status === "canceled" && (logistics !== "pending" || payment === "paid")) {
    throw new IntakeError(409, "invalid_cancellation", "Only unpaid, undispatched orders can be canceled");
  }
  if (logistics !== "pending" && status !== "confirmed" && status !== "completed") {
    throw new IntakeError(409, "order_not_confirmed", "Dispatch requires a confirmed order");
  }
  if (status === "completed" && logistics !== "delivered") {
    throw new IntakeError(409, "order_not_delivered", "Completion requires delivery");
  }

  const updatesShipment = ["carrier", "tracking_number", "dispatched_at", "estimated_delivery_at", "delivered_at"]
    .some((key) => Object.prototype.hasOwnProperty.call(patch, key));
  if (current.logistics_status === "delivered" && updatesShipment) {
    throw new IntakeError(409, "shipment_final", "Shipment identifiers and dates are final after delivery");
  }
  if ((patch.dispatched_at !== undefined && !(current.logistics_status === "pending" && logistics === "dispatched")) ||
      (patch.delivered_at !== undefined && !(current.logistics_status === "dispatched" && logistics === "delivered"))) {
    throw new IntakeError(409, "invalid_shipment_date_change", "Actual dates can only be set during their transitions");
  }

  const carrier = patch.carrier === undefined ? current.carrier : patch.carrier;
  const tracking = patch.tracking_number === undefined ? current.tracking_number : patch.tracking_number;
  const dispatched = patch.dispatched_at ? new Date(patch.dispatched_at) : current.dispatched_at;
  const delivered = patch.delivered_at ? new Date(patch.delivered_at) : current.delivered_at;
  const estimate = patch.estimated_delivery_at === undefined ? current.estimated_delivery_at :
    patch.estimated_delivery_at === null ? null : new Date(patch.estimated_delivery_at);
  if ((logistics !== "pending" && (!carrier || !tracking || !dispatched)) ||
      (logistics === "delivered" && !delivered) ||
      (dispatched && delivered && delivered < dispatched) ||
      (dispatched && estimate && estimate < dispatched)) {
    throw new IntakeError(422, "invalid_shipment", "Required shipment fields or dates are inconsistent");
  }
  const due = patch.amount_due ?? (payment === "paid" ? 0 : current.amount_due);
  if (due > current.total || (payment === "paid" && due !== 0)) {
    throw new IntakeError(422, "invalid_amount_due", "Amount due is inconsistent with the total or payment status");
  }

  return {
    ...patch, amount_due: due, dispatched_at: dispatched, delivered_at: delivered, estimated_delivery_at: estimate,
  };
}
