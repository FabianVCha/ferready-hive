import { randomBytes } from "node:crypto";

type NewCartOptions = {
  enabled: boolean;
  origin: string | undefined;
  readToken: () => Promise<string | undefined>;
};

async function isEmptyBody(body: Request["body"]) {
  if (!body) return true;
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return true;
      if (value.byteLength) {
        void reader.cancel().catch(() => {});
        return false;
      }
    }
  } catch {
    return false;
  } finally {
    reader.releaseLock();
  }
}

export async function startNewSelectionCart(request: Request, { enabled, origin, readToken }: NewCartOptions) {
  const headers = new Headers({ "Cache-Control": "no-store" });
  const respond = (status: number) => new Response(null, { status, headers });
  if (!enabled) return respond(404);
  if (request.method !== "POST") return respond(405);
  if (!origin || request.headers.get("origin") !== origin) return respond(403);
  if (new URL(request.url).search || !(await isEmptyBody(request.body))) return respond(400);

  const previousToken = await readToken();
  if (!previousToken || !/^[a-f0-9]{64}$/.test(previousToken)) return respond(401);

  // Keep the old cart and its attempted payment intact; the next cart read uses a fresh session.
  const token = randomBytes(32).toString("hex");
  const secure = origin.startsWith("https://") ? "; Secure" : "";
  headers.set("Set-Cookie", `ferready-selection=${token}; Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax${secure}`);
  return respond(204);
}
