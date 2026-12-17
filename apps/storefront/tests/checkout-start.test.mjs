import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canStartCheckout, checkoutAvailability, checkoutStart, resolveCheckoutMode, submitCheckout,
} from '../lib/checkout-start.ts';

const origin = 'http://storefront.example.test';
const backend = 'http://backend.example.test';
const token = '1'.repeat(64);
const hosted = {
  mode: 'mercadopago', checkout_url: 'https://www.mercadopago.com.co/checkout/v1/redirect?order_id=order-fixture',
  total: 20000, currency: 'COP',
};
const post = ({ from = origin, body, query = '' } = {}) => new Request(`${origin}/api/checkout/start${query}`, {
  method: 'POST', headers: { ...(from ? { origin: from } : {}), 'x-selection-token': 'ignored', authorization: 'ignored' }, body,
});
const options = { mode: 'mercadopago', backend, origin, readToken: async () => token };

test('availability is development-only, opt-in and excluded from the demo or alternate catalog', async () => {
  for (const [runtime, value, demo, approved, expected] of [
    ['development', 'mercadopago', false, true, 'mercadopago'],
    ['production', 'mercadopago', false, true, null], ['test', 'mercadopago', false, true, null],
    ['development', undefined, false, true, null], ['development', 'mercadopago', true, true, null],
    ['development', 'mercadopago', false, false, null],
  ]) assert.equal(resolveCheckoutMode(runtime, value, demo, approved), expected);
});

test('legacy preview, test and off modes never read ownership or contact Medusa', async () => {
  let calls = 0;
  const neverSend = () => { calls += 1; return Response.json({ enabled: true }); };
  let tokenReads = 0;
  const readToken = async () => { tokenReads += 1; return token; };
  for (const legacy of ['preview', 'test', 'off']) {
    const mode = resolveCheckoutMode('development', legacy, false, true);
    const disabled = await checkoutAvailability(mode, backend, neverSend);
    assert.equal(disabled.status, 200, legacy);
    assert.deepEqual(await disabled.json(), { enabled: false }, legacy);
    const start = await checkoutStart(post(), { ...options, mode, readToken }, neverSend);
    assert.equal(start.status, 404, legacy);
    assert.equal(start.headers.get('set-cookie'), null, legacy);
  }
  assert.equal(tokenReads, 0);
  assert.equal(calls, 0, 'disabled checkout must not contact Medusa');
});

test('GET is anonymous, no-store and returns only a strict boolean', async () => {
  for (const [makeResponse, enabled] of [
    [() => Response.json({ enabled: true, internal: 'ignored' }), true],
    [() => Response.json({ enabled: 'true' }), false], [() => Response.json({ enabled: false }), false],
    [() => Response.json({ enabled: true }, { status: 503 }), false], [() => new Response('not JSON'), false],
    [() => { throw new Error('fake outage'); }, false],
  ]) {
    let calls = 0;
    const result = await checkoutAvailability(options.mode, backend, (url, init) => {
      calls += 1;
      assert.equal(url, `${backend}/checkout/start`);
      assert.equal(init.method, 'GET');
      assert.deepEqual([...new Headers(init.headers)], [['x-ferready-checkout-mode', 'mercadopago']]);
      assert.equal(init.redirect, 'error');
      return makeResponse();
    });
    assert.equal(calls, 1);
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('cache-control'), 'no-store');
    assert.equal(result.headers.get('set-cookie'), null);
    assert.deepEqual(await result.json(), { enabled });
  }
});

test('POST rejects other origins, missing or malformed ownership and all supplied cart fields', async () => {
  let calls = 0;
  const send = () => { calls += 1; return Response.json(hosted); };
  for (const [request, readToken, status] of [
    [post({ from: '' }), options.readToken, 403], [post({ from: `${origin}/` }), options.readToken, 403],
    [post({ from: 'https://other.example.test' }), options.readToken, 403],
    [post(), async () => undefined, 401], [post(), async () => 'invalid', 401],
    [post({ query: '?cart_id=browser' }), options.readToken, 400],
    ...['{"cart_id":"browser"}', '{"total":1}', '{"client_credentials":"browser"}', 'null', '[]', ' ', '{', '{}'.padStart(513)].map(body => [post({ body }), options.readToken, 400]),
  ]) {
    const result = await checkoutStart(request, { ...options, readToken }, send);
    assert.equal(result.status, status);
    assert.equal(result.headers.get('set-cookie'), null);
  }
  assert.equal(calls, 0);
});

test('POST forwards only existing ownership, never a body, and projects the response', async () => {
  for (const body of [undefined, ' { } ']) {
    const request = post({ body });
    request.headers.set('x-ferready-checkout-mode', 'test');
    const result = await checkoutStart(request, options, (url, init) => {
      assert.equal(url, `${backend}/checkout/start`);
      assert.equal(init.method, 'POST');
      assert.deepEqual([...new Headers(init.headers)], [['x-ferready-checkout-mode', 'mercadopago'], ['x-selection-token', token]]);
      assert.equal(init.cache, 'no-store');
      assert.equal(init.redirect, 'error');
      assert.equal(init.body, undefined);
      return Response.json({ ...hosted, order_id: 'ignored', credential: 'ignored' }, { headers: { 'Set-Cookie': 'ignored=1' } });
    });
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('cache-control'), 'no-store');
    assert.equal(result.headers.get('set-cookie'), null);
    assert.deepEqual(await result.json(), hosted);
  }
});

