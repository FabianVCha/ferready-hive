import { buildOrder, MercadoPagoClient, type CreateOrderRequest } from "../client";

const snapshot = {
  attemptId: "attempt_fixture",
  total: 20000,
  payerEmail: "buyer@example.com",
  lines: [{ title: "Test product", quantity: 2, unitPrice: 10000 }],
};
const key = "92fda44d-5ecb-47fa-9ef7-037d370a3d8a";
const result = {
  id: "ORDTST01KS5AJ6HTK2HRQ3XJ3C2JCKP9",
  status: "created",
  checkout_url: "https://www.mercadopago.com.co/checkout/v1/redirect?order_id=ORDTST01KS5AJ6HTK2HRQ3XJ3C2JCKP9",
  external_reference: "attempt_fixture",
  total_amount: "20000.00",
  currency: "COP",
};
const transport = () => jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();

describe("Mercado Pago Checkout Pro Orders", () => {
  it("posts the typed COP order and returns only the order identifier and public checkout data", async () => {
    const order = buildOrder(snapshot);
    expect(order).toEqual({
      type: "online", processing_mode: "manual", total_amount: "20000.00",
      external_reference: "attempt_fixture", payer: { email: "buyer@example.com" },
      items: [{ title: "Test product", quantity: 2, unit_price: "10000.00" }],
    });
    const send = transport().mockResolvedValue(Response.json({ ...result, client_token: "not-for-redirect" }));
    await expect(new MercadoPagoClient("fixture-token", send).createOrder(order, key)).resolves.toEqual(result);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith("https://api.mercadopago.com/v1/orders", expect.objectContaining({
      method: "POST", redirect: "error", body: JSON.stringify(order),
      headers: {
        Authorization: "Bearer fixture-token", Accept: "application/json",
        "Content-Type": "application/json", "X-Idempotency-Key": key,
      },
    }));
  });

  it("omits payer when not provided and rejects a different snapshot total", () => {
    expect(buildOrder({ ...snapshot, payerEmail: undefined })).not.toHaveProperty("payer");
    expect(() => buildOrder({ ...snapshot, total: 25000 })).toThrow("Checkout line amounts do not match the total");
  });

  it("accepts a created response with the generic checkout host and does not send payer when absent", async () => {
    const checkout_url = result.checkout_url.replace(".com.co", ".com");
    const send = transport().mockResolvedValue(Response.json({
      ...result, checkout_url, total_amount: "20000", access_token: "private fixture field",
    }, { status: 201 }));
    const order = buildOrder({ ...snapshot, payerEmail: undefined });
    await expect(new MercadoPagoClient("fixture-token", send).createOrder(order, key))
      .resolves.toEqual({ ...result, checkout_url, total_amount: "20000" });
    expect(send).toHaveBeenCalledWith("https://api.mercadopago.com/v1/orders", expect.objectContaining({ body: JSON.stringify(order) }));
    expect(JSON.parse(String(send.mock.calls[0][1]?.body))).not.toHaveProperty("payer");
  });

  it("rejects malformed orders and idempotency keys without calling the transport", async () => {
    const order = buildOrder(snapshot);
    const send = transport();
    const client = new MercadoPagoClient("fixture-token", send);
    const invalid: [CreateOrderRequest, string][] = [
      [{ ...order, items: [{ ...order.items[0], quantity: 0 }] }, key],
      [{ ...order, total_amount: "25000.00" }, key],
      [{ ...order, payer: { email: "" } }, key],
      [{ ...order, payer: {} } as CreateOrderRequest, key],
      [order, "not-a-uuid"],
    ];
    for (const [body, idempotencyKey] of invalid) {
      await expect(client.createOrder(body, idempotencyKey)).rejects.toMatchObject({ code: "invalid_request" });
    }
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    { checkout_url: "https://external.example.com/redirect" }, { checkout_url: null },
    { id: "12345" }, { checkout_url: "http://www.mercadopago.com.co/checkout" },
    { checkout_url: "https://www.mercadopago.com.co.example.test/checkout" },
    { checkout_url: "https://user:pass@www.mercadopago.com.co/checkout" },
    { total_amount: "25000.00" }, { currency: "USD" }, { external_reference: "different_attempt" },
  ])("rejects invalid provider data: %j", async change => {
    const send = transport().mockResolvedValue(Response.json({ ...result, ...change }));
    await expect(new MercadoPagoClient("fixture-token", send).createOrder(buildOrder(snapshot), key))
      .rejects.toMatchObject({ code: "invalid_response" });
  });

  it("preserves the caller's key across retries and neither retries nor relays provider error details itself", async () => {
    const send = transport()
      .mockResolvedValueOnce(new Response("private provider error body", { status: 429 }))
      .mockRejectedValueOnce(new Error("private transport details"));
    const client = new MercadoPagoClient("fixture-token", send);
    const input = buildOrder(snapshot);
    await expect(client.createOrder(input, key)).rejects.toMatchObject({ code: "http_error", status: 429, message: "Mercado Pago request failed" });
    expect(send).toHaveBeenCalledTimes(1);
    await expect(client.createOrder(input, key)).rejects.toMatchObject({ code: "unavailable", message: "Mercado Pago request failed" });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls.map(call => (call[1]?.headers as Record<string, string>)["X-Idempotency-Key"])).toEqual([key, key]);
  });
});
