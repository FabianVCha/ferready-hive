import test from 'node:test';
import assert from 'node:assert/strict';
import { GET as catalog, POST as start } from '../app/api/checkout-test/route.ts';
import { GET as session } from '../app/api/checkout-test/sessions/[checkout_id]/route.ts';
import { createCheckoutClient, formatCOP, recoverCheckoutId } from '../lib/checkout-test/client.ts';
import * as contract from '../lib/checkout-test/contract.ts';
import * as checkoutClient from '../lib/checkout-test/client.ts';

const owner = 'a'.repeat(64);
const cookie = `checkout_test_guest=${owner}`;
const id = 'ct_test123';
const item = { sku: 'ferready-checkout-test-tool', title: 'Herramienta de prueba', unit_amount: 1000000 };
const summary = { items: [{ ...item, quantity: 1, subtotal: 1000000 }], shipping: 0, tax: 0, total: 1000000, currency_code: 'cop' };
const input = { items: [{ sku: item.sku, quantity: 1 }], email: 'sandbox@example.com', shipping_address: { first_name: 'Prueba', last_name: 'Sandbox', address_1: 'Calle de prueba', city: 'Bogotá', postal_code: '110111', country_code: 'co', phone: '3000000000' }, delivery_option_id: 'test-shipping' };
const catalogData = { environment: 'test', currency_code: 'cop', items: [{ ...item, available_quantity: 10, initial_stock: 10 }], delivery_options: [{ id: 'test-shipping', label: 'Envío de prueba', amount: 0 }] };

test('catalog validates native availability independently from unchanged receipt lines', () => {
  const native = { ...item, sku: 'checkout-test-103740', unit_amount: 500000, available_quantity: 3, initial_stock: 10 };
  assert.deepEqual(contract.parseCatalog({ ...catalogData, items: [native] }).items, [native]);
  for (const available_quantity of [undefined, -1, 1.5, '10', null]) {
    assert.throws(() => contract.parseCatalog({ ...catalogData, items: [{ ...native, available_quantity }] }));
  }
  for (const initial_stock of [undefined, 0, 9, 11, '10']) {
    assert.throws(() => contract.parseCatalog({ ...catalogData, items: [{ ...native, initial_stock }] }));
  }
  assert.equal(contract.parseCatalog({ ...catalogData, items: [{ ...native, available_quantity: 0 }] }).items[0].available_quantity, 0);
  assert.deepEqual(contract.parseSession({ ...pending, status: 'paid', receipt: { ...summary, order_id: 'order_1', reference: 'TEST-1' } }).summary, summary);
});

