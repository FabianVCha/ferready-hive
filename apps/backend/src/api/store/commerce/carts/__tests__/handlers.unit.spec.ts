import { CommerceQuoteError } from "../../../../../lib/commerce-quote";
import { cartEndpoint } from "../handlers";

const guest = "a".repeat(64);
const channel = "sc_test";

function response() {
  const res = { json: jest.fn(), setHeader: jest.fn(), status: jest.fn() };
  res.status.mockReturnValue(res);
  return res;
}

test.each([
  { channels: [channel, "sc_other"], token: guest, expected: 403 },
  { channels: [channel], token: "invalid", expected: 401 },
])("rejects invalid storefront scope before entering a cart workflow ($expected)", async ({ channels, token, expected }) => {
  const handler = jest.fn();
  const res = response();
  await cartEndpoint(handler)({
    publishable_key_context: { sales_channel_ids: channels }, headers: { "x-commerce-guest-token": token },
  } as never, res as never);
  expect(res.status).toHaveBeenCalledWith(expected);
  expect(res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
  expect(handler).not.toHaveBeenCalled();
});

test("preserves the stale confirmation response without retrying the workflow", async () => {
  const handler = jest.fn().mockRejectedValue(new CommerceQuoteError(409, "quote_changed", "Quote changed."));
  const req = { publishable_key_context: { sales_channel_ids: [channel] }, headers: { "x-commerce-guest-token": guest } };
  const res = response();
  await cartEndpoint(handler)(req as never, res as never);
  expect(handler).toHaveBeenCalledWith(req, channel, guest);
  expect(handler).toHaveBeenCalledTimes(1);
  expect(res.status).toHaveBeenCalledWith(409);
  expect(res.json).toHaveBeenCalledWith({ error: expect.objectContaining({ code: "quote_changed" }) });
});