const localPreviewPaths = [
  '/checkout/prueba', '/checkout/prueba?paid=true', '/checkout/prueba#paid', '/checkout/%70rueba',
  `${origin}/checkout/prueba`, 'https://storefront.example.test/checkout/prueba',
];
const legacyPayloads = [
  { ...hosted, mode: 'preview', checkout_url: '/checkout/prueba' },
  ...['preview', 'test', 'off', 'live'].map(mode => ({ ...hosted, mode })),
];

test('POST validates mode, integer COP totals and the exact HTTPS Mercado Pago hosts', async () => {
  for (const host of ['www.mercadopago.com.co', 'www.mercadopago.com', 'sandbox.mercadopago.com.co', 'sandbox.mercadopago.com']) {
    const expected = { ...hosted, checkout_url: `https://${host}/checkout/v1/redirect?order_id=order-fixture` };
    const result = await checkoutStart(post(), options, () => Response.json(expected));
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), expected);
  }
  for (const payload of [
    ...legacyPayloads,
    ...[0, -1, 0.5, '20000', Number.MAX_SAFE_INTEGER + 1].map(total => ({ ...hosted, total })),
    { ...hosted, currency: 'USD' },
    ...[
      ...localPreviewPaths, '//other.example.test', 'http://www.mercadopago.com.co', '//www.mercadopago.com.co',
      'https://www.mercadopago.com.co.example.test', 'https://api.mercadopago.com',
      'https://fake@www.mercadopago.com.co', 'https://www.mercadopago.com.co:444',
    ].map(checkout_url => ({ ...hosted, checkout_url })),
  ]) {
    const result = await checkoutStart(post(), options, () => Response.json(payload));
    assert.equal(result.status, 502, JSON.stringify(payload));
    assert.deepEqual(Object.keys(await result.json()), ['message']);
  }
  const rejected = await checkoutStart(post(), options, () => Response.json({ internal: 'ignored' }, { status: 409 }));
  assert.equal(rejected.status, 409);
  assert.deepEqual(Object.keys(await rejected.json()), ['message']);
});

test('checkout stays disabled for demo, availability off, empty, pending or busy carts and missing totals', () => {
  const cart = [{ slug: 'fixture', quantity: 2 }];
  const commerce = { mode: 'commerce', items: [{ ...cart[0], unit_price: 10000, total: 20000 }], totals: { currency_code: 'cop', total: 20000 } };
  const ready = { selection: true, enabled: true, ready: true, busy: false, error: '', cart, commerce };
  assert.equal(canStartCheckout(ready), true);
  for (const patch of [
    { selection: false }, { enabled: false }, { ready: false }, { busy: true }, { error: 'stale cart' }, { cart: [] }, { commerce: null },
    { commerce: { ...commerce, items: [{ ...cart[0], unit_price: null, total: null }] } },
    { commerce: { ...commerce, totals: { currency_code: 'cop', total: 0 } } },
  ]) assert.equal(canStartCheckout({ ...ready, ...patch }), false);
});

test('client submits no data, guards duplicate clicks, reports errors and retries to a validated URL', async () => {
  const active = { current: null };
  const states = [], destinations = [];
  let calls = 0, reply;
  const onState = state => states.push(state);
  const navigate = url => destinations.push(url);
  const send = (url, init) => {
    calls += 1;
    assert.equal(url, '/api/checkout/start');
    assert.equal(init.method, 'POST');
    assert.equal(init.credentials, 'same-origin');
    assert.equal(init.body, undefined);
    return new Promise(resolve => { reply = resolve; });
  };
  await submitCheckout(false, active, onState, navigate, send);
  const first = submitCheckout(true, active, onState, navigate, send);
  await submitCheckout(true, active, onState, navigate, send);
  assert.equal(calls, 1);
  assert.deepEqual(states, ['pending']);
  reply(Response.json({ ...hosted, checkout_url: '//other.example.test' }));
  await first;
  assert.deepEqual(destinations, []);
  assert.deepEqual(states, ['pending', 'error']);
  const retry = submitCheckout(true, active, onState, navigate, send);
  reply(Response.json(hosted));
  await retry;
  assert.equal(calls, 2);
  assert.deepEqual(destinations, [hosted.checkout_url]);
});

test('client does not navigate to local preview URLs or accept legacy response modes', async () => {
  for (const payload of [...legacyPayloads, ...localPreviewPaths.map(checkout_url => ({ ...hosted, checkout_url }))]) {
    const active = { current: null };
    const states = [], destinations = [];
    await submitCheckout(true, active, state => states.push(state), url => destinations.push(url),
      () => Response.json(payload));
    assert.deepEqual(destinations, [], JSON.stringify(payload));
    assert.deepEqual(states, ['pending', 'error']);
    assert.equal(active.current, null);
  }
});
