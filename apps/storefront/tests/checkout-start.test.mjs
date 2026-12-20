import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canStartCheckout, checkoutAvailability, checkoutStart, resolveCheckoutMode, submitCheckout,
} from '../lib/checkout-start.ts';

const origin = 'http://storefront.example.test';
const backend = 'http://127.0.0.1:9000';
const token = '1'.repeat(64);
const hosted = {
  mode: 'mercadopago', checkout_url: 'https://www.mercadopago.com.co/checkout/v1/redirect?order_id=order-fixture',
  total: 20000, currency: 'COP',
};
const contact = {
  email: 'buyer@example.test',
  address: { state: 'Distrito de prueba', city: 'Ciudad de prueba', street_name: 'Calle 10', street_number: '12-34', neighborhood: 'Barrio de prueba', zip_code: '011111' },
};
const post = ({ from = origin, body = JSON.stringify(contact), query = '', media = 'application/json', headers = {} } = {}) => new Request(`${origin}/api/checkout/start${query}`, {
  method: 'POST', headers: { ...(from ? { origin: from } : {}), ...(media ? { 'content-type': media } : {}),
    'x-selection-token': 'ignored', authorization: 'ignored', cookie: 'ferready-selection=ignored', ...headers }, body,
  ...(body instanceof ReadableStream ? { duplex: 'half' } : {}),
});
const options = { mode: 'mercadopago', backend, origin, readToken: async () => token };

test('the storefront can discover local checkout without its own switch, but requires explicit production configuration', async () => {
  for (const [runtime, demo, approved, expected] of [
    ['development', false, true, 'mercadopago'],
    ['production', false, true, null], ['test', false, true, null],
    ['development', true, true, null], ['development', false, false, null],
  ]) assert.equal(resolveCheckoutMode(runtime, demo, approved), expected);
});

test('the production checkout uses the private Compose backend and never accepts a sandbox handoff', async () => {
  assert.equal(resolveCheckoutMode('production', false, true, 'mercadopago'), 'mercadopago');
  assert.equal(resolveCheckoutMode('production', true, true, 'mercadopago'), null);
  assert.equal(resolveCheckoutMode('production', false, true, 'test'), null);
  const publicOrigin = 'https://storefront.example.test';
  const production = { ...options, backend: 'http://backend:9000', origin: publicOrigin, live: true };
  const send = (url, init) => {
    assert.equal(url, 'http://backend:9000/checkout/start');
    assert.equal(init.redirect, 'error');
    return Response.json(init.method === 'GET' ? { enabled: true } : hosted);
  };
  const availability = await checkoutAvailability(production.mode, production.backend, send, true);
  assert.deepEqual(await availability.json(), { enabled: true });
  const started = await checkoutStart(post({ from: publicOrigin }), production, send);
  assert.equal(started.status, 200);
  const sandbox = await checkoutStart(post({ from: publicOrigin }), production, () => Response.json({
    ...hosted, checkout_url: hosted.checkout_url.replace('www.', 'sandbox.'),
  }));
  assert.equal(sandbox.status, 502);
  for (const config of [{ backend: 'http://127.0.0.1:18410' }, { origin }, { backend: 'https://backend:9000' }]) {
    const denied = await checkoutStart(post({ from: publicOrigin }), { ...production, ...config },
      () => assert.fail('Invalid production routing must not forward contact'));
    assert.equal(denied.status, 404);
  }
});

