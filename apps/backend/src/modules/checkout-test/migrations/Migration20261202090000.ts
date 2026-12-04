import { Migration } from '@medusajs/framework/mikro-orm/migrations';

export class Migration20261202090000 extends Migration {
  async up(): Promise<void> {
    this.addSql('alter table checkout_test_attempt add column if not exists approved_payment_id text null;');
  }
  async down(): Promise<void> {
    this.addSql('alter table checkout_test_attempt drop column if exists approved_payment_id;');
  }
}
