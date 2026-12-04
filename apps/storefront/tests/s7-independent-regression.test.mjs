import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { checkoutTestProducts } from '../data/checkout-test-policy.mjs';

const uri = code => `data:text/javascript,${encodeURIComponent(code)}`;
const compile = async file => ts.transpileModule(await readFile(new URL(file, import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const contractURL = uri(await compile('../lib/checkout-test/contract.ts'));
const { parseCatalog } = await import(contractURL);
const { selectCatalogSku, catalogQuantityLimit } = await import(uri(
  (await compile('../lib/checkout-test/client.ts')).replace("'./contract.ts'", JSON.stringify(contractURL)),
));

test('S7: every policy identity crosses catalog seam; remaining stock wins over initial stock', () => {
  assert.equal(checkoutTestProducts.length, 14);
  const catalog = parseCatalog({ environment: 'test', currency_code: 'cop', delivery_options: [],
    items: checkoutTestProducts.map(p => ({ sku: p.sku, title: p.reference,
      unit_amount: p.unitPriceCOP * 100, initial_stock: p.initialStock, available_quantity: 2 })),
  });
  for (const item of catalog.items) {
    assert.equal(item.unit_amount, 500000);
    assert.equal(item.initial_stock, 10);
    assert.equal(catalogQuantityLimit(item), 2);
    assert.equal(catalogQuantityLimit({ ...item, available_quantity: 0 }), 0);
    assert.equal(selectCatalogSku(catalog, `?sku=${item.sku}`, null), item.sku);
    assert.equal(selectCatalogSku(catalog, `?sku=${item.sku}`, 'ct_owned'), '');
  }
  assert.equal(selectCatalogSku(catalog, '?sku=unknown', null), catalog.items[0].sku);
  for (const available_quantity of [undefined, -1, 0.5, '2']) {
    assert.throws(() => parseCatalog({ ...catalog,
      items: [{ ...catalog.items[0], available_quantity }] }));
  }
});
