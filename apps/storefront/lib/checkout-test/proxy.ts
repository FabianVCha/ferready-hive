import { randomBytes } from 'node:crypto';
import { checkoutId, parseCatalog, parseInput, parseSession, parseStarted } from './contract.ts';

const cookieName = 'checkout_test_guest';
const messages: Record<number, [string, string]> = {
  400: ['invalid', 'Datos de prueba no válidos. Revise el formulario.'],
  401: ['unauthorized', 'Abra de nuevo el catálogo de prueba en este navegador.'],
  404: ['not_found', 'No disponible.'],
  409: ['conflict', 'La operación está en proceso o la clave ya fue utilizada.'],
  503: ['unavailable', 'Servicio de prueba no disponible. Reintente la misma operación.'],
};
function reply(value: unknown, status = 200, cookie?: string) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer', ...(cookie ? { 'Set-Cookie': cookie } : {}) } });
}
function error(status: number, retryable = status === 503) {
  const [code, message] = messages[status];
  return reply({ error: { code, message, retryable } }, status);
}
function backendURL() {
  const url = new URL(process.env.CHECKOUT_TEST_BACKEND_URL || '');
  const testVps = process.env.CHECKOUT_TEST_RUNTIME === 'vps-test' && url.origin === 'http://backend:9000';
  if (!['http:', 'https:'].includes(url.protocol) || (!testVps && !['localhost', '127.0.0.1', '[::1]', 'checkout-test-backend'].includes(url.hostname)) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('Not a dedicated test backend');
  return url.origin;
}
async function boundedJSON(body: ReadableStream<Uint8Array> | null, limit: number, signal: AbortSignal) {
  if (!body) throw new Error('Missing body');
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const onAbort = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new Error('Body limit');
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } finally {
    signal.removeEventListener('abort', onAbort);
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
export async function checkoutProxy(request: Request, action: 'catalog' | 'start' | 'session', id?: string) {
  if (process.env.CHECKOUT_TEST_ENABLED !== '1') return error(404);
  let base: string;
  try { base = backendURL(); } catch { return error(503); }
  const match = request.headers.get('cookie')?.split(';').map(v => v.trim()).find(v => v.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
  const owner = match && /^[a-f0-9]{64}$/.test(match) ? match : null;
  if (action !== 'catalog' && !owner) return error(401);
  const token = owner || randomBytes(32).toString('hex');
  const timeout = AbortSignal.timeout(10000);
  const signal = AbortSignal.any([timeout, request.signal]);
  const headers: Record<string, string> = { Accept: 'application/json', 'x-checkout-test-token': token };
  let body: string | undefined;
  let path = action === 'catalog' ? '/checkout-test/catalog' : '/checkout-test/start';
  if (action === 'start') {
    if (request.headers.get('origin') !== new URL(request.url).origin || request.headers.get('sec-fetch-site') === 'cross-site' || request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') return error(400);
    const key = request.headers.get('idempotency-key');
    if (!key || !/^[a-zA-Z0-9_-]{8,128}$/.test(key)) return error(400);
    try { body = JSON.stringify(parseInput(await boundedJSON(request.body, 16384, signal))); } catch { return error(400); }
    headers['Content-Type'] = 'application/json';
    headers['Idempotency-Key'] = key;
  }
  if (action === 'session') {
    try { path = `/checkout-test/sessions/${checkoutId(id)}`; } catch { return error(400); }
  }
  try {
    const upstream = await fetch(`${base}${path}`, { method: action === 'start' ? 'POST' : 'GET', headers, body, cache: 'no-store', redirect: 'error', signal });
    const data = await boundedJSON(upstream.body, 131072, signal);
    if (!upstream.ok) {
      const status = [400, 401, 404, 409, 503].includes(upstream.status) ? upstream.status : 503;
      const retryable = status === 503 || (status === 409 && (data as { error?: { retryable?: unknown } })?.error?.retryable === true);
      if (status === 400 && (data as { error?: { code?: unknown } })?.error?.code === 'invalid_input') {
        return reply({ error: { code: 'invalid_input', message: messages[400][1], retryable: false } }, 400);
      }
      return error(status, retryable);
    }
    const result = action === 'catalog' ? parseCatalog(data) : action === 'start' ? parseStarted(data) : parseSession(data);
    if (action === 'session' && 'checkout_id' in result && result.checkout_id !== id) throw new Error('Identifier mismatch');
    const cookie = !owner && action === 'catalog' ? `${cookieName}=${token}; Path=/api/checkout-test; HttpOnly; SameSite=Lax${process.env.NODE_ENV === 'production' ? '; Secure' : ''}` : undefined;
    return reply(result, upstream.status === 201 ? 201 : 200, cookie);
  } catch { return error(503); }
}

// Mercado Pago is a server caller: no guest cookie or browser-origin check here.
// The private backend verifies HMAC and fetches authoritative payment data.
export async function notificationProxy(request: Request) {
  if (process.env.CHECKOUT_TEST_ENABLED !== '1') return error(404);
  let base: string;
  try { base = backendURL(); } catch { return error(503); }
  const id = new URL(request.url).searchParams.get('data.id');
  const requestId = request.headers.get('x-request-id');
  const signature = request.headers.get('x-signature');
  if (!id || !/^\d{1,32}$/.test(id) || !requestId || !/^[\w-]{1,200}$/.test(requestId) ||
      !signature || signature.length > 300 || request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') return error(400);
  const signal = AbortSignal.any([AbortSignal.timeout(10000), request.signal]);
  let payload: unknown;
  try {
    payload = await boundedJSON(request.body, 16384, signal);
    const notification = payload as { type?: unknown; data?: { id?: unknown } };
    if (notification?.type !== 'payment' || String(notification.data?.id) !== id) return error(400);
  } catch { return error(400); }
  try {
    const upstream = await fetch(`${base}/checkout-test/notifications?data.id=${encodeURIComponent(id)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-request-id': requestId, 'x-signature': signature },
      body: JSON.stringify(payload), signal, redirect: 'error', cache: 'no-store',
    });
    const data = await boundedJSON(upstream.body, 16384, signal);
    if (!upstream.ok) return error([400, 401].includes(upstream.status) ? upstream.status : 503);
    if ((data as { received?: unknown })?.received !== true) return error(503);
    return reply({ received: true });
  } catch { return error(503); }
}