test('an unavailable or non-local checkout never reads ownership or contacts Medusa', async () => {
  let calls = 0;
  const neverSend = () => { calls += 1; return Response.json({ enabled: true }); };
  let tokenReads = 0;
  const readToken = async () => { tokenReads += 1; return token; };
  for (const [mode, url] of [[null, backend], [options.mode, 'http://backend.example.test'], [options.mode, 'http://localhost:9000@backend.example.test']]) {
    const disabled = await checkoutAvailability(mode, url, neverSend);
    assert.equal(disabled.status, 200);
    assert.deepEqual(await disabled.json(), { enabled: false });
    const start = await checkoutStart(post(), { ...options, mode, backend: url, readToken }, neverSend);
    assert.equal(start.status, 404);
    assert.equal(start.headers.get('set-cookie'), null);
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
      assert.deepEqual([...new Headers(init.headers)], []);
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

test('local diagnostics distinguish GET availability, a Medusa HTTP error and a transport error', async () => {
  const runtime = process.env.NODE_ENV;
  const originalLog = console.info;
  const calls = [];
  try {
    process.env.NODE_ENV = 'development';
    console.info = (...args) => calls.push(args);
    const available = await checkoutAvailability(options.mode, backend, () => Response.json({ enabled: true }));
    assert.deepEqual(await available.json(), { enabled: true });
    const upstreamError = await checkoutStart(post(), options, () => new Response(contact.email, { status: 503 }));
    assert.equal(upstreamError.status, 503);
    assert.deepEqual(Object.keys(await upstreamError.json()), ['message']);
    const networkError = await checkoutStart(post(), options, () => { throw new Error(contact.email); });
    assert.equal(networkError.status, 503);
    assert.deepEqual(Object.keys(await networkError.json()), ['message']);
    assert.deepEqual(calls, [
      ['[checkout:storefront]', { method: 'GET', stage: 'availability', status: 200, upstreamStatus: 200, enabled: true }],
      ['[checkout:storefront]', { method: 'POST', stage: 'medusa_http_error', status: 503, upstreamStatus: 503 }],
      ['[checkout:storefront]', { method: 'POST', stage: 'medusa_transport', status: 503 }],
    ]);
    process.env.NODE_ENV = 'production';
    await checkoutAvailability(null, backend, () => { throw new Error('no upstream request expected'); });
    assert.equal(calls.length, 3);
  } finally {
    console.info = originalLog;
    if (runtime === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = runtime;
  }
});

test('uses the normalized loopback origin for availability and checkout start', async () => {
  const loopback = 'http://LOCALHOST:9000';
  const calls = [];
  const send = (url, init) => {
    assert.equal(url, 'http://localhost:9000/checkout/start');
    calls.push(init.method);
    return Response.json(init.method === 'GET' ? { enabled: true } : hosted);
  };
  const availability = await checkoutAvailability(options.mode, loopback, send);
  const started = await checkoutStart(post(), { ...options, backend: loopback }, send);
  assert.deepEqual(await availability.json(), { enabled: true });
  assert.equal(started.status, 200);
  assert.deepEqual(await started.json(), hosted);
  assert.deepEqual(calls, ['GET', 'POST']);
});

test('POST rejects other origins and missing or malformed ownership', async () => {
  let calls = 0;
  const send = () => { calls += 1; return Response.json(hosted); };
  for (const [request, readToken, status] of [
    [post({ from: '' }), options.readToken, 403], [post({ from: `${origin}/` }), options.readToken, 403],
    [post({ from: 'https://other.example.test' }), options.readToken, 403],
    [post(), async () => undefined, 401], [post(), async () => 'invalid', 401],
  ]) {
    const result = await checkoutStart(request, { ...options, readToken }, send);
    assert.equal(result.status, status);
    assert.equal(result.headers.get('set-cookie'), null);
  }
  assert.equal(calls, 0);
});

test('POST rejects missing, extra, nested, malformed, non-JSON or oversized contact before transport', async () => {
  const withAddress = patch => ({ ...contact, address: { ...contact.address, ...patch } });
  const invalid = [
    null, [], {}, { email: contact.email }, { address: contact.address }, { ...contact, address: [] },
    ...['state', 'city'].map(key => withAddress({ [key]: undefined })),
    ...['cart_id', 'total', 'currency', 'client_credentials', 'payer'].map(key => ({ ...contact, [key]: 'browser' })),
    withAddress({ country_code: 'CO' }), withAddress({ street_name: { value: 'Calle 10' } }),
    withAddress({ street_number: 18 }), withAddress({ neighborhood: '   ' }), withAddress({ state: 'x'.repeat(300) }),
    withAddress({ city: 'Ciudad\nPrueba' }), withAddress({ complement: '\u2028Prueba' }),
    withAddress({ complement: null }), withAddress({ complement: '  ' }), withAddress({ complement: 'x'.repeat(121) }),
    ...['11111', '1111111', '111 111', 'ABCDEF'].map(zip_code => withAddress({ zip_code })),
    ...['buyer', 'buyer@example', 'buyer example@example.test', '.buyer@example.test', 'buyer@example.test\n', `${'a'.repeat(242)}@example.test`]
      .map(email => ({ ...contact, email })),
  ];
  let canceled = false;
  const oversizedStream = new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode(JSON.stringify(contact).padStart(5000))); },
    cancel() { canceled = true; },
  });
  const requests = [
    ...invalid.map(value => post({ body: JSON.stringify(value) })),
    ...[null, '', ' ', '{', JSON.stringify(contact).padStart(5000)].map(body => post({ body })),
    ...['', 'text/plain', 'application/x-www-form-urlencoded', 'application/jsonish'].map(media => post({ media })),
    post({ query: '?cart_id=browser' }), post({ headers: { 'content-length': '5000' } }), post({ body: oversizedStream }),
  ];
  let calls = 0;
  for (const request of requests) {
    const result = await checkoutStart(request, options, () => { calls += 1; return Response.json(hosted); });
    assert.equal(result.status, 400);
    assert.equal(result.headers.get('cache-control'), 'no-store');
    assert.equal(result.headers.get('set-cookie'), null);
    assert.deepEqual(await result.json(), { message: 'No pudimos iniciar el pago. Intenta de nuevo.' });
  }
  assert.equal(calls, 0);
  assert.equal(canceled, true);
});

