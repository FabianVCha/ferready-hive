import type { MedusaContainer } from "@medusajs/framework/types";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import { assertSandboxDatabase } from "./config";

export type Summary = {
  items: { sku: string; title: string; quantity: number; unit_amount: number; subtotal: number }[];
  shipping: number; tax: number; total: number; currency_code: string;
};
export type Attempt = {
  id: string; owner_hash: string; key_hash: string; payload_hash: string; status: string;
  cart_id?: string; session_id?: string; payment_id?: string; approved_payment_id?: string; redirect_url?: string;
  summary?: Summary; receipt?: Summary & { order_id: string; reference: string }; preference_sent: boolean;
};

export function repository(scope: MedusaContainer) {
  assertSandboxDatabase();
  const db = scope.resolve(ContainerRegistrationKeys.PG_CONNECTION);
  const table = () => db<Attempt>("checkout_test_attempt");
  return {
    async claim(row: Attempt): Promise<Attempt> {
      await table().insert(row).onConflict(["owner_hash", "key_hash"]).ignore();
      return (await table().where({ owner_hash: row.owner_hash, key_hash: row.key_hash }).first())!;
    },
    async get(id: string): Promise<Attempt | undefined> { return table().where({ id }).first(); },
    async save(id: string, change: Partial<Attempt>) {
      await table().where({ id }).update({ ...change, updated_at: new Date() } as any);
    },
    async locked<T>(id: string, work: () => Promise<T>): Promise<T> {
      // Transaction-scoped advisory locks release on connection loss. Attempt writes
      // use the pool, not this transaction, so uncertainty markers survive a crash.
      return db.transaction(async trx => {
        await trx.raw("select pg_advisory_xact_lock(hashtextextended(?, 0))", [`checkout-test:${id}`]);
        return work();
      });
    },
  };
}
