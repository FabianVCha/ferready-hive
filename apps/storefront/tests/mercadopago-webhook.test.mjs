import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import { POST } from '../app/api/webhooks/mercadopago/route.ts';

const publicPath = 'https://storefront.example.test/api/webhooks/mercadopago';
const backend = 'http://medusa.example.test:9000';
const signed = createHmac('sha256', 'synthetic-test-fixture-only')
  .update('id:ordsynthetic42;request-id:fixture-request-1;ts:1700000000;').digest('hex');
const signature = `ts=1700000000,v1=${signed}`;
const post = (search = '?type=order&data%2Eid=ORDSynthetic42', headers = {}) => new Request(publicPath + search, {
  method: 'POST', headers: {
    'x-request-id': 'fixture-request-1', 'x-signature': signature,
    authorization: 'synthetic untrusted', cookie: 'synthetic=untrusted', 'x-api-key': 'synthetic-untrusted',
    'x-forwarded-host': 'untrusted.example.test', ...headers,
  },
  // Buffer data keeps the Request free of an automatically inferred Content-Type.
  body: new Uint8Array([123]),
});

function configure(t, value) {
  const env = process.env;
  process.env = { MEDUSA_BACKEND_URL: value };
  t.after(() => { process.env = env; });
}

test('public POST maps to fixed private POST with signed inputs only and waits for its response', async (t) => {
  configure(t, `${backend}/unrelated?configured=unrelated#fragment`);
  let finish;
  const upstream = new Promise((resolve) => { finish = resolve; });
  const transport = t.mock.method(globalThis, 'fetch', () => upstream);
  const request = post('?type=order&data%2Eid=ORDSynthetic42&ignored=synthetic');
  assert.equal(request.headers.get('content-type'), null);
  let replied = false;
  const reply = POST(request).then((response) => { replied = true; return response; });
  await Promise.resolve();
  assert.equal(replied, false);
  assert.equal(request.bodyUsed, false);
  assert.equal(transport.mock.callCount(), 1);
  const [url, init] = transport.mock.calls[0].arguments;
  assert.equal(String(url), `${backend}/webhooks/mercadopago?type=order&data.id=ORDSynthetic42`);
  assert.equal(init.method, 'POST');
  assert.equal(init.redirect, 'error');
  assert.equal(init.credentials, 'omit');
  assert.equal(init.body, undefined);
  assert.deepEqual([...new Headers(init.headers)], [
    ['x-request-id', 'fixture-request-1'], ['x-signature', signature],
  ]);
  finish(new Response('synthetic private diagnostic', { status: 201, headers: { 'set-cookie': 'untrusted=synthetic' } }));
  const response = await reply;
  assert.equal(response.status, 201);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('set-cookie'), null);
  assert.equal(await response.text(), '');
});

test('duplicates reach private validation; approved statuses only reach the caller', async (t) => {
  configure(t, backend);
  let status;
  const transport = t.mock.method(globalThis, 'fetch', () => new Response('synthetic private text', {
    status, headers: { location: 'https://untrusted.example.test' },
  }));
  for (const [upstream, expected] of [[200, 200], [400, 400], [401, 401], [503, 503], [202, 503], [302, 503], [500, 503]]) {
    status = upstream;
    const response = await POST(post('?type=order&data.id=ORDSynthetic42&data%2Eid=ORDSynthetic42'));
    assert.equal(response.status, expected);
    assert.equal(response.headers.get('location'), null);
    assert.equal(await response.text(), '');
  }
  for (const { arguments: [url] } of transport.mock.calls) {
    assert.deepEqual(new URL(url).searchParams.getAll('data.id'), ['ORDSynthetic42', 'ORDSynthetic42']);
  }
});

test('invalid configuration and oversized proof never make an outbound call', async (t) => {
  configure(t, backend);
  const transport = t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected transport'); });
  assert.equal((await POST(post(`?type=order&data.id=${'a'.repeat(4096)}`))).status, 400);
  assert.equal((await POST(post(undefined, { 'x-signature': 'a'.repeat(513) }))).status, 400);
  delete process.env.MEDUSA_BACKEND_URL;
  assert.equal((await POST(post())).status, 503);
  for (const url of ['http://name:synthetic@medusa.example.test', 'file:///unavailable']) {
    process.env.MEDUSA_BACKEND_URL = url;
    assert.equal((await POST(post())).status, 503);
  }
  assert.equal(transport.mock.callCount(), 0);
});

test('passes an abort signal below the provider deadline and rejects failed transport', async (t) => {
  configure(t, backend);
  const controller = new AbortController();
  const deadline = t.mock.method(AbortSignal, 'timeout', () => controller.signal);
  const transport = t.mock.method(globalThis, 'fetch', async (_url, { signal }) => {
    assert.equal(signal, controller.signal);
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  });
  const response = POST(post());
  assert.equal(transport.mock.callCount(), 1);
  const [limit] = deadline.mock.calls[0].arguments;
  assert.ok(limit > 0 && limit < 22_000);
  controller.abort();
  assert.equal((await response).status, 503);
});
