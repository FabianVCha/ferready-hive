import { randomUUID } from "node:crypto";
import type { AuthenticatedMedusaRequest, MedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import { authorizedChannels } from "../modules/order-intake/access";
import { IntakeError } from "../modules/order-intake/contract";
import { OrderRepository } from "../modules/order-intake/repository";

const MAX_BODY = 64 * 1024;

export function tracking(res: MedusaResponse) {
  const requestId = randomUUID();
  res.setHeader("X-Request-Id", requestId);
  res.setHeader("Cache-Control", "no-store");
  return requestId;
}

export function sendError(req: MedusaRequest, res: MedusaResponse, requestId: string, error: unknown) {
  if (!req.complete) res.setHeader("Connection", "close");
  if (error instanceof IntakeError) {
    if (error.status === 429) res.setHeader("Retry-After", "60");
    res.status(error.status).json({ error: { code: error.code, message: error.message }, request_id: requestId });
    return;
  }
  // Driver errors can include SQL and bound PII; deliberately omit them.
  req.scope.resolve(ContainerRegistrationKeys.LOGGER).error(`Order intake operation failed (request_id=${requestId})`);
  res.status(500).json({
    error: { code: "order_operation_failed", message: "The order operation could not be completed" },
    request_id: requestId,
  });
}

export async function jsonBody(req: MedusaRequest): Promise<unknown> {
  if (!/^application\/json(?:\s*;.*)?$/i.test(req.headers["content-type"] ?? "") ||
      (req.headers["content-encoding"] && req.headers["content-encoding"] !== "identity")) {
    throw new IntakeError(415, "invalid_content_type", "Use uncompressed application/json encoded as UTF-8");
  }
  const oversized = new IntakeError(413, "request_too_large", "Request exceeds 64 KiB");
  if (Number(req.headers["content-length"]) > MAX_BODY) throw oversized;
  const body = await new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const cleanup = () => {
      clearTimeout(timer);
      req.off("data", data).off("end", end).off("error", error).off("aborted", error);
    };
    const stop = (failure: IntakeError) => {
      req.pause();
      cleanup();
      reject(failure);
    };
    const data = (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) stop(oversized);
      else chunks.push(chunk);
    };
    const end = () => { cleanup(); resolve(Buffer.concat(chunks, size)); };
    const error = () => stop(new IntakeError(400, "incomplete_request", "Request body could not be read"));
    const timer = setTimeout(() => stop(new IntakeError(408, "request_timeout", "Request body timed out")), 10_000);
    req.on("data", data).once("end", end).once("error", error).once("aborted", error);
  });
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
  } catch {
    throw new IntakeError(400, "invalid_json", "Request contains invalid JSON");
  }
}

export function orders(req: MedusaRequest) {
  return new OrderRepository(req.scope.resolve(ContainerRegistrationKeys.PG_CONNECTION));
}

export function adminAccess(req: AuthenticatedMedusaRequest) {
  const actor = req.auth_context;
  return authorizedChannels(req.scope, actor?.actor_type === "user" ? actor.actor_id : undefined);
}
