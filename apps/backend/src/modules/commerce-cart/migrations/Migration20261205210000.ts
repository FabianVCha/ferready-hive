import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261205210000 extends Migration {
  async up(): Promise<void> {
    this.addSql(`alter table "commerce_cart_access"
      add column "expected_quote_hash" text,
      add column "recovery_token" text unique;`);
  }

  async down(): Promise<void> {
    this.addSql(`alter table "commerce_cart_access"
      drop column "expected_quote_hash",
      drop column "recovery_token";`);
  }
}
