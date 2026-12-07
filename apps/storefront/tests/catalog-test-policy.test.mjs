import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { transpileModule, ModuleKind, JsxEmit } from 'typescript';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';

const source = JSON.parse(await readFile(new URL('../../../data/project/first15-truper.json', import.meta.url)));
const url = code => 'data:text/javascript,' + encodeURIComponent(code);
async function loadStorefront(informational, file = 'storefront', visualProducts = []) {
  let code = await readFile(new URL(`../components/ferready/${file}.tsx`, import.meta.url), 'utf8');
  const stubs = {
    'next/link': `import React from ${JSON.stringify(import.meta.resolve('react'))}; export default function Link({children,...props}) { return React.createElement('a',props,children); }`,
    'next/navigation': 'export const useRouter=()=>({}); export const useSearchParams=()=>new URLSearchParams();',
    '@/lib/prototype.mjs': 'export const searchProducts=()=>[]; export const cartTotal=(cart,products)=>cart.reduce((sum,item)=>sum+(products.find(p=>p.slug===item.slug)?.price??0)*item.quantity,0);',
    './catalog': `export const products=${JSON.stringify(visualProducts)}, categories=[]; export const money=n=>new Intl.NumberFormat('es-CO',{style:'currency',currency:'COP',maximumFractionDigits:0}).format(n);`,
    './shell': `export const Icon=()=>null; export const useCart=()=>({cart:${JSON.stringify(visualProducts.map(p => ({ slug: p.slug, quantity: 1 })))},ready:true,add(){},setQuantity(){},eligibleSlugs:[]});`,
    './product-journey': 'export const ProductJourney=({children})=>children;',
    './product-explorer': 'export const ProductExplorer=()=>null; export const ProductSpotlight=()=>null;',
    './safe-image': 'export const SafeImage=()=>null;',
    './selection-motion': `import React from ${JSON.stringify(import.meta.resolve('react'))}; export const AddButton=({children,...props})=>React.createElement('button',props,children);`,
    './catalog-context': `export const useVisualCatalog=()=>({informational:${informational},products:${JSON.stringify(visualProducts)},categories:[]});`,
    './selection-cart': 'export const PendingPriceAdd=()=>null;',
    './route-motion': 'export const useCatalogRouteReady=()=>true;',
    './guest-checkout': 'export const GuestCheckout=()=>null;',
    './quantity-input': 'export const QuantityInput=()=>null;',
    './thermal-receipt': 'export const ThermalReceipt=()=>null;',
    './pilot-purchase': 'export const PilotPurchase=()=>null;',
    './commerce-views': 'export const formatCOP=()=>""; export const merchandiseIssues={};',
    '@/lib/cart-quote': 'export const cartMatchesQuoteSnapshot=()=>false;',
  };
  if (file !== 'storefront') {
    const storefront = await loadStorefront(informational);
    stubs['./storefront'] = `export {TestCheckoutDetails} from ${JSON.stringify(storefront.moduleURL)};`;
    stubs['./product-figure'] = 'export const ProductFigure=()=>null;';
    stubs['@/data/ferready-hero'] = 'export const heroConfig={title:"Ferready",products:[],background:"white"};';
    for (const css of ['project-home', 'product-explorer', 'thermal-receipt']) code = code.replace(`import "./${css}.css";`, '');
  }
  for (const [path, stub] of Object.entries(stubs)) code = code.replaceAll(JSON.stringify(path), JSON.stringify(url(stub)));
  const compiled = transpileModule(code, { compilerOptions: { module: ModuleKind.ESNext, jsx: JsxEmit.ReactJSX } }).outputText.replaceAll('"react/jsx-runtime"', JSON.stringify(import.meta.resolve('react/jsx-runtime'))).replaceAll('"react"', JSON.stringify(import.meta.resolve('react')));
  const moduleURL = url(compiled);
  return { ...await import(moduleURL), moduleURL };
}
const product = { slug: 'tool', name: 'Herramienta', brand: 'Truper', category: 'Herramientas', categorySlug: 'tools', specs: {}, price: 5000, testCheckout: { sku: 'checkout-test-103740', initialStock: 10, enabled: true } };

