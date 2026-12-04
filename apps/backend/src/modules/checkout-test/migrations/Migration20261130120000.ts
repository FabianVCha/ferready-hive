import { Migration } from "@medusajs/framework/mikro-orm/migrations";
export class Migration20261130120000 extends Migration {
  async up(): Promise<void> {
    this.addSql(`create table if not exists checkout_test_attempt (
      id text primary key, owner_hash text not null, key_hash text not null,
      payload_hash text not null, status text not null,
      cart_id text null, session_id text null, payment_id text null,
      redirect_url text null, summary jsonb null, receipt jsonb null,
      preference_sent boolean not null default false,
      provider_dispatched boolean not null default false,
      created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
      deleted_at timestamptz null,
      constraint checkout_test_owner_key unique (owner_hash, key_hash),
      constraint checkout_test_cart unique (cart_id),
      constraint checkout_test_payment unique (payment_id)
    );`);
  }
  async down(): Promise<void> {
    this.addSql("drop table if exists checkout_test_attempt;");
  }
}
