import { Migration } from "@medusajs/framework/mikro-orm/migrations";
import { MedusaError } from "@medusajs/framework/utils";

export class Migration20261218133100 extends Migration {
  async up(): Promise<void> {
    this.addSql(`create table mercadopago_webhook_inbox (
      delivery_id char(64) primary key,
      provider_order_id varchar(128) not null,
      received_at timestamptz not null default now(),
      processed_at timestamptz
    );`);
    this.addSql(`create index mercadopago_webhook_pending
      on mercadopago_webhook_inbox (received_at, delivery_id) where processed_at is null;`);
  }

  async down(): Promise<void> {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "Rolling back would delete webhook receipts");
  }
}