test('thermal cart summary separates confirmed merchandise from drafts and omits unverified amounts', async () => {
  const compile = code => url(transpileModule(code, {
    compilerOptions: { module: ModuleKind.ESNext, jsx: JsxEmit.ReactJSX },
  }).outputText.replaceAll('"react/jsx-runtime"', JSON.stringify(import.meta.resolve('react/jsx-runtime'))));
  const commerceViews = compile(await readFile(new URL('../components/ferready/commerce-views.tsx', import.meta.url), 'utf8'));
  const receipt = await readFile(new URL('../components/ferready/thermal-receipt.tsx', import.meta.url), 'utf8');
  const { ThermalReceipt } = await import(compile(receipt
    .replace('"@/lib/guest-checkout"', JSON.stringify(url('export const receiptDeliveryFields=()=>[];')))
    .replace('"./catalog"', JSON.stringify(url('export const money=()=>"";')))
    .replace('"@/data/storefront.mjs"', JSON.stringify(url('export const storefront={brandName:"Ferready"};')))
    .replace('"./commerce-views"', JSON.stringify(commerceViews))));
  const draft = { slug: 'draft', name: 'Taladro pendiente', quantity: 1 };
  const render = commercial => renderToStaticMarkup(createElement(ThermalReceipt, { mode: 'cart', items: [draft], commercial }));
  const priced = render({
    quote: { status: 'quoted', itemsAmountMinor: 54000000, items: [
      { slug: 'approved', quantity: 2, unitAmountMinor: 27000000, lineAmountMinor: 54000000, taxInclusive: false },
    ] },
    productNames: new Map([['approved', 'Código 104412']]),
  });
  assert.match(priced, /Productos con precio confirmado[\s\S]*Código 104412[\s\S]*2 × COP\s270\.000[\s\S]*Subtotal de productos<\/dt><dd>COP\s540\.000/);
  assert.match(priced, /Pendientes de cotización[\s\S]*Taladro pendiente[\s\S]*1 unidad[\s\S]*Precio por confirmar/);
  assert.match(priced, /Documento no fiscal[\s\S]*No es factura ni comprobante de pago\. No genera pedidos ni reserva existencias/);
  assert.doesNotMatch(priced, />Total|<dt>Envío|<dt>Impuestos/);
  for (const unverified of [false, true]) {
    const html = render({ quote: null, unverified });
    assert.match(html, unverified ? /Precio y disponibilidad sin verificar/ : /Sin productos con precio confirmado/);
    assert.match(html, /Taladro pendiente/);
    assert.doesNotMatch(html, /COP|Subtotal de productos|Código 104412/);
  }
  const original = renderToStaticMarkup(createElement(ThermalReceipt, { mode: 'selection', items: [draft] }));
  assert.match(original, /Resumen de selección[\s\S]*Precios por definir[\s\S]*<dt>Total<\/dt><dd>Por definir/);
});
test('policy overlays exactly fourteen active references without altering raw or historical catalog', async () => {
  const { checkoutTestProducts } = await import('../data/checkout-test-policy.mjs');
  assert.equal(checkoutTestProducts.length, 14);
  assert.deepEqual(checkoutTestProducts.map(p => p.reference), source.products.map(p => p.reference));
  for (const p of checkoutTestProducts) {
    assert.equal(p.unitPriceCOP, 5000); assert.equal(p.initialStock, 10);
    assert.equal(p.sku, `checkout-test-${p.reference}`);
  }
  assert.ok(source.products.every(p => p.price_cop === null && !('stock' in p)));
  const historical = JSON.parse(await readFile(new URL('../../../data/approved/catalog.json', import.meta.url)));
  assert.equal(historical.products.length, 45);
  assert.ok(historical.products.every(p => (p.price_cop ?? null) === null && !('stock' in p)));
});
test('cards and detail render TEST numeric price and initial, never live, stock with explicit gated purchase', async () => {
  const views = await loadStorefront(true);
  for (const component of [views.ProductCard, views.ProductView]) {
    const html = renderToStaticMarkup(createElement(component, { product }));
    assert.match(html, /5[.\s]000/); assert.match(html, /TEST/);
    assert.match(html, /Existencias iniciales de prueba: 10/);
    assert.match(html, /no indica disponibilidad actual/);
    assert.match(html, /href="\/checkout-test\?sku=checkout-test-103740"/);
    assert.doesNotMatch(html, /Precio por confirmar|Precio y disponibilidad por confirmar|Comprar ahora|Disponible en esta demostración/);
    const disabled = renderToStaticMarkup(createElement(component, { product: { ...product, testCheckout: { ...product.testCheckout, enabled: false } } }));
    assert.match(disabled, /Configuración del checkout de prueba pendiente/);
    assert.doesNotMatch(disabled, /href="\/checkout-test/);
  }
});
test('legacy numeric demo card and informational quote product retain previous behavior', async () => {
  const demo = await loadStorefront(false);
  const legacy = { ...product, testCheckout: undefined, price: 20000 };
  const html = renderToStaticMarkup(createElement(demo.ProductCard, { product: legacy }));
  assert.match(html, /20[.\s]000/); assert.match(html, /Añadir Herramienta al carrito/); assert.doesNotMatch(html, /TEST|checkout-test/);
  const quote = await loadStorefront(true);
  assert.match(renderToStaticMarkup(createElement(quote.ProductCard, { product: { ...legacy, price: null } })), /Precio y disponibilidad por confirmar/);
});
test('both existing hero surfaces render test price and clearly initial stock without demo buying', async () => {
  for (const [file, name] of [['product-hero', 'ProductHero'], ['project-home', 'ProjectHome']]) {
    const views = await loadStorefront(true, file, [{ ...product, reference: '104412' }]);
    const html = renderToStaticMarkup(createElement(views[name]));
    assert.match(html, /5[.\s]000/); assert.match(html, /TEST/);
    assert.match(html, /Existencias iniciales de prueba: 10/);
    assert.match(html, /no indica disponibilidad actual/);
    assert.match(html, /href="\/checkout-test\?sku=checkout-test-103740"/);
    assert.doesNotMatch(html, /Agregar al carrito|Precio y disponibilidad por confirmar/);
  }
});
test('approved visual projection keeps informational mode and gates all fourteen server-derived SKUs', async () => {
  let code = await readFile(new URL('../lib/approved-catalog.ts', import.meta.url), 'utf8');
  const discovery = transpileModule(await readFile(new URL('../data/first15-discovery.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ModuleKind.ESNext } }).outputText;
  code = code.replace('"@hive-web/catalog-schema"', JSON.stringify(new URL('../../../packages/catalog-schema/src/index.js', import.meta.url).href))
    .replace('"../../../data/project/first15-truper.json"', JSON.stringify(url(`export default ${JSON.stringify(source)};`)))
    .replace('"@/data/project-config.mjs"', JSON.stringify(url('export const projectConfig={catalogSource:"approved"};')))
    .replace('"@/data/first15-discovery"', JSON.stringify(url(discovery)))
    .replace('"./commerce-pilot"', JSON.stringify(new URL('../lib/commerce-pilot.ts', import.meta.url).href))
    .replace('"@/data/checkout-test-policy.mjs"', JSON.stringify(new URL('../data/checkout-test-policy.mjs', import.meta.url).href));
  const previous = process.env.CHECKOUT_TEST_ENABLED;
  const previousPilot = process.env.FERREADY_COMMERCE_PILOT_SLUG;
  try {
    delete process.env.FERREADY_COMMERCE_PILOT_SLUG;
    for (const flag of ['0', '1', 'true']) {
      process.env.CHECKOUT_TEST_ENABLED = flag;
      const compiled = transpileModule(code + `\n// ${flag}`, { compilerOptions: { module: ModuleKind.ESNext } }).outputText;
      const { approvedVisualCatalog, approvedCatalog } = await import(url(compiled));
      assert.equal(approvedVisualCatalog.informational, true);
      assert.equal(approvedVisualCatalog.products.length, 14);
      assert.ok(approvedCatalog.products.every(p => p.price_cop === null));
      for (const p of approvedVisualCatalog.products) {
        assert.equal(p.price, 5000);
        assert.deepEqual(p.testCheckout, { sku: `checkout-test-${p.reference}`, initialStock: 10, enabled: flag === '1' });
      }
      assert.match(approvedVisualCatalog.pending[0].note, /No disponible para compra/);
    }
    process.env.CHECKOUT_TEST_ENABLED = '1';
    process.env.FERREADY_COMMERCE_PILOT_SLUG = '104412-a12-rot-1';
    const compiled = transpileModule(code + '\n// commercial cart', { compilerOptions: { module: ModuleKind.ESNext } }).outputText;
    const { approvedVisualCatalog } = await import(url(compiled));
    assert.ok(approvedVisualCatalog.products.every(p => p.price === null && p.testCheckout === undefined));
  } finally {
    previous === undefined ? delete process.env.CHECKOUT_TEST_ENABLED : process.env.CHECKOUT_TEST_ENABLED = previous;
    previousPilot === undefined ? delete process.env.FERREADY_COMMERCE_PILOT_SLUG : process.env.FERREADY_COMMERCE_PILOT_SLUG = previousPilot;
  }
});

test('all fourteen selection rows label TEST prices and initial stock without turning selection into checkout', async () => {
  const selected = source.products.map(p => ({ ...product, slug: p.handle, name: p.title, reference: p.reference, testCheckout: { sku: `checkout-test-${p.reference}`, initialStock: 10, enabled: true } }));
  const { CartView } = await loadStorefront(true, 'purchase', selected);
  const html = renderToStaticMarkup(createElement(CartView, { selection: true }));
  assert.equal((html.match(/5[.\s]000 COP · TEST por unidad/g) ?? []).length, 14);
  assert.equal((html.match(/Existencias iniciales de prueba: 10/g) ?? []).length, 14);
  assert.equal((html.match(/no indica disponibilidad actual/g) ?? []).length, 14);
  assert.match(html, /No es un pedido ni una reserva; no se realizará ningún cobro/);
  assert.match(html, /La compra TEST es independiente de esta selección/);
  assert.doesNotMatch(html, /href="\/checkout|Continuar con la compra|Carrito guardado\. Precio y disponibilidad por confirmar/);
  for (const p of selected) assert.ok(html.includes(p.reference));
});

test('TEST-aware care copy replaces contradictory no-online-purchase claim only for test products', async () => {
  const { ProductExplorer } = await loadStorefront(true, 'product-explorer');
  for (const p of source.products) {
    const html = renderToStaticMarkup(createElement(ProductExplorer, { product: { ...product, reference: p.reference }, active: 'care', onChange() {} }));
    assert.match(html, /Precio TEST/);
    assert.match(html, /disponibilidad actual.*servidor/);
    assert.doesNotMatch(html, /Este catálogo no habilita compras en línea/);
  }
  const legacy = renderToStaticMarkup(createElement(ProductExplorer, { product: { ...product, testCheckout: undefined }, active: 'care', onChange() {} }));
  assert.match(legacy, /Este catálogo no habilita compras en línea/);
});

test('legacy demo cart and quote-only selection preserve their prior purchase boundaries', async () => {
  const legacy = { ...product, price: 20000, testCheckout: undefined };
  const demo = await loadStorefront(false, 'purchase', [legacy]);
  const demoHTML = renderToStaticMarkup(createElement(demo.CartView));
  assert.match(demoHTML, /20[.\s]000 por unidad/);
  assert.match(demoHTML, /href="\/checkout"/);
  assert.match(demoHTML, /Compra simulada\. No se realizará ningún cobro/);
  assert.doesNotMatch(demoHTML, /TEST|Existencias iniciales/);
  const quote = await loadStorefront(true, 'purchase', [{ ...legacy, price: null }]);
  const quoteHTML = renderToStaticMarkup(createElement(quote.CartView, { selection: true }));
  assert.match(quoteHTML, /Precio por confirmar/);
  assert.match(quoteHTML, /Carrito guardado\. Precio y disponibilidad por confirmar/);
  assert.match(quoteHTML, /No es un pedido ni una reserva/);
  assert.doesNotMatch(quoteHTML, /href="\/checkout|TEST|Existencias iniciales/);
});
