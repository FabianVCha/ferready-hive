import { createHash, randomUUID } from "node:crypto";
import type { Knex } from "@medusajs/framework/mikro-orm/knex";
import { IntakeError, type CreatedEvent, type OperationalPatch, type OrderFilters } from "./contract";
import { operationalChanges } from "./operations";

const ORDERS = "intake_order";
const LINES = "intake_order_line";
const monetary = ["subtotal", "discount", "shipping", "tax", "total", "amount_due"] as const;
const summaryFields = [
  "id", "project_id", "sales_channel_id", "source", "number", "currency", ...monetary,
  "payment_status", "status", "logistics_status", "created_at", "updated_at",
] as const;
const privateFields = [
  "recipient", "buyer", "address", "carrier", "tracking_number", "dispatched_at", "delivered_at",
  "estimated_delivery_at", "delivery_issue", "internal_notes",
] as const;
const detailFields = ["external_id", "event_id", "payment_method", ...privateFields] as const;
type CapturedOrder = CreatedEvent["order"];
type DbMoney = string | number;
type OrderRow = Omit<CapturedOrder, typeof monetary[number] | "items" | "buyer"> &
  Record<typeof monetary[number], DbMoney> & {
    id: string;
    project_id: string;
    sales_channel_id: string;
    source: string;
    event_id: string | null;
    content_hash: string;
    buyer: CapturedOrder["buyer"] | null;
    status: NonNullable<OperationalPatch["status"]>;
    logistics_status: NonNullable<OperationalPatch["logistics_status"]>;
    carrier: string | null;
    tracking_number: string | null;
    delivery_issue: string | null;
    internal_notes: string | null;
    dispatched_at: Date | null;
    estimated_delivery_at: Date | null;
    delivered_at: Date | null;
    created_at: Date;
    updated_at: Date;
  };
type LineRow = Omit<CapturedOrder["items"][number], "unit_price" | "discount" | "total"> &
  Record<"unit_price" | "discount" | "total", DbMoney> & { id: string };
export type OrderScope = { project_id: string; sales_channel_id: string };
export type AccessScope = { project_id: string; channels: readonly string[] };

function select<T, K extends keyof T>(row: T, fields: readonly K[]) {
  return Object.fromEntries(fields.map((field) => [field, row[field]])) as Pick<T, K>;
}

function summary(row: OrderRow) {
  return {
    ...select(row, summaryFields), subtotal: Number(row.subtotal), discount: Number(row.discount),
    shipping: Number(row.shipping), tax: Number(row.tax), total: Number(row.total), amount_due: Number(row.amount_due),
  };
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export class OrderRepository {
  constructor(private readonly db: Knex) {}

  async create(
    scope: OrderScope, source: string, event: CreatedEvent, validateReferences: () => Promise<void>,
  ) {
    const { items, ...header } = event.order;
    const identity = { ...scope, source, external_id: header.external_id };
    const content_hash = createHash("sha256").update(canonical(event.order)).digest("hex");
    const findExisting = (db: Knex) => db<OrderRow>(ORDERS).where(identity).first("id", "number", "content_hash");
    const replay = (existing: Awaited<ReturnType<typeof findExisting>>) => {
      if (existing?.content_hash !== content_hash) {
        throw new IntakeError(409, "order_identity_conflict", "This external order identity already has different content");
      }
      return { order: { id: existing.id, number: existing.number }, replayed: true };
    };
    // Catalog checks must not occupy a write transaction while waiting for
    // another connection, and neither catalog changes nor deletion can break a replay.
    if (items.some((item) => item.product_id)) {
      const existing = await findExisting(this.db);
      if (existing) return replay(existing);
      await validateReferences();
    }
    return this.db.transaction(async (tx) => {
      const id = randomUUID();
      // An identical concurrent insert can hit either unique index first.
      // Let PostgreSQL arbitrate both, then classify the committed conflict.
      const [inserted] = await tx(ORDERS).insert({
        ...header, ...identity, id, content_hash, event_id: event.event_id ?? null,
      }).onConflict().ignore().returning("id");
      if (!inserted) {
        // A new statement at READ COMMITTED sees the winning transaction.
        const existing = await findExisting(tx);
        if (existing) return replay(existing);
        const sameNumber = await tx<OrderRow>(ORDERS).where({ ...scope, number: header.number }).first("id");
        if (sameNumber) {
          throw new IntakeError(409, "order_number_conflict", "This order number is already in use in the allowed channel");
        }
        throw new IntakeError(500, "order_operation_failed", "The order operation could not be completed");
      }
      await tx(LINES).insert(items.map((item, position) => ({
        ...item, id: randomUUID(), order_id: id, position,
      })));
      return { order: { id, number: header.number }, replayed: false };
    }, { isolationLevel: "read committed" });
  }

  private scoped(scope: AccessScope, db: Knex = this.db) {
    return db<OrderRow>(ORDERS).where("project_id", scope.project_id).whereIn("sales_channel_id", scope.channels);
  }

  async list(scope: AccessScope, filters: OrderFilters) {
    const { limit, offset, created_from, created_before, ...equals } = filters;
    const query = this.scoped(scope).where(equals);
    if (created_from) query.where("created_at", ">=", new Date(created_from));
    if (created_before) query.where("created_at", "<", new Date(created_before));
    const [rows, [counter]] = await Promise.all([
      query.clone().select(...summaryFields).orderBy([{ column: "created_at", order: "desc" }, { column: "id", order: "desc" }])
        .limit(limit).offset(offset),
      query.clone().count<{ count: string }[]>("* as count"),
    ]);
    return { orders: rows.map((row) => summary(row as OrderRow)), count: Number(counter.count), limit, offset };
  }

  async detail(scope: AccessScope, id: string, operators: ReadonlySet<string>) {
    const row = await this.scoped(scope).where({ id }).first();
    if (!row) return null;
    const items = await this.db<LineRow>(LINES).where("order_id", row.id).orderBy("position", "asc")
      .select("id", "product_id", "sku", "name", "variant", "quantity", "unit_price", "discount", "total");
    return {
      ...summary(row),
      ...(operators.has(row.sales_channel_id) ? select(row, detailFields) : {}),
      items: items.map((item) => ({
        ...item, unit_price: Number(item.unit_price), discount: Number(item.discount), total: Number(item.total),
      })),
    };
  }

  async update(scope: AccessScope, operators: ReadonlySet<string>, id: string, patch: OperationalPatch) {
    return this.db.transaction(async (tx) => {
      const row = await this.scoped(scope, tx).where({ id }).forUpdate().first();
      if (!row) return null;
      if (!operators.has(row.sales_channel_id)) {
        throw new IntakeError(403, "operation_forbidden", "Operation permission is required for this channel");
      }
      const changes = operationalChanges({ ...row, total: Number(row.total), amount_due: Number(row.amount_due) }, patch);
      const [updated] = await this.scoped(scope, tx).where({ id }).update({ ...changes, updated_at: tx.fn.now() }).returning("*");
      return { ...summary(updated), ...select(updated, detailFields) };
    });
  }
}
