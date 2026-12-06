"use client";

import type { LineIssue, MerchandiseQuoteState } from "../../lib/commerce-quote";
import type { CartQuote } from "../../lib/cart-quote";

const cop = new Intl.NumberFormat("es-CO", {
  style: "currency",
  currency: "COP",
  currencyDisplay: "code",
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});
export const formatCOP = (minor: number) => cop.format(minor / 100);
export const merchandiseIssues: Record<LineIssue, string> = {
  variant_unavailable: "Esta referencia no está disponible para compra.",
  reference_unavailable: "Esta referencia no está disponible para compra.",
  price_unavailable: "No pudimos confirmar el precio.",
  stock_unavailable: "No hay existencias suficientes para la cantidad solicitada.",
};

export function MerchandiseQuoteSummary({ state, productNames, embedded = false }: {
  state: MerchandiseQuoteState | CartQuote;
  productNames: ReadonlyMap<string, string>;
  embedded?: boolean;
}) {
  if (state.status === "unavailable") return <p role="status">No pudimos consultar el precio y la disponibilidad. Intenta de nuevo.</p>;
  if (state.status === "line_unavailable") {
    const id = "slug" in state ? state.slug : "reference" in state ? state.reference : state.variantId;
    return <p role="status">{productNames.get(id) ?? "Uno de los productos"}: {merchandiseIssues[state.issue]}</p>;
  }
  const details = <>
      <ul className="commerce-lines">
        {state.items.map(line => {
          const id = "slug" in line ? line.slug : line.reference ?? line.variantId;
          return <li className="summary-row" key={id}>
            <span>{productNames.get(id) ?? "Producto"}<small>
              {line.quantity} × {formatCOP(line.unitAmountMinor)}
              {" · "}{line.taxInclusive ? "Precio con impuestos" : "Precio sin impuestos"}
            </small></span>
            <strong>{formatCOP(line.lineAmountMinor)}</strong>
          </li>;
        })}
      </ul>
      <dl><div className="summary-total"><dt>Subtotal de productos</dt><dd><strong>{formatCOP(state.itemsAmountMinor)}</strong></dd></div></dl>
      <p className="summary-note">Las cantidades solicitadas estaban disponibles al consultar. La cotización no reserva existencias. El envío y cualquier impuesto pendiente se confirman antes del pago.</p>
  </>;
  return embedded ? details : (
    <section className="order-summary commerce-summary" aria-label="Cotización de productos">
      <h2>Cotización de productos</h2>
      {details}
    </section>
  );
}
