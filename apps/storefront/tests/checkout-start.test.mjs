import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canStartCheckout, checkoutAvailability, checkoutStart, resolveCheckoutMode, submitCheckout,
} from '../lib/checkout-start.ts';

const origin = 'http://storefront.example.test';
const backend = 'http://backend.example.test';
const token = '1'.repeat(64);
const preview = { mode: 'preview', checkout_url: '/checkout/prueba', total: 20000, currency: 'COP' };
const post = ({ from = origin, body, query = '' } = {}) => new Request(`${origin}/api/checkout/start${query}`, {
  method: 'POST', headers: { ...(from ? { origin: from } : {}), 'x-selection-token': 'ignored', authorization: 'ignored' }, body,
});
const options = { mode: 'preview', backend, origin, readToken: async () => token };

test('availability is development-only, opt-in and excluded from the demo or alternate catalog', async () => {
  for (const [runtime, value, demo, approved, expected] of [
    ['development', 'preview', false, true, 'preview'], ['development', 'test', false, true, 'test'],
    ['production', 'preview', false, true, null], ['production', 'test', false, true, null],
    ['test', 'test', false, true, null], ['development', undefined, false, true, null],
    ['development', 'off', false, true, null], ['development', 'preview', true, true, null],
    ['development', 'preview', false, false, null],
  ]) assert.equal(resolveCheckoutMode(runtime, value, demo, approved), expected);
  let calls = 0;
  const neverSend = () => { calls += 1; return Response.json({ enabled: true }); };
  const disabled = await checkoutAvailability(null, backend, neverSend);
  assert.deepEqual(await disabled.json(), { enabled: false });
  const start = await checkoutStart(post(), { ...options, mode: null }, neverSend);
  assert.equal(start.status, 404);
  assert.equal(start.headers.get('set-cookie'), null);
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
    const result = await checkoutAvailability('preview', backend, (url, init) => {
      calls += 1;
      assert.equal(url, `${backend}/checkout/start`);
      assert.equal(init.method, 'GET');
      assert.deepEqual([...new Headers(init.headers)], [['x-ferready-checkout-mode', 'preview']]);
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
  const send = () => { calls += 1; return Response.json(preview); };
  for (const [request, readToken, status] of [
    [post({ from: '' }), options.readToken, 403], [post({ from: `${origin}/` }), options.readToken, 403],
    [post({ from: 'https://other.example.test' }), options.readToken, 403],
    [post(), async () => undefined, 401], [post(), async () => 'invalid', 401],
    [post({ query: '?cart_id=browser' }), options.readToken, 400],
    ...['{"cart_id":"browser"}', '{"total":1}', 'null', '[]', ' ', '{', '{}'.padStart(513)].map(body => [post({ body }), options.readToken, 400]),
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
      assert.deepEqual([...new Headers(init.headers)], [['x-ferready-checkout-mode', 'preview'], ['x-selection-token', token]]);
      assert.equal(init.cache, 'no-store');
      assert.equal(init.redirect, 'error');
      assert.equal(init.body, undefined);
      return Response.json({ ...preview, order_id: 'ignored', credential: 'ignored' }, { headers: { 'Set-Cookie': 'ignored=1' } });
    });
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('cache-control'), 'no-store');
    assert.equal(result.headers.get('set-cookie'), null);
    assert.deepEqual(await result.json(), preview);
  }
});

test('POST validates mode, literal preview path, integer COP totals and the exact HTTPS test hosts', async () => {
  const testStart = { ...preview, mode: 'test' };
  for (const host of ['www.mercadopago.com.co', 'www.mercadopago.com', 'sandbox.mercadopago.com.co', 'sandbox.mercadopago.com']) {
    const result = await checkoutStart(post(), { ...options, mode: 'test' }, () => Response.json({ ...testStart, checkout_url: `https://${host}/checkout/v1/redirect?order_id=ORDTEST` }));
    assert.equal(result.status, 200);
  }
  for (const [mode, payload] of [
    ...['//other.example.test', '/checkout/prueba?paid=true', '/checkout/prueba#paid', '/checkout/%70rueba', 'https://storefront.example.test/checkout/prueba'].map(checkout_url => ['preview', { ...preview, checkout_url }]),
    ...[0, -1, 0.5, '20000', Number.MAX_SAFE_INTEGER + 1].map(total => ['preview', { ...preview, total }]),
    ['preview', { ...preview, currency: 'USD' }], ['preview', { ...preview, mode: 'live' }],
    ['preview', { ...testStart, checkout_url: 'https://www.mercadopago.com.co/checkout' }],
    ...['http://www.mercadopago.com.co', '//www.mercadopago.com.co', 'https://www.mercadopago.com.co.example.test', 'https://api.mercadopago.com', 'https://fake@www.mercadopago.com.co', 'https://www.mercadopago.com.co:444'].map(checkout_url => ['test', { ...testStart, checkout_url }]),
  ]) {
    const result = await checkoutStart(post(), { ...options, mode }, () => Response.json(payload));
    assert.equal(result.status, 502);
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
  reply(Response.json({ ...preview, checkout_url: '//other.example.test' }));
  await first;
  assert.deepEqual(destinations, []);
  assert.deepEqual(states, ['pending', 'error']);
  const retry = submitCheckout(true, active, onState, navigate, send);
  reply(Response.json(preview));
  await retry;
  assert.equal(calls, 2);
  assert.deepEqual(destinations, ['/checkout/prueba']);
});
