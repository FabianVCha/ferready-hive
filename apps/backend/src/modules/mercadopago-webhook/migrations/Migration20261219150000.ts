import { Migration } from "@medusajs/framework/mikro-orm/migrations";
import { MedusaError } from "@medusajs/framework/utils";

export class Migration20261219150000 extends Migration {
  async up(): Promise<void> {
    this.addSql(`alter table mercadopago_payment_attempt
      add column completion_order_id text unique,
      add column completion_accounting_at timestamptz,
      add column completion_finished_at timestamptz,
      add column completion_next_at timestamptz not null default now(),
      add column completion_code text,
      add constraint mercadopago_completion_requires_approval check (completion_order_id is null or state = 'approved'),
      add constraint mercadopago_completion_progress check (
        (completion_accounting_at is null or completion_order_id is not null) and
        (completion_finished_at is null or completion_accounting_at is not null));`);
    this.addSql(`create index mercadopago_completion_due on mercadopago_payment_attempt
      (completion_next_at, approved_at, external_reference) where state = 'approved' and completion_finished_at is null;`);
  }

  async down(): Promise<void> {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "Rolling back would delete native order completion records");
  }
}
