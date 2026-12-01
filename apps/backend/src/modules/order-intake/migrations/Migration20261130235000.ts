import { Migration } from "@medusajs/framework/mikro-orm/migrations";
import { MedusaError } from "@medusajs/framework/utils";

export class Migration20261130235000 extends Migration {
  async up(): Promise<void> {
    this.addSql(`create table intake_order (
      id uuid primary key,
      project_id text not null,
      sales_channel_id text not null,
      source text not null,
      external_id text not null,
      event_id text,
      number text not null,
      content_hash char(64) not null,
      recipient jsonb not null,
      buyer jsonb,
      address jsonb not null,
      currency char(3) not null check (currency = 'COP'),
      subtotal bigint not null check (subtotal between 0 and 1000000000000),
      discount bigint not null check (discount between 0 and subtotal),
      shipping bigint not null check (shipping between 0 and 1000000000000),
      tax bigint not null check (tax between 0 and 1000000000000),
      total bigint not null check (total between 0 and 1000000000000 and total = subtotal - discount + shipping + tax),
      payment_method text not null,
      payment_status text not null check (payment_status in ('pending', 'paid', 'failed')),
      amount_due bigint not null check (amount_due between 0 and total and (payment_status <> 'paid' or amount_due = 0)),
      status text not null default 'received' check (status in ('received', 'confirmed', 'completed', 'canceled')),
      logistics_status text not null default 'pending' check (logistics_status in ('pending', 'dispatched', 'delivered')),
      carrier text,
      tracking_number text,
      dispatched_at timestamptz,
      estimated_delivery_at timestamptz,
      delivered_at timestamptz,
      delivery_issue text,
      internal_notes text,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      constraint intake_order_external_key unique (project_id, sales_channel_id, source, external_id),
      constraint intake_order_number_key unique (project_id, sales_channel_id, number)
    );`);
    this.addSql(`create index intake_order_scope_date on intake_order
      (project_id, sales_channel_id, created_at desc, id desc);`);
    this.addSql(`create table intake_order_line (
      id uuid primary key,
      order_id uuid not null references intake_order (id) on delete restrict,
      position integer not null check (position between 0 and 99),
      product_id text,
      sku text not null,
      name text not null,
      variant text,
      quantity integer not null check (quantity between 1 and 10000),
      unit_price bigint not null check (unit_price between 0 and 1000000000000),
      discount bigint not null check (discount between 0 and 1000000000000 and discount <= quantity * unit_price),
      total bigint not null check (total between 0 and 1000000000000 and total = quantity * unit_price - discount),
      unique (order_id, position)
    );`);
  }

  async down(): Promise<void> {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "Order intake migration cannot roll back without deleting order data");
  }
}
