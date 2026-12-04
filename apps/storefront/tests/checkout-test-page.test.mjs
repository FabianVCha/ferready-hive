import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { transpileModule, ModuleKind, JsxEmit } from 'typescript';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';

// Exercise the actual server component with only the Next interrupt and client boundary mocked.
test('server page defaults to 404 and exposes only the noindex sandbox boundary when explicitly enabled', async () => {
  const source = await readFile(new URL('../app/checkout-test/page.tsx', import.meta.url), 'utf8');
  const nextStub = 'data:text/javascript,' + encodeURIComponent("export function notFound() { throw new Error('NEXT_HTTP_ERROR_FALLBACK;404'); }");
  const viewStub = 'data:text/javascript,' + encodeURIComponent('export function CheckoutTestView() { return null; }');
  const transformed = transpileModule(source.replace("'next/navigation'", JSON.stringify(nextStub)).replace("'../../components/checkout-test/view'", JSON.stringify(viewStub)), { compilerOptions: { module: ModuleKind.ESNext, jsx: JsxEmit.ReactJSX } }).outputText.replace('"react/jsx-runtime"', JSON.stringify(import.meta.resolve('react/jsx-runtime')));
  const page = await import('data:text/javascript,' + encodeURIComponent(transformed));
  const previous = process.env.CHECKOUT_TEST_ENABLED;
  try {
    for (const value of [undefined, '0', 'true', ' 1']) {
      value === undefined ? delete process.env.CHECKOUT_TEST_ENABLED : process.env.CHECKOUT_TEST_ENABLED = value;
      assert.throws(() => page.default(), /NEXT_HTTP_ERROR_FALLBACK;404/);
    }
    process.env.CHECKOUT_TEST_ENABLED = '1';
    assert.equal(page.default().type.name, 'CheckoutTestView');
    assert.deepEqual(page.metadata.robots, { index: false, follow: false });
    assert.equal(page.metadata.referrer, 'no-referrer');
    assert.equal(page.dynamic, 'force-dynamic');
  } finally { previous === undefined ? delete process.env.CHECKOUT_TEST_ENABLED : process.env.CHECKOUT_TEST_ENABLED = previous; }
});
async function loadView() {
  let source = await readFile(new URL('../components/checkout-test/view.tsx', import.meta.url), 'utf8');
  source = source.replace("'../../lib/checkout-test/client'", JSON.stringify(new URL('../lib/checkout-test/client.ts', import.meta.url).href));
  source = source.replace("import styles from '../../app/checkout-test/checkout-test.module.css';", 'const styles = {};');
  const transformed = transpileModule(source, { compilerOptions: { module: ModuleKind.ESNext, jsx: JsxEmit.ReactJSX } }).outputText.replaceAll('"react/jsx-runtime"', JSON.stringify(import.meta.resolve('react/jsx-runtime'))).replaceAll("'react'", JSON.stringify(import.meta.resolve('react')));
  return import('data:text/javascript,' + encodeURIComponent(transformed));
}
test('initial client HTML is Spanish, explicitly sandbox-only and contains no card entry or provider configuration', async () => {
  const { CheckoutTestView } = await loadView();
  const html = renderToStaticMarkup(createElement(CheckoutTestView));
  assert.match(html, /Checkout de prueba/);
  assert.match(html, /No es una compra de producción/);
  assert.match(html, /No ingrese datos de tarjetas/);
  assert.match(html, /Preparando el entorno de prueba/);
  assert.doesNotMatch(html, /<input|access_token|CHECKOUT_TEST_BACKEND_URL|Idempotency-Key|<script/);
});
test('receipt rendering requires paid plus completed order, escapes backend text and labels printing non-fiscal', async () => {
  const { CheckoutTestReceipt } = await loadView();
  for (const state of [null, { status: 'pending', receipt: null }, { status: 'paid', receipt: null }, { status: 'failed', receipt: { order_id: 'order_1' } }]) {
    assert.equal(renderToStaticMarkup(createElement(CheckoutTestReceipt, { state })), '');
  }
  const state = { status: 'paid', receipt: { order_id: 'order_1', reference: '<script>alert(1)</script>' } };
  const html = renderToStaticMarkup(createElement(CheckoutTestReceipt, { state }));
  assert.match(html, /Pedido completado: order_1/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /no es una factura ni un documento fiscal/);
  assert.match(html, /Imprimir comprobante de prueba/);
  assert.doesNotMatch(html, /<script|href=/);
});

