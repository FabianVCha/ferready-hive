export const dynamic = "force-dynamic";

function reply(status: number) {
  return new Response(null, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const backend = process.env.MEDUSA_BACKEND_URL;
  if (!backend) return reply(503);

  const url = new URL(request.url);
  const proof = new Headers();
  if (url.search.length > 4096) return reply(400);
  for (const [name, limit] of [["x-request-id", 128], ["x-signature", 512]] as const) {
    const value = request.headers.get(name);
    if (value === null) continue;
    if (value.length > limit) return reply(400);
    proof.set(name, value);
  }

  try {
    const target = new URL("/webhooks/mercadopago", backend);
    if (!/^https?:$/.test(target.protocol) || target.username || target.password) return reply(503);
    for (const [key, value] of url.searchParams) {
      // Do not collapse duplicates: Medusa must reject ambiguous signed inputs.
      if (key === "data.id" || key === "type") target.searchParams.append(key, value);
    }
    const response = await fetch(target, {
      method: "POST", headers: proof, cache: "no-store", redirect: "error", credentials: "omit",
      signal: AbortSignal.timeout(8_000),
    });
    // Only the private status is part of this contract. Never relay response metadata or body.
    void response.body?.cancel().catch(() => {});
    return reply([200, 201, 400, 401, 503].includes(response.status) ? response.status : 503);
  } catch {
    return reply(503);
  }
}