test('POST forwards only the supplied locality when the extra address fields are omitted', async () => {
  const minimal = { email: contact.email, address: { state: contact.address.state, city: contact.address.city } };
  let calls = 0;
  const result = await checkoutStart(post({ body: JSON.stringify(minimal) }), options, (_url, init) => {
    calls += 1;
    assert.deepEqual(JSON.parse(init.body), minimal);
    return Response.json(hosted);
  });
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), hosted);
  assert.equal(calls, 1);
});

test('POST forwards canonical contact with only existing ownership and JSON headers, and projects the response', async () => {
  for (const complement of [undefined, ' Apto. 2 ']) {
    const body = JSON.stringify({ email: ` ${contact.email} `, address: { ...contact.address, city: ` ${contact.address.city} `, complement } });
    const request = post({ body, media: 'application/json; charset=utf-8' });
    request.headers.set('x-ferready-checkout-mode', 'test');
    const result = await checkoutStart(request, options, (url, init) => {
      assert.equal(url, `${backend}/checkout/start`);
      assert.equal(init.method, 'POST');
      assert.deepEqual([...new Headers(init.headers)], [['content-type', 'application/json'], ['x-selection-token', token]]);
      assert.equal(init.cache, 'no-store');
      assert.equal(init.redirect, 'error');
      assert.deepEqual(JSON.parse(init.body), { ...contact, address: { ...contact.address, ...(complement?.trim() ? { complement: complement.trim() } : {}) } });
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

test('client submits only valid contact, guards duplicate clicks, reports errors and retries to a validated URL', async () => {
  const active = { current: null };
  const states = [], destinations = [];
  let calls = 0, reply;
  const onState = state => states.push(state);
  const navigate = url => destinations.push(url);
  const send = (url, init) => {
    calls += 1;
    assert.equal(url, '/api/checkout/start');
    assert.equal(init.method, 'POST');
    assert.equal(init.mode, 'same-origin');
    assert.equal(init.credentials, 'same-origin');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.redirect, 'error');
    assert.deepEqual([...new Headers(init.headers)], [['content-type', 'application/json']]);
    assert.deepEqual(JSON.parse(init.body), contact);
    return new Promise(resolve => { reply = resolve; });
  };
  await submitCheckout(false, contact, active, onState, navigate, send);
  await submitCheckout(true, null, active, onState, navigate, send);
  await submitCheckout(true, { ...contact, total: 1 }, active, onState, navigate, send);
  assert.equal(calls, 0);
  assert.deepEqual(states, []);
  const first = submitCheckout(true, contact, active, onState, navigate, send);
  await submitCheckout(true, contact, active, onState, navigate, send);
  assert.equal(calls, 1);
  assert.deepEqual(states, ['pending']);
  reply(Response.json({ ...hosted, checkout_url: '//other.example.test' }));
  await first;
  assert.deepEqual(destinations, []);
  assert.deepEqual(states, ['pending', 'error']);
  const retry = submitCheckout(true, contact, active, onState, navigate, send);
  reply(Response.json(hosted));
  await retry;
  assert.equal(calls, 2);
  assert.deepEqual(destinations, [hosted.checkout_url]);
});

test('client does not navigate to local preview URLs or accept legacy response modes', async () => {
  for (const payload of [...legacyPayloads, ...localPreviewPaths.map(checkout_url => ({ ...hosted, checkout_url }))]) {
    const active = { current: null };
    const states = [], destinations = [];
    await submitCheckout(true, contact, active, state => states.push(state), url => destinations.push(url),
      () => Response.json(payload));
    assert.deepEqual(destinations, [], JSON.stringify(payload));
    assert.deepEqual(states, ['pending', 'error']);
    assert.equal(active.current, null);
  }
});
