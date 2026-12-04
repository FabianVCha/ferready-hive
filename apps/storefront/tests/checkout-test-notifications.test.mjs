import test from 'node:test';
import assert from 'node:assert/strict';
import { POST } from '../app/api/checkout-test/notifications/route.ts';

test('same-domain VPS notification proxy is gated, bounded and forwards only signed fields', async () => {
  const previous = { ...process.env }; const originalFetch = globalThis.fetch;
  const request = (headers = {}, body = { type: 'payment', data: { id: '42' } }) => new Request(
    'https://ferready.odelza.com/api/checkout-test/notifications?data.id=42', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-request-id': 'request-1',
        'x-signature': `ts=1700000000,v1=${'a'.repeat(64)}`, authorization: 'must-not-forward', ...headers },
      body: JSON.stringify(body),
    });
  try {
    let calls = 0; let captured;
    globalThis.fetch = async (url, options) => { calls++; captured = { url, options };
      return Response.json({ received: true, secret: 'must-not-leak' }); };
    delete process.env.CHECKOUT_TEST_ENABLED;
    assert.equal((await POST(request())).status, 404);
    assert.equal(calls, 0);
    Object.assign(process.env, { CHECKOUT_TEST_ENABLED: '1', CHECKOUT_TEST_RUNTIME: 'vps-test',
      CHECKOUT_TEST_BACKEND_URL: 'http://backend:9000' });
    const response = await POST(request());
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { received: true });
    assert.equal(captured.url, 'http://backend:9000/checkout-test/notifications?data.id=42');
    assert.equal(captured.options.headers['x-request-id'], 'request-1');
    assert.equal(captured.options.headers.authorization, undefined);
    assert.equal(captured.options.headers.cookie, undefined);
    assert.equal(captured.options.redirect, 'error');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    for (const [headers, body] of [[{ 'x-signature': '' }, undefined], [{}, { type: 'payment', data: { id: '43' } }],
      [{}, { type: 'payment', data: { id: '42' }, extra: 'x'.repeat(17000) }]]) {
      assert.equal((await POST(request(headers, body))).status, 400);
    }
    assert.equal(calls, 1);
    globalThis.fetch = async () => Response.json({ error: { message: 'secret' } }, { status: 401 });
    assert.equal((await POST(request())).status, 401);
    process.env.CHECKOUT_TEST_BACKEND_URL = 'https://unapproved.example';
    assert.equal((await POST(request())).status, 503);
  } finally { process.env = previous; globalThis.fetch = originalFetch; }
});
