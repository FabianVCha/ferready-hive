import { buildOrder, MercadoPagoClient, type CreateOrderRequest } from "../client";

const returnOrigin = "https://storefront.example.test";
const returnUrls = {
  success_url: `${returnOrigin}/pago/exito`, failure_url: `${returnOrigin}/pago/error`,
  pending_url: `${returnOrigin}/pago/pendiente`, auto_return: "approved",
};
const snapshot = {
  attemptId: "attempt_fixture",
  total: 20000,
  payerEmail: "buyer@example.com",
  returnOrigin,
  lines: [{ title: "Test product", quantity: 2, unitPrice: 10000 }],
};
const payerAddress = {
  state: "Bogotá D.C.", city: "Bogotá", street_name: "Calle de prueba", street_number: "93-09",
  neighborhood: "Barrio de prueba", zip_code: "110221", complement: "Apto de prueba",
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

describe("canonical Order transport", () => {
  it("GETs the original signed ID at the fixed authenticated endpoint without a body", async () => {
    const send = transport().mockResolvedValue(Response.json({ id: "ORDSYNTHETIC" }));
    await expect(new MercadoPagoClient("fixture-token", send).getOrder("ordSynthetic")).resolves.toEqual({ id: "ORDSYNTHETIC" });
    expect(send).toHaveBeenCalledWith("https://api.mercadopago.com/v1/orders/ordSynthetic", {
      method: "GET", redirect: "error", signal: expect.any(AbortSignal),
      headers: { Authorization: "Bearer fixture-token", Accept: "application/json" },
    });
  });

  it.each([401, 403, 404, 429, 499, 500])("does not read or relay a provider failure (%s)", async status => {
    const response = new Response("private synthetic response", { status });
    const json = jest.spyOn(response, "json");
    const read = jest.spyOn(response.body!, "getReader");
    const send = transport().mockResolvedValue(response);
    await expect(new MercadoPagoClient("fixture-token", send).getOrder("ORDSYNTHETIC"))
      .rejects.toMatchObject({ code: "http_error", status, message: "Mercado Pago request failed" });
    expect(json).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it("rejects malformed or non-200 successful responses and unsafe path IDs", async () => {
    const send = transport().mockResolvedValueOnce(new Response("not JSON"))
      .mockResolvedValueOnce(Response.json({ id: "ORDSYNTHETIC" }, { status: 201 }));
    const client = new MercadoPagoClient("fixture-token", send);
    await expect(client.getOrder("ORDSYNTHETIC?private=1")).rejects.toMatchObject({ code: "invalid_request" });
    await expect(client.getOrder("ORDSYNTHETIC")).rejects.toMatchObject({ code: "invalid_response" });
    await expect(client.getOrder("ORDSYNTHETIC")).rejects.toMatchObject({ code: "invalid_response" });
    expect(send).toHaveBeenCalledTimes(2);
  });
});

describe("Mercado Pago Checkout Pro Orders", () => {
  it("posts the typed COP order and returns only the order identifier and public checkout data", async () => {
    const order = buildOrder({ ...snapshot, payerAddress });
    expect(order).toEqual({
      type: "online", processing_mode: "manual", total_amount: "20000",
      external_reference: "attempt_fixture", payer: { email: "buyer@example.com", address: payerAddress },
      config: { payment_method: { max_installments: 1 }, online: returnUrls },
      items: [{ title: "Test product", quantity: 2, unit_price: "10000" }],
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

  it("logs only a redacted Orders payload in development without changing what is sent", async () => {
    const runtime = process.env.NODE_ENV;
    const log = jest.spyOn(console, "info").mockImplementation(() => {});
    const send = transport().mockImplementation(async () => Response.json(result));
    const client = new MercadoPagoClient("fixture-token", send);
    const orders = [buildOrder({ ...snapshot, payerAddress }), buildOrder({ ...snapshot, payerEmail: undefined })];
    try {
      process.env.NODE_ENV = "development";
      for (const order of orders) {
        await client.createOrder(order, key);
      }
      expect(log.mock.calls).toEqual(orders.map(order => [
        "[checkout:mercadopago] POST /v1/orders body (redacted)",
        JSON.stringify({
          type: "online", processing_mode: "manual", total_amount: "20000",
          external_reference: "[redacted]",
          ...(order.payer ? { payer: { email: "[redacted]", address: "[redacted]" } } : {}),
          config: { payment_method: { max_installments: 1 }, online: returnUrls },
          items: [{ title: "[redacted]", quantity: 2, unit_price: "10000" }],
        }),
      ]));

      process.env.NODE_ENV = "production";
      await client.createOrder(orders[0], key);
      expect(log).toHaveBeenCalledTimes(2);
      expect(send.mock.calls.map(([, init]) => init?.body)).toEqual([...orders, orders[0]].map(order => JSON.stringify(order)));
    } finally {
      log.mockRestore();
      if (runtime === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = runtime;
    }
  });

  it("rejects mismatched return destinations before any network request", async () => {
    const order = buildOrder(snapshot);
    const send = transport();
    const unsafe = { ...order, config: { ...order.config, online: {
      ...order.config.online, failure_url: "https://other.example.test/pago/error",
    } } };
    await expect(new MercadoPagoClient("fixture-token", send).createOrder(unsafe, key)).rejects.toMatchObject({ code: "invalid_request" });
    expect(send).not.toHaveBeenCalled();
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

  it("reads bounded 400 responses only in development and retains only known validation codes", async () => {
    const runtime = process.env.NODE_ENV;
    const send = transport();
    const client = new MercadoPagoClient("fixture-token", send);
    const order = buildOrder(snapshot);
    try {
      process.env.NODE_ENV = "development";
      const cases = [
        { body: JSON.stringify({ code: "property_type", errors: [{ code: "property_type" }, { code: "minimum_properties" }, { code: "do_not_log", message: "property_value" }] }), codes: ["property_type", "minimum_properties"] },
        { body: "not JSON", codes: [] },
        { body: `${" ".repeat(8192)}{"code":"property_type"}`, codes: [] },
      ];
      for (const { body, codes } of cases) {
        send.mockResolvedValueOnce(new Response(body, { status: 400 }));
        await expect(client.createOrder(order, key)).rejects.toMatchObject({ code: "http_error", status: 400, providerCodes: codes });
      }

      process.env.NODE_ENV = "production";
      const response = Response.json({ code: "property_type" }, { status: 400 });
      send.mockResolvedValueOnce(response);
      await expect(client.createOrder(order, key)).rejects.toMatchObject({ code: "http_error", status: 400 });
      expect(response.bodyUsed).toBe(false);
      expect(send).toHaveBeenCalledTimes(4);
    } finally {
      if (runtime === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = runtime;
    }
  });
});