// Deterministic hook/transport seam; this is not browser or layout evidence.
async function mountCheckout(search, recovered = null) {
  const data = value => 'data:text/javascript,' + encodeURIComponent(value);
  const hooksURL = data(`
    const cells=[]; let cursor=0; let mounted=false; export const effects=[];
    export function begin(){cursor=0;}
    export function useState(initial){const i=cursor++; if(!(i in cells))cells[i]=initial; return [cells[i],v=>{cells[i]=typeof v==='function'?v(cells[i]):v;}];}
    export function useRef(initial){const i=cursor++; return cells[i]??(cells[i]={current:initial});}
    export function useEffect(fn){if(!mounted){effects.push(fn);mounted=true;}}
    // ${JSON.stringify(search)} ${JSON.stringify(recovered)}
  `);
  const transportURL = data(`
    export {formatCOP,recoverCheckoutId,selectCatalogSku,catalogQuantityLimit} from ${JSON.stringify(new URL('../lib/checkout-test/client.ts', import.meta.url).href)};
    export const calls=[];
    export const catalog={environment:'test',currency_code:'cop',items:[
      {sku:'checkout-test-a',title:'A',unit_amount:500000,available_quantity:3,initial_stock:10},
      {sku:'checkout-test-b',title:'B',unit_amount:500000,available_quantity:15,initial_stock:10},
      {sku:'checkout-test-empty',title:'Agotado',unit_amount:500000,available_quantity:0,initial_stock:10}
    ],delivery_options:[{id:'shipping',label:'Envío TEST',amount:500000}]};
    export function createCheckoutClient(){return {
      async catalog(){calls.push('catalog');return catalog;},
      async poll(id,signal,next){calls.push(id);next({status:'failed',summary:null,receipt:null});},
      async start(){calls.push('start');throw Error('unexpected automatic payment');}
    };}
    // ${JSON.stringify(search)} ${JSON.stringify(recovered)}
  `);
  let source = await readFile(new URL('../components/checkout-test/view.tsx', import.meta.url), 'utf8');
  source = source.replaceAll("'react'", JSON.stringify(hooksURL)).replace("'../../lib/checkout-test/client'", JSON.stringify(transportURL)).replace("import styles from '../../app/checkout-test/checkout-test.module.css';", 'const styles={};');
  const transformed = transpileModule(source, { compilerOptions: { module: ModuleKind.ESNext, jsx: JsxEmit.ReactJSX } }).outputText.replaceAll('"react/jsx-runtime"', JSON.stringify(import.meta.resolve('react/jsx-runtime')));
  const hooks = await import(hooksURL), transport = await import(transportURL), view = await import(data(transformed));
  const saved = new Map(recovered ? [['checkout-test-id', recovered]] : []);
  const history = [];
  globalThis.window = { location: { search }, sessionStorage: { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value), removeItem: key => saved.delete(key) }, history: { replaceState: (...args) => history.push(args[2]) } };
  const render = () => { hooks.begin(); return view.CheckoutTestView(); };
  render(); hooks.effects[0]();
  // Drain the catalog/status promise chain without real clocks or network.
  for (let i = 0; i < 10; i++) await Promise.resolve();
  return { render, transport, history, saved };
}
function elements(tree, predicate) {
  if (!tree || typeof tree !== 'object') return [];
  if (Array.isArray(tree)) return tree.flatMap(node => elements(node, predicate));
  return [...(predicate(tree) ? [tree] : []), ...elements(tree.props?.children, predicate)];
}
test('rendered checkout honors server hint without submitting and exposes stock caps and sold-out controls', async () => {
  const previous = globalThis.window;
  try {
    const mounted = await mountCheckout('?sku=checkout-test-b&unit_amount=1');
    let tree = mounted.render();
    const control = name => elements(tree, node => node.props?.name === name)[0];
    assert.equal(control('sku').props.value, 'checkout-test-b');
    assert.equal(control('quantity').props.max, 10);
    assert.match(renderToStaticMarkup(tree), /Disponibilidad actual según el servidor: 15/);
    assert.match(renderToStaticMarkup(tree), /5[.\s]000/);
    assert.deepEqual(mounted.transport.calls, ['catalog']);
    assert.deepEqual(mounted.history, ['/checkout-test']);
    assert.equal(mounted.saved.size, 0);
    control('sku').props.onChange({ target: { value: 'checkout-test-a' } }); tree = mounted.render();
    assert.equal(control('quantity').props.max, 3);
    control('quantity').props.onChange({ target: { value: '4' } }); tree = mounted.render();
    assert.equal(elements(tree, node => node.props?.type === 'submit')[0].props.disabled, true);
    await elements(tree, node => node.type === 'form')[0].props.onSubmit({ preventDefault() {} });
    assert.deepEqual(mounted.transport.calls, ['catalog']);
    control('sku').props.onChange({ target: { value: 'checkout-test-empty' } }); tree = mounted.render();
    assert.equal(control('quantity').props.disabled, true);
    assert.equal(elements(tree, node => node.props?.type === 'submit')[0].props.disabled, true);
    assert.match(renderToStaticMarkup(tree), /Disponibilidad actual según el servidor: 0/);
    assert.match(renderToStaticMarkup(tree), /Sin existencias de prueba/);
  } finally { previous === undefined ? delete globalThis.window : globalThis.window = previous; }
});
test('invalid SKU hint is ignored and stored checkout recovery never loads or selects a hinted product', async () => {
  const previous = globalThis.window;
  try {
    const invalid = await mountCheckout('?sku=not-in-server-catalog');
    assert.equal(elements(invalid.render(), node => node.props?.name === 'sku')[0].props.value, 'checkout-test-a');
    assert.deepEqual(invalid.transport.calls, ['catalog']);
    const recovered = await mountCheckout('?sku=checkout-test-b', 'ct_recovered');
    assert.deepEqual(recovered.transport.calls, ['ct_recovered']);
    assert.deepEqual(recovered.history, ['/checkout-test?checkout_id=ct_recovered']);
    assert.equal(elements(recovered.render(), node => node.type === 'form').length, 0);
    assert.equal(recovered.saved.get('checkout-test-id'), 'ct_recovered');
  } finally { previous === undefined ? delete globalThis.window : globalThis.window = previous; }
});
