import { prepareZeroShipping } from "../zero-shipping";

const expected = "so_free";
const option = { id: expected, calculated_price: { calculated_amount: 0 } };

function native(methods: unknown = [{ shipping_option_id: expected, amount: 0 }], total: unknown = 0) {
  return { shipping_methods: methods, shipping_total: total };
}

function adapter(options: unknown = [option], persisted: unknown = native()) {
  return { list: jest.fn(async () => options), add: jest.fn(async () => {}), read: jest.fn(async () => persisted) };
}

test("attaches the configured eligible Medusa option and reads the persisted zero total", async () => {
  const dependencies = adapter();
  await expect(prepareZeroShipping(expected, native([]), dependencies)).resolves.toBe(true);
  expect(dependencies.add).toHaveBeenCalledWith(expected);
  expect(dependencies.read).toHaveBeenCalledTimes(1);
});

test("retains the same zero-priced method on a retry without adding a second method", async () => {
  const dependencies = adapter();
  await expect(prepareZeroShipping(expected, native(), dependencies)).resolves.toBe(true);
  expect(dependencies.add).not.toHaveBeenCalled();
});

test("does not replace another method to make an already priced cart appear payable", async () => {
  const dependencies = adapter();
  await expect(prepareZeroShipping(expected, native([{ shipping_option_id: "so_other", amount: 0 }]), dependencies))
    .resolves.toBe(false);
  expect(dependencies.add).not.toHaveBeenCalled();
});

test.each([[], [option, option], [{ ...option, calculated_price: { calculated_amount: 5000 } }],
  [{ id: "so_other", calculated_price: { calculated_amount: 0 } }], [{ id: expected, calculated_price: {} }]].map(options => ({ options })))(
  "rejects a missing, ambiguous or nonzero eligible option without changing the cart",
  async ({ options }) => {
    const dependencies = adapter(options);
    await expect(prepareZeroShipping(expected, native([]), dependencies)).resolves.toBe(false);
    expect(dependencies.add).not.toHaveBeenCalled();
  },
);

test.each([native([{ shipping_option_id: expected, amount: 5000 }]), native([], 5000), native([], 0),
  native([{ shipping_option_id: "so_other", amount: 0 }]), native([{ shipping_option_id: expected, amount: null }])])(
  "fails closed when Medusa did not persist exactly the verified zero shipping method",
  async (persisted) => {
    await expect(prepareZeroShipping(expected, native([]), adapter([option], persisted))).resolves.toBe(false);
  },
);
