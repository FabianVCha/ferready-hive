import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261205193000 extends Migration {
  async up(): Promise<void> {
    this.addSql(`create table "commerce_cart_access" (
      "id" text primary key,
      "owner_hash" text not null,
      "sales_channel_id" text not null,
      "key_hash" text not null,
      "input_hash" text not null,
      "native_cart_id" text unique,
      unique ("owner_hash", "sales_channel_id", "key_hash")
    );`);
  }

  async down(): Promise<void> {
    this.addSql('drop table "commerce_cart_access";');
  }
}
