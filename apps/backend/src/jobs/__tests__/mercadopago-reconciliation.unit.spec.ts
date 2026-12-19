import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import type { MedusaContainer } from "@medusajs/framework/types";
import job, { config } from "../mercadopago-reconciliation";

const previous = process.env;
afterEach(() => { process.env = previous; jest.restoreAllMocks(); });

test("the scheduled job stays idle without configured seller", async () => {
  process.env = {};
  const resolve = jest.fn();
  await job({ resolve } as unknown as MedusaContainer);
  expect(config).toEqual({ name: "mercadopago-reconciliation", schedule: "* * * * *" });
  expect(resolve).not.toHaveBeenCalled();
});

test("a DB initialization failure is safely reported by the job", async () => {
  process.env = { MERCADOPAGO_RECONCILIATION_SELLER_ID: "900000001", MERCADOPAGO_ACCESS_TOKEN: "synthetic-token" };
  const logger = { error: jest.fn() };
  const resolve = jest.fn((key: string) => {
    if (key === ContainerRegistrationKeys.LOGGER) return logger;
    throw new Error("private DB fixture");
  });
  const send = jest.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected transport"));
  await job({ resolve } as unknown as MedusaContainer);
  expect(send).not.toHaveBeenCalled();
  expect(resolve).toHaveBeenCalledWith(ContainerRegistrationKeys.PG_CONNECTION);
  expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("db_job_failed"));
  expect(JSON.stringify(logger.error.mock.calls)).not.toMatch(/private|synthetic-token/);
});
