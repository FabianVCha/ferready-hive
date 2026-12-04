import { createHash, timingSafeEqual } from "node:crypto";
import type { MedusaContainer } from "@medusajs/framework/types";
import { Modules } from "@medusajs/framework/utils";
import { z } from "@medusajs/framework/zod";
import { identifier, IntakeError } from "./contract";

const integrationSchema = z.record(identifier, z.strictObject({
  sales_channel_id: identifier,
  secret: z.string().regex(/^[0-9a-f]{64}$/),
}));
const accessSchema = z.record(identifier, z.record(identifier, z.enum(["read", "operate"])));

function parseSetting(value: string | undefined): unknown {
  try { return value ? JSON.parse(value) : undefined; } catch { return undefined; }
}

function digest(secret: string) {
  return createHash("sha256").update(secret).digest();
}

function integrationConfig() {
  const parsed = integrationSchema.safeParse(parseSetting(process.env.ORDER_INTAKE_INTEGRATIONS));
  if (!parsed.success) return null;
  const entries = Object.entries(parsed.data);
  if (entries.length > 100 || new Set(entries.map(([, v]) => v.secret)).size !== entries.length) return null;
  return new Map(entries.map(([source, value]) =>
    [source, { channel: value.sales_channel_id, hash: digest(value.secret) }]));
}

// Fixed-window per authenticated source and process. The map can only contain
// names from trusted configuration. Edge controls are still needed on exposure.
const windows = new Map<string, { expires: number; count: number }>();
let integrations: ReturnType<typeof integrationConfig> | undefined;
let grants: ReturnType<typeof accessSchema.safeParse> | undefined;
const unknownSource = Buffer.alloc(32);

export function authenticateIntegration(sourceHeader: unknown, authorization: string | undefined) {
  const project = identifier.safeParse(process.env.ORDER_INTAKE_PROJECT_ID);
  if (integrations === undefined) integrations = integrationConfig();
  if (!project.success || !integrations?.size) {
    throw new IntakeError(503, "intake_disabled", "Webhook is not configured");
  }
  const source = identifier.safeParse(sourceHeader);
  const token = /^Bearer ([0-9a-f]{64})$/i.exec(authorization ?? "")?.[1];
  const integration = source.success ? integrations.get(source.data) : undefined;
  const valid = timingSafeEqual(digest(token ?? ""), integration?.hash ?? unknownSource);
  if (!valid || !source.success || !integration || !token) {
    throw new IntakeError(401, "invalid_integration", "Invalid integration credentials");
  }
  const now = Date.now();
  const previous = windows.get(source.data);
  const window = previous && previous.expires > now ? previous : { expires: now + 60_000, count: 0 };
  if (++window.count > 60) {
    throw new IntakeError(429, "rate_limit", "Too many requests for this integration");
  }
  windows.set(source.data, window);
  return {
    source: source.data,
    scope: { project_id: project.data, sales_channel_id: integration.channel },
  };
}

export async function authorizedChannels(container: MedusaContainer, actorId: string | undefined) {
  if (!grants) grants = accessSchema.safeParse(parseSetting(process.env.ORDER_INTAKE_ACCESS));
  const project = identifier.safeParse(process.env.ORDER_INTAKE_PROJECT_ID);
  const grant = actorId && grants.success && Object.prototype.hasOwnProperty.call(grants.data, actorId)
    ? grants.data[actorId] : undefined;
  if (!project.success || !grant || !actorId) {
    throw new IntakeError(403, "order_access_forbidden", "No order access granted");
  }
  const [users, available] = await Promise.all([
    container.resolve(Modules.USER).listUsers({ id: [actorId] }, { select: ["id"] }),
    container.resolve(Modules.SALES_CHANNEL).listSalesChannels({
      id: Object.keys(grant), is_disabled: false,
    }, { select: ["id"] }),
  ]);
  const channels = available.map(({ id }) => id);
  if (!users.length || !channels.length) throw new IntakeError(403, "order_access_forbidden", "No order access granted");
  return { project_id: project.data, channels, operators: new Set(channels.filter((id) => grant[id] === "operate")) };
}
