import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261211020000 extends Migration {
  async up(): Promise<void> {
    this.addSql(`create table if not exists "cart_session" (
      "id" text not null primary key, "session_hash" text not null, "cart_id" text not null,
      "pending_items" jsonb null, "created_at" timestamptz not null default now(),
      "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null
    );`);
    this.addSql('create unique index if not exists "cart_session_hash_unique" on "cart_session" ("session_hash") where "deleted_at" is null;');
    this.addSql('create unique index if not exists "cart_session_cart_unique" on "cart_session" ("cart_id") where "deleted_at" is null;');
  }
  async down(): Promise<void> { this.addSql('drop table if exists "cart_session";'); }
}
