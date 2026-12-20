import { Migration } from "@medusajs/framework/mikro-orm/migrations";
import { MedusaError } from "@medusajs/framework/utils";

export class Migration20261218204400 extends Migration {
  async up(): Promise<void> {
    this.addSql(`create table mercadopago_payment_attempt (
      external_reference varchar(64) primary key,
      cart_id text not null unique,
      fingerprint char(64) not null,
      expected_seller varchar(32) not null,
      expected_amount bigint not null check (expected_amount between 1 and 9007199254740991),
      currency char(3) not null check (currency = 'COP'),
      cart_snapshot jsonb not null,
      provider_order_id varchar(128) constraint mercadopago_attempt_order_unique unique,
      provider_order_id_raw varchar(128),
      provider_payment_id varchar(128) constraint mercadopago_attempt_payment_unique unique,
      state text not null default 'reserved' check (state in ('reserved', 'pending', 'rejected', 'approved')),
      state_code text,
      created_at timestamptz not null default now(),
      approved_at timestamptz,
      check ((provider_order_id is null) = (provider_order_id_raw is null) and
        provider_order_id = lower(provider_order_id_raw)),
      check (state = 'reserved' or provider_order_id is not null),
      check ((state = 'approved') = (provider_payment_id is not null) and (state = 'approved') = (approved_at is not null))
    );`);
    this.addSql(`alter table mercadopago_webhook_inbox
      add column next_attempt_at timestamptz not null default now(),
      add column lease_id uuid,
      add column retry_count integer not null default 0 check (retry_count >= 0),
      add column last_code text,
      add column exhausted boolean not null default false;`);
    this.addSql(`create index mercadopago_webhook_due on mercadopago_webhook_inbox
      (next_attempt_at, received_at, delivery_id) where processed_at is null;`);
  }

  async down(): Promise<void> {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "Rolling back would delete payment reconciliation records");
  }
}
