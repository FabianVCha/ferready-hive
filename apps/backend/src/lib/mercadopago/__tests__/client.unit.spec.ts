import { buildPreference, MercadoPagoClient } from "../client";

const storefrontOrigin = "https://ferready.example.com";
const cart = {
  attemptId: "attempt_fixture",
  storefrontOrigin,
  total: 20000,
  lines: [{ variantId: "variant_fixture", title: "Test product", quantity: 2, unitPrice: 10000 }],
};
const checkoutUrl = "https://www.mercadopago.com.co/checkout/v1/redirect?pref_id=fixture";

describe("Mercado Pago Checkout Pro client", () => {
  it("maps the server snapshot to exactly COP 20,000 and never includes shipping", () => {
    expect(buildPreference(cart)).toEqual({
      items: [{ id: "variant_fixture", title: "Test product", quantity: 2, unit_price: 10000, currency_id: "COP" }],
      external_reference: "attempt_fixture",
      auto_return: "approved",
      back_urls: {
        success: `${storefrontOrigin}/checkout/resultado/attempt_fixture?result=success`,
        pending: `${storefrontOrigin}/checkout/resultado/attempt_fixture?result=pending`,
        failure: `${storefrontOrigin}/checkout/resultado/attempt_fixture?result=failure`,
      },
    });
  });

  it("rejects a different total and a localhost return before a request can be made", () => {
    expect(() => buildPreference({ ...cart, total: 25000 })).toThrow("Checkout line amounts do not match the total");
    expect(() => buildPreference({ ...cart, storefrontOrigin: "http://localhost:8000" })).toThrow("Invalid Checkout Pro return origin");
  });

  it("uses one authenticated transport for the preference and canonical payment lookup", async () => {
    const payment = {
      id: 42, status: "approved", transaction_amount: 20000, currency_id: "COP",
      external_reference: "attempt_fixture", collector_id: 123, live_mode: false,
    };
    const send = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockResolvedValueOnce(Response.json({ id: "fixture", init_point: checkoutUrl }))
      .mockResolvedValueOnce(Response.json(payment));
    const client = new MercadoPagoClient("fixture-token", send);
    const preference = buildPreference(cart);
    await expect(client.createPreference(preference)).resolves.toEqual({ id: "fixture", init_point: checkoutUrl });
    await expect(client.getPayment({ paymentId: "42" })).resolves.toEqual(payment);
    expect(send.mock.calls).toEqual([
      ["https://api.mercadopago.com/checkout/preferences", expect.objectContaining({
        method: "POST", body: JSON.stringify(preference), redirect: "error",
        headers: { Authorization: "Bearer fixture-token", "Content-Type": "application/json" },
      })],
      ["https://api.mercadopago.com/v1/payments/42", expect.objectContaining({
        method: "GET", redirect: "error", headers: { Authorization: "Bearer fixture-token" },
      })],
    ]);
  });

  it("does not accept a foreign redirect, malformed payment, or invalid lookup path", async () => {
    const send = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockResolvedValueOnce(Response.json({ id: "fixture", init_point: "https://external.example.com/redirect" }))
      .mockResolvedValueOnce(Response.json({ id: 3, status: "approved" }));
    const client = new MercadoPagoClient("fixture-token", send);
    await expect(client.createPreference(buildPreference(cart))).rejects.toMatchObject({ code: "invalid_response" });
    await expect(client.getPayment({ paymentId: "42" })).rejects.toMatchObject({ code: "invalid_response" });
    await expect(client.getPayment({ paymentId: "../42" })).rejects.toMatchObject({ code: "invalid_request" });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("does not relay provider error bodies or retry an ambiguous preference POST", async () => {
    const send = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockResolvedValueOnce(new Response("private fixture payload", { status: 429 }))
      .mockRejectedValueOnce(new Error("private fixture transport details"));
    const client = new MercadoPagoClient("fixture-token", send);
    const input = buildPreference(cart);
    await expect(client.createPreference(input)).rejects.toMatchObject({ code: "http_error", status: 429, message: "Mercado Pago request failed" });
    expect(send).toHaveBeenCalledTimes(1);
    await expect(client.createPreference(input)).rejects.toMatchObject({ code: "unavailable", message: "Mercado Pago request failed" });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it.each(["zero quantity", "localhost return"])("rejects %s before sending a preference", async scenario => {
    const valid = buildPreference(cart);
    const request = scenario === "zero quantity"
      ? { ...valid, items: [{ ...valid.items[0], quantity: 0 }] }
      : { ...valid, back_urls: { ...valid.back_urls, success: "https://localhost:8000/checkout/resultado/attempt_fixture" } };
    const send = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockResolvedValue(Response.json({ id: "fixture", init_point: checkoutUrl }));
    await expect(new MercadoPagoClient("fixture-token", send).createPreference(request))
      .rejects.toMatchObject({ code: "invalid_request", message: "Mercado Pago request failed" });
    expect(send).not.toHaveBeenCalled();
  });
});
