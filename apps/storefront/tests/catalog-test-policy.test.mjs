import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { transpileModule, ModuleKind, JsxEmit } from 'typescript';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';

const source = JSON.parse(await readFile(new URL('../../../data/project/first15-truper.json', import.meta.url)));
const url = code => 'data:text/javascript,' + encodeURIComponent(code);
async function loadStorefront(file, { informational = true, visualProducts = [], commerce = null } = {}) {
  let code = await readFile(new URL(`../components/ferready/${file}.tsx`, import.meta.url), 'utf8');
  const stubs = {
    'next/link': `import React from ${JSON.stringify(import.meta.resolve('react'))}; export default function Link({children,...props}) { return React.createElement('a',props,children); }`,
    'next/navigation': 'export const useRouter=()=>({}); export const useSearchParams=()=>new URLSearchParams();',
    '@/lib/prototype.mjs': 'export const searchProducts=()=>[]; export const cartTotal=(cart,products)=>cart.reduce((sum,item)=>sum+(products.find(p=>p.slug===item.slug)?.price??0)*item.quantity,0);',
    './catalog': `export const products=${JSON.stringify(visualProducts)}, categories=[]; export const money=n=>new Intl.NumberFormat('es-CO',{style:'currency',currency:'COP',maximumFractionDigits:0}).format(n);`,
    './shell': `export const Icon=()=>null; export const useCart=()=>({cart:${JSON.stringify(visualProducts.map(p => ({ slug: p.slug, quantity: 1 })))},commerce:${JSON.stringify(commerce)},ready:true,busy:false,error:'',add(){},retry(){},setQuantity(){},eligibleSlugs:${JSON.stringify(visualProducts.map(p => p.slug))}});`,
    './product-journey': 'export const ProductJourney=({children})=>children;',
    './product-explorer': 'export const ProductExplorer=()=>null; export const ProductSpotlight=()=>null;',
    './safe-image': 'export const SafeImage=()=>null;',
    './selection-motion': `import React from ${JSON.stringify(import.meta.resolve('react'))}; export const AddButton=({children,...props})=>React.createElement('button',props,children);`,
    './catalog-context': `export const useVisualCatalog=()=>({informational:${informational},commerce:${Boolean(commerce)},products:${JSON.stringify(visualProducts)},categories:[]});`,
    './selection-cart': 'export const PendingPriceAdd=()=>"Saved selection action";',
    './route-motion': 'export const useCatalogRouteReady=()=>true;',
    './guest-checkout': 'export const GuestCheckout=()=>null;',
    './checkout-contact-form': 'export const CheckoutContactForm=()=>"Checkout contact form";',
    './quantity-input': 'export const QuantityInput=()=>null;',
    './thermal-receipt': 'export const ThermalReceipt=()=>null;',
    './pilot-purchase': 'export const PilotPurchase=({initialQuantity})=>`Pilot quote for ${initialQuantity}`;',
    './commerce-views': 'export const formatCOP=()=>""; export const merchandiseIssues={};',
    '@/lib/cart-quote': new URL('../lib/cart-quote.ts', import.meta.url).href,
    '@/lib/checkout-start': new URL('../lib/checkout-start.ts', import.meta.url).href,
  };
  code = code.replace('import "./thermal-receipt.css";', '');
  for (const [path, stub] of Object.entries(stubs)) code = code.replaceAll(JSON.stringify(path), JSON.stringify(stub.startsWith('file:') ? stub : url(stub)));
  const compiled = transpileModule(code, { compilerOptions: { module: ModuleKind.ESNext, jsx: JsxEmit.ReactJSX } }).outputText.replaceAll('"react/jsx-runtime"', JSON.stringify(import.meta.resolve('react/jsx-runtime'))).replaceAll('"react"', JSON.stringify(import.meta.resolve('react')));
  return import(url(compiled));
}
const product = { slug: 'tool', name: 'Herramienta', brand: 'Truper', category: 'Herramientas', categorySlug: 'tools', specs: {}, price: null };
const localCommerce = {
  mode: 'commerce', prices: { tool: 10000 },
  items: [{ slug: 'tool', quantity: 1, unit_price: 10000, total: 10000 }],
  totals: { currency_code: 'cop', subtotal: 10000, tax_total: 0, shipping_total: 0, total: 10000 },
};
const noLegacyTestCheckout = /\/checkout-test|Precio TEST|Existencias iniciales de prueba/;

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
test('the active and historical catalogs contain no invented prices or stock', async () => {
  assert.equal(source.products.length, 14);
  assert.ok(source.products.every(p => p.price_cop === null && !('stock' in p)));
  const historical = JSON.parse(await readFile(new URL('../../../data/approved/catalog.json', import.meta.url)));
  assert.equal(historical.products.length, 45);
  assert.ok(historical.products.every(p => (p.price_cop ?? null) === null && !('stock' in p)));
});
test('approved cards and details remain informational without verified pricing', async () => {
  const views = await loadStorefront('storefront');
  for (const component of [views.ProductCard, views.ProductView]) {
    const html = renderToStaticMarkup(createElement(component, { product }));
    assert.match(html, /Precio y disponibilidad por confirmar/);
    assert.doesNotMatch(html, noLegacyTestCheckout);
    assert.doesNotMatch(html, /Comprar ahora|Disponible en esta demostración/);
  }
});
test('the local Medusa overlay and the pilot product use separate pricing surfaces', async () => {
  const priced = { ...product, price: 10000 };
  const { ProductCard, ProductView } = await loadStorefront('storefront', { visualProducts: [priced], commerce: localCommerce });
  const card = renderToStaticMarkup(createElement(ProductCard, { product: priced }));
  assert.match(card, /10[.\s]000/);
  const local = renderToStaticMarkup(createElement(ProductView, { product }));
  assert.match(local, /10[.\s]000[\s\S]*Precio de Medusa en COP/);
  assert.match(local, /Saved selection action/);
  const pilot = renderToStaticMarkup(createElement(ProductView, { product, pilot: { quantity: 2, reconfirm: false } }));
  assert.match(pilot, /Pilot quote for 2/);
  assert.doesNotMatch(pilot, /10[.\s]000|Precio de Medusa en COP|Saved selection action|href="\/checkout/);
  for (const html of [card, local, pilot]) assert.doesNotMatch(html, noLegacyTestCheckout);
});
test('the approved projection stays informational even with the retired checkout flag set', async () => {
  let code = await readFile(new URL('../lib/approved-catalog.ts', import.meta.url), 'utf8');
  const discovery = transpileModule(await readFile(new URL('../data/first15-discovery.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ModuleKind.ESNext } }).outputText;
  code = code.replace('"@hive-web/catalog-schema"', JSON.stringify(new URL('../../../packages/catalog-schema/src/index.js', import.meta.url).href))
    .replace('"../../../data/project/first15-truper.json"', JSON.stringify(url(`export default ${JSON.stringify(source)};`)))
    .replace('"@/data/project-config.mjs"', JSON.stringify(url('export const projectConfig={catalogSource:"approved"};')))
    .replace('"@/data/first15-discovery"', JSON.stringify(url(discovery)));
  const previous = process.env.CHECKOUT_TEST_ENABLED;
  const previousPilot = process.env.FERREADY_COMMERCE_PILOT_SLUG;
  try {
    process.env.CHECKOUT_TEST_ENABLED = '1';
    for (const pilotSlug of ['', '104412-a12-rot-1']) {
      process.env.FERREADY_COMMERCE_PILOT_SLUG = pilotSlug;
      const compiled = transpileModule(code + `\n// ${pilotSlug}`, { compilerOptions: { module: ModuleKind.ESNext } }).outputText;
      const { approvedVisualCatalog, approvedCatalog } = await import(url(compiled));
      assert.equal(approvedVisualCatalog.informational, true);
      assert.deepEqual(approvedVisualCatalog.products.map(p => p.reference), source.products.map(p => p.reference));
      assert.ok(approvedCatalog.products.every(p => p.price_cop === null));
      for (const p of approvedVisualCatalog.products) {
        assert.equal(p.price, null);
        assert.ok(!('testCheckout' in p));
      }
      assert.match(approvedVisualCatalog.pending[0].note, /No disponible para compra/);
    }
  } finally {
    previous === undefined ? delete process.env.CHECKOUT_TEST_ENABLED : process.env.CHECKOUT_TEST_ENABLED = previous;
    previousPilot === undefined ? delete process.env.FERREADY_COMMERCE_PILOT_SLUG : process.env.FERREADY_COMMERCE_PILOT_SLUG = previousPilot;
  }
});

test('unpriced saved selections stay editable and cannot start checkout', async () => {
  const selected = source.products.map(p => ({ ...product, slug: p.handle, name: p.title, reference: p.reference }));
  const { CartView } = await loadStorefront('purchase', { visualProducts: selected });
  const html = renderToStaticMarkup(createElement(CartView, { selection: true }));
  assert.equal((html.match(/Precio por confirmar/g) ?? []).length, 14);
  assert.match(html, /No es un pedido ni una reserva; no se realizará ningún cobro/);
  assert.match(html, /Carrito guardado\. Precio y disponibilidad por confirmar/);
  assert.match(html, /<button[^>]*disabled=""[^>]*>Compra aún no disponible/);
  assert.doesNotMatch(html, /href="\/checkout|Continuar con la compra/);
  assert.doesNotMatch(html, noLegacyTestCheckout);
  for (const p of selected) assert.ok(html.includes(p.reference));
});

test('native local totals and the gated payment control never appear in commercial carts', async () => {
  const { CartView } = await loadStorefront('purchase', { visualProducts: [{ ...product, price: 10000 }], commerce: localCommerce });
  const render = props => renderToStaticMarkup(createElement(CartView, { selection: true, ...props }));
  const local = render({});
  assert.match(local, /10[.\s]000 por unidad/);
  assert.match(local, /Total de productos/);
  assert.match(local, /<button[^>]*disabled=""[^>]*>Ir a pagar/);
  assert.match(local, /La pasarela de pago aún no está conectada/);
  const quote = render({ commercialQuoteEnabled: true });
  assert.match(quote, /Precio por confirmar[\s\S]*Subtotal de productos[\s\S]*Consultando precios y disponibilidad/);
  const pilot = render({ commercialOverview: 'Confirmed product section', commercialReceipt: { quote: null } });
  assert.match(pilot, /No se aceptan pagos[\s\S]*Confirmed product section[\s\S]*Pendientes de cotización[\s\S]*Precio por confirmar/);
  assert.match(pilot, /aria-label="Resumen del carrito"/);
  for (const html of [pilot, quote]) {
    assert.doesNotMatch(html, /10[.\s]000|Ir a pagar|Checkout contact form|Empezar un carrito nuevo|Total de productos|href="\/checkout/);
  }
});

test('the separate demo cart keeps its simulated checkout', async () => {
  const demo = await loadStorefront('purchase', { informational: false, visualProducts: [{ ...product, price: 20000 }] });
  const demoHTML = renderToStaticMarkup(createElement(demo.CartView));
  assert.match(demoHTML, /20[.\s]000 por unidad/);
  assert.match(demoHTML, /href="\/checkout"/);
  assert.match(demoHTML, /Compra simulada\. No se realizará ningún cobro/);
  assert.doesNotMatch(demoHTML, noLegacyTestCheckout);
});
