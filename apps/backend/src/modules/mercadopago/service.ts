import { AbstractPaymentProvider, ContainerRegistrationKeys } from "@medusajs/framework/utils";
import type { Knex } from "@medusajs/framework/mikro-orm/knex";
import type {
  InitiatePaymentInput, InitiatePaymentOutput, AuthorizePaymentInput, AuthorizePaymentOutput,
  CapturePaymentInput, CapturePaymentOutput, CancelPaymentInput, CancelPaymentOutput,
  DeletePaymentInput, DeletePaymentOutput, GetPaymentStatusInput, GetPaymentStatusOutput,
  RefundPaymentInput, RefundPaymentOutput, RetrievePaymentInput, RetrievePaymentOutput,
  UpdatePaymentInput, UpdatePaymentOutput, ProviderWebhookPayload, WebhookActionResult,
} from "@medusajs/framework/types";
import { MercadoPagoClient, ExpectedPayment } from "./client";
import { CheckoutError, sandboxConfig, toMinor } from "../checkout-test/config";

export default class MercadoPagoProvider extends AbstractPaymentProvider {
  static identifier = "mercadopago";
  private client = new MercadoPagoClient();
  constructor(container: Record<string, unknown>, options: Record<string, unknown>) { super(container, options); }

  private async bind(data: Record<string, unknown> | undefined, dispatch = false) {
    sandboxConfig();
    const expected = this.expected(data);
    const db = this.container[ContainerRegistrationKeys.PG_CONNECTION] as Knex;
    if (!db || typeof data?.session_id !== "string") throw new CheckoutError("invalid", 400, "Native checkout binding is required.");
    const attempt = await db("checkout_test_attempt").where({ id: expected.checkout_id }).first();
    if (!attempt || attempt.summary?.total !== expected.amount_minor || !attempt.cart_id ||
        !attempt.preference_sent || (!dispatch && attempt.session_id !== data.session_id)) {
      throw new CheckoutError("invalid", 400, "Native checkout binding mismatch.");
    }
    if (dispatch) {
      const claimed = await db("checkout_test_attempt").where({ id: attempt.id, provider_dispatched: false })
        .update({ provider_dispatched: true }).returning("id");
      if (!claimed.length) throw new CheckoutError("in_progress", 409, "Preference dispatch already attempted.");
    }
    return expected;
  }

  private expected(data: Record<string, unknown> | undefined): ExpectedPayment {
    if (!data || typeof data.checkout_id !== "string" || !Number.isSafeInteger(data.amount_minor) ||
        Number(data.amount_minor) <= 0 || data.currency_code !== "cop") {
      throw new CheckoutError("invalid", 400, "A server-created sandbox checkout is required.");
    }
    return data as ExpectedPayment;
  }

  async initiatePayment(input: InitiatePaymentInput): Promise<InitiatePaymentOutput> {
    const expected = this.expected(input.data);
    if (input.currency_code !== "cop" || toMinor(input.amount) !== expected.amount_minor) {
      throw new CheckoutError("invalid", 400, "Payment collection amount mismatch.");
    }
    await this.bind(input.data, true);
    const preference = await this.client.createPreference(expected);
    return { id: preference.id, data: { ...expected, session_id: input.data!.session_id, preference_id: preference.id, redirect_url: preference.redirect_url } };
  }

  private async lookup(data: Record<string, unknown> | undefined) {
    const expected = await this.bind(data);
    if (!data?.payment_id) throw new CheckoutError("invalid", 400, "Verified payment is required.");
    return this.client.verifyPayment(await this.client.getPayment(String(data.payment_id)), expected);
  }

  async authorizePayment(input: AuthorizePaymentInput): Promise<AuthorizePaymentOutput> {
    const payment = await this.lookup(input.data);
    if (payment.status !== "approved") throw new CheckoutError("not_paid", 409, "Payment is not approved.");
    return { status: "captured", data: { ...input.data, payment_id: String(payment.id) } };
  }
  async capturePayment(input: CapturePaymentInput): Promise<CapturePaymentOutput> {
    await this.authorizePayment(input);
    return { data: input.data };
  }
  async getPaymentStatus(input: GetPaymentStatusInput): Promise<GetPaymentStatusOutput> {
    if (!input.data?.payment_id) return { status: "pending" };
    const payment = await this.lookup(input.data);
    return { status: payment.status === "approved" ? "captured" : payment.status === "rejected" ? "error" :
      ["cancelled", "refunded", "charged_back"].includes(payment.status) ? "canceled" : "pending" };
  }
  async retrievePayment(input: RetrievePaymentInput): Promise<RetrievePaymentOutput> {
    const payment = await this.lookup(input.data);
    return { data: { ...input.data, remote_status: payment.status } };
  }
  async updatePayment(input: UpdatePaymentInput): Promise<UpdatePaymentOutput> {
    const expected = this.expected(input.data);
    if (input.currency_code !== "cop" || toMinor(input.amount) !== expected.amount_minor) {
      throw new CheckoutError("invalid", 400, "Sandbox payment collections are immutable.");
    }
    await this.lookup(input.data);
    return { data: input.data };
  }
  async deletePayment(input: DeletePaymentInput): Promise<DeletePaymentOutput> { return { data: input.data }; }
  async cancelPayment(_input: CancelPaymentInput): Promise<CancelPaymentOutput> {
    throw new CheckoutError("unavailable", 503, "Remote cancellation requires separate operator authorization.");
  }
  async refundPayment(_input: RefundPaymentInput): Promise<RefundPaymentOutput> {
    throw new CheckoutError("unavailable", 503, "Remote refunds require separate operator authorization.");
  }
  async getWebhookActionAndData(_payload: ProviderWebhookPayload["payload"]): Promise<WebhookActionResult> {
    // Native /hooks/payment drops query parameters needed by MP's signed manifest.
    // Only /checkout-test/notifications may dispatch verified native completion.
    throw new CheckoutError("invalid", 400, "Use the signed checkout-test notification endpoint.");
  }
}
