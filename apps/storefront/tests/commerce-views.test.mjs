import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const source = new URL("../components/ferready/commerce-views.tsx", import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(source, "utf8"), {
  fileName: "commerce-views.tsx",
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});
const exports = {};
runInNewContext(outputText, { exports, require: createRequire(source) });
const { MerchandiseQuoteSummary } = exports;
const html = (component, props) => renderToStaticMarkup(createElement(component, props));

test("merchandise quote does not promise stock reservation or present a payment action", () => {
  const productNames = new Map([["variant_TOOL", "Taladro"]]);
  const quoted = html(MerchandiseQuoteSummary, {
    productNames, state: { status: "quoted", itemsAmountMinor: 375050, items: [
      { variantId: "variant_TOOL", quantity: 1, unitAmountMinor: 375050, lineAmountMinor: 375050, taxInclusive: true },
    ] },
  });
  assert.match(quoted, /Subtotal de productos/);
  assert.match(quoted, /no reserva existencias/);
  assert.match(quoted, /COP\s+3\.750,5/);
  assert.match(quoted, /Precio con impuestos/);
  assert.doesNotMatch(quoted, /<button|<a |Total pagado|Total a pagar/);
  const conflict = html(MerchandiseQuoteSummary, {
    productNames, state: { status: "line_unavailable", issue: "stock_unavailable", variantId: "variant_TOOL" },
  });
  assert.match(conflict, /Taladro: No hay existencias suficientes para la cantidad solicitada/);
});