test('SKU hints only select server items, recovery wins, quantity caps at native stock and ten', () => {
  const items = [{ ...item, available_quantity: 4, initial_stock: 10 }, { ...item, sku: 'checkout-test-other', available_quantity: 15, initial_stock: 10 }];
  const data = { ...catalogData, items };
  assert.equal(checkoutClient.selectCatalogSku(data, '?sku=checkout-test-other&unit_amount=1', null), 'checkout-test-other');
  assert.equal(checkoutClient.selectCatalogSku(data, '?sku=unknown', null), item.sku);
  assert.equal(checkoutClient.selectCatalogSku(data, '?sku=checkout-test-other', id), '');
  assert.equal(checkoutClient.catalogQuantityLimit(items[0]), 4);
  assert.equal(checkoutClient.catalogQuantityLimit(items[1]), 10);
  assert.equal(checkoutClient.catalogQuantityLimit({ ...items[0], available_quantity: 0 }), 0);
  assert.equal(checkoutClient.catalogQuantityLimit(undefined), 0);
});
const pending = { environment: 'test', currency_code: 'cop', checkout_id: id, status: 'pending', summary, receipt: null };
const started = { ...pending, redirect_url: 'https://www.mercadopago.com.co/checkout/v1/redirect?pref_id=test' };
function request(method = 'GET', body = input, headers = {}) {
  return new Request('https://shop.example/api/checkout-test', { method, headers: { cookie, ...(method === 'POST' ? { origin: 'https://shop.example', 'content-type': 'application/json', 'idempotency-key': 'test-operation-123' } : {}), ...headers }, ...(method === 'POST' ? { body: JSON.stringify(body) } : {}) });
}
async function statusRequest(headers = {}) {
  return session(request('GET', null, headers), { params: Promise.resolve({ checkout_id: id }) });
}
function upstream(data, status = 200) { return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } }); }
async function withServer(fn) {
  const saved = { enabled: process.env.CHECKOUT_TEST_ENABLED, url: process.env.CHECKOUT_TEST_BACKEND_URL, fetch: globalThis.fetch };
  process.env.CHECKOUT_TEST_ENABLED = '1';
  process.env.CHECKOUT_TEST_BACKEND_URL = 'http://127.0.0.1:9100';
  try { await fn(); } finally {
    for (const [key, value] of [['CHECKOUT_TEST_ENABLED', saved.enabled], ['CHECKOUT_TEST_BACKEND_URL', saved.url]]) value === undefined ? delete process.env[key] : process.env[key] = value;
    globalThis.fetch = saved.fetch;
  }
}
test('default-off routes perform no upstream work; explicit local backend required', () => withServer(async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls++; return upstream(catalogData); };
  delete process.env.CHECKOUT_TEST_ENABLED;
  for (const response of [await catalog(request()), await start(request('POST')), await statusRequest()]) {
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: { code: 'not_found', message: 'No disponible.', retryable: false } });
    assert.equal(response.headers.get('cache-control'), 'no-store');
  }
  process.env.CHECKOUT_TEST_ENABLED = '1';
  for (const url of [undefined, 'https://production.example', 'http://localhost:9000/path', 'http://user:pass@localhost:9000', 'http://localhost.evil:9000']) {
    url === undefined ? delete process.env.CHECKOUT_TEST_BACKEND_URL : process.env.CHECKOUT_TEST_BACKEND_URL = url;
    assert.equal((await catalog(request())).status, 503);
  }
  assert.equal(calls, 0);
}));
test('catalog issues private random owner cookie; only cookie ownership is forwarded', () => withServer(async () => {
  let captured;
  globalThis.fetch = async (url, options) => { captured = { url, options }; return upstream({ ...catalogData, provider_secret: 'must-not-leak' }); };
  const response = await catalog(request('GET', null, { cookie: '', 'x-checkout-test-token': owner, authorization: 'browser-secret' }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), catalogData);
  assert.match(response.headers.get('set-cookie'), /checkout_test_guest=[a-f0-9]{64}; Path=\/api\/checkout-test; HttpOnly; SameSite=Lax/);
  assert.equal(captured.url, 'http://127.0.0.1:9100/checkout-test/catalog');
  assert.match(captured.options.headers['x-checkout-test-token'], /^[a-f0-9]{64}$/);
  assert.notEqual(captured.options.headers['x-checkout-test-token'], owner);
  assert.equal(captured.options.headers.authorization, undefined);
  assert.equal(captured.options.redirect, 'error');
  assert.equal(captured.options.cache, 'no-store');
}));
test('production owner cookies are secure and status IDs cannot escape their backend route', () => withServer(async () => {
  const previous = process.env.NODE_ENV;
  let calls = 0;
  globalThis.fetch = async () => { calls++; return upstream(catalogData); };
  try {
    process.env.NODE_ENV = 'production';
    const response = await catalog(request('GET', null, { cookie: '' }));
    assert.match(response.headers.get('set-cookie'), /; Secure$/);
    assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow');
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    const rejected = await session(request(), { params: Promise.resolve({ checkout_id: '../production?token=secret' }) });
    assert.equal(rejected.status, 400);
    assert.equal(calls, 1);
  } finally { previous === undefined ? delete process.env.NODE_ENV : process.env.NODE_ENV = previous; }
}));
test('start rejects CSRF, missing ownership, missing key, unknown fields and amount tampering before fetch', () => withServer(async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls++; return upstream(started); };
  for (const [body, headers, expected] of [
    [input, { origin: 'https://evil.example' }, 400], [input, { origin: '' }, 400],
    [input, { cookie: '', 'x-checkout-test-token': owner }, 401], [input, { 'idempotency-key': '' }, 400],
    [{ ...input, total: 1 }, {}, 400], [{ ...input, items: [{ sku: item.sku, quantity: 0 }] }, {}, 400],
    [{ ...input, items: [{ sku: item.sku, quantity: 11 }] }, {}, 400],
    [{ ...input, items: [{ sku: item.sku, quantity: 1 }, { sku: 'checkout-test-other', quantity: 1 }] }, {}, 400],
    [{ ...input, items: [{ sku: item.sku, quantity: 1, unit_amount: 1 }] }, {}, 400],
    [{ ...input, shipping_address: { ...input.shipping_address, country_code: 'us' } }, {}, 400],
    [{ ...input, delivery_option_id: '' }, {}, 400], [input, { 'content-type': 'text/plain' }, 400],
  ]) {
    const response = await start(request('POST', body, headers));
    assert.equal(response.status, expected);
    assert.deepEqual(Object.keys(await response.json()), ['error']);
  }
  assert.equal(calls, 0);
}));
test('start and status preserve owner/key and validated backend truth, never query payment claims', () => withServer(async () => {
  const seen = [];
  globalThis.fetch = async (url, options) => { seen.push({ url, options }); return upstream(url.endsWith('/start') ? started : pending); };
  const response = await start(request('POST'));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { environment: 'test', currency_code: 'cop', checkout_id: id, status: 'pending', redirect_url: started.redirect_url, summary });
  assert.equal(seen[0].options.headers['x-checkout-test-token'], owner);
  assert.equal(seen[0].options.headers['Idempotency-Key'], 'test-operation-123');
  assert.equal(seen[0].url, 'http://127.0.0.1:9100/checkout-test/start');
  assert.deepEqual(JSON.parse(seen[0].options.body), input);
  assert.deepEqual(await (await statusRequest()).json(), pending);
  assert.equal(seen[1].url, `http://127.0.0.1:9100/checkout-test/sessions/${id}`);
  assert.equal((await statusRequest({ cookie: '' })).status, 401);
  globalThis.fetch = async () => upstream({ error: { code: 'not_found', message: 'private owner data', retryable: false } }, 404);
  assert.deepEqual(await (await statusRequest({ cookie: `checkout_test_guest=${'b'.repeat(64)}` })).json(), { error: { code: 'not_found', message: 'No disponible.', retryable: false } });
}));
test('upstream validation blocks secret errors, production data, hostile redirects and uncompleted receipts', () => withServer(async () => {
  for (const redirect_url of ['http://sandbox.mercadopago.com.co/a', 'https://sandbox.mercadopago.com.co.evil/a', 'https://user:pass@sandbox.mercadopago.com.co/a', 'javascript:alert(1)']) {
    globalThis.fetch = async () => upstream({ ...started, redirect_url });
    assert.equal((await start(request('POST'))).status, 503);
  }
  for (const data of [{ ...pending, environment: 'production' }, { ...pending, status: 'paid' }, { ...pending, receipt: { ...summary, order_id: 'order_1', reference: 'TEST-1' } }, { ...pending, summary: { ...summary, total: 1 } }]) {
    globalThis.fetch = async () => upstream(data);
    assert.equal((await statusRequest()).status, 503);
  }
  globalThis.fetch = async () => upstream({ error: { code: 'provider', message: 'ACCESS_TOKEN=secret', retryable: true } }, 503);
  const error = await start(request('POST'));
  assert.equal(error.status, 503);
  assert.deepEqual(await error.json(), { error: { code: 'unavailable', message: 'Servicio de prueba no disponible. Reintente la misma operación.', retryable: true } });
  globalThis.fetch = async () => upstream({ ...pending, status: 'paid', receipt: { ...summary, order_id: 'order_1', reference: 'TEST-1' } });
  assert.equal((await statusRequest()).status, 200);
}));
test('processing conflicts remain retryable and upstream timeout/body limits fail closed', () => withServer(async () => {
  globalThis.fetch = async () => upstream({ error: { code: 'invalid_input', message: 'private', retryable: false } }, 400);
  const invalid = await start(request('POST'));
  assert.equal((await invalid.json()).error.code, 'invalid_input');
  globalThis.fetch = async () => upstream({ error: { code: 'processing', message: 'private', retryable: true } }, 409);
  const conflict = await start(request('POST'));
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).error.retryable, true);
  globalThis.fetch = async () => new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(131073)); controller.close(); } }));
  assert.equal((await catalog(request())).status, 503);
  assert.equal((await start(request('POST', { ...input, email: 'x'.repeat(17000) }))).status, 400);
  globalThis.fetch = async (_url, { signal }) => { throw signal.reason || new DOMException('Timed out', 'TimeoutError'); };
  assert.equal((await catalog(request())).status, 503);
}));
test('client keeps retry key stable, changes it with input, stores only checkout id, validates redirect', async () => {
  const saved = new Map(); const calls = []; let key = 0; let fail = true;
  const storage = { getItem: k => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v), removeItem: k => saved.delete(k) };
  const client = createCheckoutClient({ storage, randomUUID: () => `operation-${++key}`, fetcher: async (url, options) => {
    calls.push({ url, options });
    if (fail) return upstream({ error: { code: 'unavailable', message: 'Retry', retryable: true } }, 503);
    return upstream(started);
  } });
  await assert.rejects(client.start(input));
  fail = false;
  assert.equal((await client.start(input)).checkout_id, id);
  assert.equal(calls[0].options.headers['Idempotency-Key'], calls[1].options.headers['Idempotency-Key']);
  await client.start({ ...input, email: 'changed@example.com' });
  assert.notEqual(calls[1].options.headers['Idempotency-Key'], calls[2].options.headers['Idempotency-Key']);
  assert.deepEqual([...saved.values()], [id]);
  assert.equal(recoverCheckoutId('?checkout_id=ct_test123&status=approved', storage), id);
  assert.equal(recoverCheckoutId('?checkout_id=%3Cscript%3E', storage), null);
  assert.match(formatCOP(1000000), /10[.\s]000/);
});
test('client polling is bounded, ignores return claims, aborts and never prints an unverified receipt', async () => {
  const storage = { getItem: () => null, setItem() {}, removeItem() {} }; let calls = 0;
  const client = createCheckoutClient({ storage, randomUUID: () => 'key', fetcher: async url => { calls++; assert.equal(url, `/api/checkout-test/sessions/${id}`); return upstream(pending); }, wait: async () => {} });
  const states = [];
  await client.poll(id, new AbortController().signal, state => states.push(state));
  assert.equal(calls, 20); assert.equal(states.length, 20);
  const abort = new AbortController(); abort.abort();
  await assert.rejects(client.poll(id, abort.signal, () => {}));
  assert.equal(calls, 20);
});
test('client retries processing and network uncertainty with the original key and rejects hostile provider results', async () => {
  const storage = { getItem: () => null, setItem() { throw new Error('Storage disabled'); }, removeItem() {} };
  const keys = []; let result = 0;
  const client = createCheckoutClient({ storage, randomUUID: () => 'stable-operation', fetcher: async (_url, options) => {
    keys.push(options.headers['Idempotency-Key']);
    result++;
    if (result === 1) throw new TypeError('network');
    if (result === 2) return upstream({ error: { code: 'processing', message: 'private', retryable: true } }, 409);
    if (result === 3) return upstream({ ...started, redirect_url: 'https://evil.example/?status=approved' });
    return upstream(started);
  } });
  await assert.rejects(client.start(input), error => error.status === 503 && error.retryable);
  await assert.rejects(client.start(input), error => error.status === 409 && error.retryable);
  await assert.rejects(client.start(input), /Invalid provider URL/);
  assert.equal((await client.start(input)).checkout_id, id);
  assert.deepEqual(keys, Array(4).fill('stable-operation'));
});
test('client confirms only a matching completed backend order and supports extended terminal status', async () => {
  const storage = { getItem: () => id, setItem() {}, removeItem() {} };
  let data = { ...pending, status: 'paid', receipt: null };
  const client = createCheckoutClient({ storage, fetcher: async () => upstream(data) });
  const states = [];
  await assert.rejects(client.poll(id, new AbortController().signal, state => states.push(state)));
  assert.equal(states.length, 0);
  data = { ...pending, status: 'paid', receipt: { ...summary, order_id: 'order_done', reference: '<script>not markup</script>' } };
  await client.poll(id, new AbortController().signal, state => states.push(state));
  assert.equal(states[0].receipt.order_id, 'order_done');
  for (const status of ['failed', 'cancelled', 'expired', 'refunded', 'disputed']) {
    data = { ...pending, status };
    await client.poll(id, new AbortController().signal, state => assert.equal(state.receipt, null));
  }
});
test('backend processing and post-payment adverse states cross the real contract seam', () => withServer(async () => {
  globalThis.fetch = async () => upstream({ ...pending, status: 'processing', summary: null });
  assert.equal((await statusRequest()).status, 200);
  for (const status of ['refunded', 'disputed']) {
    const data = { ...pending, status, receipt: { ...summary, order_id: 'order_done', reference: 'TEST-1' } };
    globalThis.fetch = async () => upstream(data);
    assert.deepEqual(await (await statusRequest()).json(), data);
  }
  globalThis.fetch = async () => upstream({ ...started, redirect_url: 'https://www.mercadopago.com/mco/checkout/v1/redirect?pref_id=test' });
  assert.equal((await start(request('POST'))).status, 200);
  globalThis.fetch = async () => upstream({ ...started, redirect_url: 'https://www.mercadopago.com.co/not-checkout' });
  assert.equal((await start(request('POST'))).status, 503);
}));
test('unknown starts retain an opaque operation key across reload and block changed input', async () => {
  const saved = new Map(); const keys = [];
  const storage = { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value), removeItem: key => saved.delete(key) };
  const uncertain = createCheckoutClient({ storage, randomUUID: () => 'original-operation', fetcher: async (_url, options) => {
    keys.push(options.headers['Idempotency-Key']); throw new TypeError('network');
  } });
  await assert.rejects(uncertain.start(input));
  await assert.rejects(uncertain.start({ ...input, email: 'different@example.test' }), error => error.status === 409);
  const restored = createCheckoutClient({ storage, randomUUID: () => 'must-not-create', fetcher: async (_url, options) => {
    keys.push(options.headers['Idempotency-Key']); return upstream(started);
  } });
  await restored.start(input);
  assert.deepEqual(keys, ['original-operation', 'original-operation']);
  assert.deepEqual([...saved.values()], [id]);
});
test('definitive invalid input can be corrected without releasing an uncertain operation', async () => {
  const values = new Map(); const keys = [];
  const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
  let calls = 0;
  const client = createCheckoutClient({ storage, randomUUID: () => `operation-${calls + 1}`, fetcher: async (_url, options) => {
    keys.push(options.headers['Idempotency-Key']); calls++;
    return calls === 1 ? upstream({ error: { code: 'invalid_input', retryable: false } }, 400) : upstream(started);
  } });
  await assert.rejects(client.start({ ...input, email: 'buyer..test@example.test' }), error => error.status === 400);
  assert.equal(values.size, 0);
  assert.equal((await client.start({ ...input, email: 'buyer.test@example.test' })).checkout_id, id);
  assert.equal(calls, 2);
  assert.notEqual(keys[0], keys[1]);
});
test('a stalled upstream stream is cancelled by the ten-second deadline', { timeout: 12000 }, () => withServer(async () => {
  let cancelled = false;
  globalThis.fetch = async () => new Response(new ReadableStream({ cancel() { cancelled = true; } }));
  // AbortSignal.timeout uses an unreferenced timer; keep the test process alive until its deadline.
  const keepAlive = setInterval(() => {}, 1000);
  try {
    const response = await catalog(request());
    assert.equal(response.status, 503);
    assert.equal(cancelled, true);
    assert.deepEqual(await response.json(), { error: { code: 'unavailable', message: 'Servicio de prueba no disponible. Reintente la misma operación.', retryable: true } });
  } finally { clearInterval(keepAlive); }
}));
