import { receiptDeliveryFields, type OrderSnapshot } from "@/lib/guest-checkout";
import { money } from "./catalog";
import { storefront } from "@/data/storefront.mjs";
import type { CartQuote } from "@/lib/cart-quote";
import { formatCOP } from "./commerce-views";

type SelectionItem = { slug: string; name: string; quantity: number };
export type CommercialReceipt =
  | { quote: Extract<CartQuote, { status: "quoted" }>; productNames: ReadonlyMap<string, string> }
  | { quote: null; unverified: boolean };

type ReceiptProps = { order: OrderSnapshot; mode: "pending" | "paid" }
  | { mode: "selection"; items: SelectionItem[] }
  | { mode: "cart"; items: SelectionItem[]; commercial: CommercialReceipt };

export function ThermalReceipt(props: ReceiptProps) {
  if (props.mode === "cart") {
    const { commercial, items } = props;
    return <article className="thermal-receipt" aria-label="Resumen térmico del carrito">
      <header className="receipt-heading">
        <strong>{storefront.brandName}</strong>
        <h2>Resumen del carrito</h2>
        <p className="receipt-status">Documento no fiscal</p>
      </header>
      <section className="receipt-block">
        <h3>Productos con precio confirmado</h3>
        {commercial.quote ? <>
          {commercial.quote.items.map(item => <div className="receipt-item" key={item.slug}>
            <p>{commercial.productNames.get(item.slug) ?? "Producto"}</p>
            <div className="receipt-amounts">
              <span>{item.quantity} × {formatCOP(item.unitAmountMinor)}</span>
              <strong>{formatCOP(item.lineAmountMinor)}</strong>
            </div>
            <p>{item.taxInclusive ? "Precio con impuestos" : "Precio sin impuestos"}</p>
          </div>)}
          <dl className="receipt-block receipt-totals">
            <div className="receipt-total">
              <dt>Subtotal de productos</dt><dd>{formatCOP(commercial.quote.itemsAmountMinor)}</dd>
            </div>
          </dl>
        </> : <p>{commercial.unverified ? "Precio y disponibilidad sin verificar." : "Sin productos con precio confirmado."}</p>}
      </section>
      <section className="receipt-block">
        <h3>Pendientes de cotización</h3>
        {items.length ? items.map(item => <div className="receipt-item" key={item.slug}>
          <p>{item.name}</p>
          <div className="receipt-amounts">
            <span>{item.quantity} {item.quantity === 1 ? "unidad" : "unidades"}</span>
            <strong>Precio por confirmar</strong>
          </div>
        </div>) : <p>Sin productos pendientes de cotización.</p>}
      </section>
      <footer className="receipt-block">
        <p>No es factura ni comprobante de pago. No genera pedidos ni reserva existencias.</p>
        {commercial.quote && <p>El subtotal no incluye productos pendientes de cotización, envío ni impuestos pendientes.</p>}
      </footer>
    </article>;
  }
  if (props.mode === "selection") return <article className="thermal-receipt" aria-label="Resumen térmico de selección">
    <header className="receipt-heading"><strong>{storefront.brandName}</strong><h2>Resumen de selección</h2><p className="receipt-status">No es comprobante de pago</p><p>Precios por definir</p></header>
    <section className="receipt-block"><h2>Productos</h2>{props.items.map(item => <div className="receipt-item" key={item.slug}><p>{item.name}</p><div className="receipt-amounts"><span>{item.quantity} {item.quantity === 1 ? "unidad" : "unidades"}</span><strong>Por definir</strong></div></div>)}</section>
    <dl className="receipt-block receipt-totals"><div><dt>Subtotal</dt><dd>Por definir</dd></div><div><dt>Envío</dt><dd>Por confirmar</dd></div><div className="receipt-total"><dt>Total</dt><dd>Por definir</dd></div></dl>
    <footer className="receipt-block"><p>No es factura electrónica ni documento fiscal DIAN.</p><p>No acredita pago ni pedido. No reserva existencias.</p><p>Precio y disponibilidad por confirmar. Tu selección se conserva en el carrito.</p></footer>
  </article>;
  const { order, mode } = props;
  const paid = mode === "paid" && order.paymentStatus === "simulated-paid";
  return <article className="thermal-receipt" aria-label={paid ? "Comprobante térmico no fiscal" : "Vista previa del comprobante sin pagar"}>
    <header className="receipt-heading"><strong>{storefront.brandName} DEMO</strong><p>Comprobante no fiscal</p><p className="receipt-status">{paid ? "Pago de prueba simulado" : "Vista previa · Sin pagar"}</p><p>{paid ? "Sin cobro real" : "Pendiente de pago de prueba"}</p></header>
    {paid && <div className="receipt-block"><p>Ref: {order.reference}</p><p>{new Intl.DateTimeFormat("es-CO", { dateStyle: "short", timeStyle: "short", timeZone: "America/Bogota" }).format(new Date(order.createdAt))}</p><p>Hora de Bogotá (America/Bogota)</p></div>}
    <section className="receipt-block"><h2>Entrega y contacto</h2><dl className="receipt-contact">{receiptDeliveryFields(order.delivery).map(field => <div key={field.label}><dt>{field.label}</dt><dd>{field.value}</dd></div>)}</dl></section>
    <section className="receipt-block"><h2>Productos · COP</h2>{order.items.map(item => <div className="receipt-item" key={item.slug}><p>{item.name}</p><div className="receipt-amounts"><span>{item.quantity} × {money(item.unitPrice)}</span><strong>{money(item.subtotal)}</strong></div></div>)}</section>
    <dl className="receipt-block receipt-totals"><div><dt>Subtotal</dt><dd>{money(order.subtotal)}</dd></div><div><dt>Envío</dt><dd>{order.shipping === null ? "Por confirmar (no incluido)" : money(order.shipping)}</dd></div><div className="receipt-total"><dt>{order.shipping === null ? "Total parcial sin envío" : "Total"}</dt><dd>{money(order.total)} COP</dd></div></dl>
    <footer className="receipt-block"><p>{paid ? "Pago de prueba · Sin cobro real" : "Vista previa · No acredita pago"}</p><p>No es factura electrónica ni documento fiscal DIAN. No acredita pago ni pedido real.</p><p>Entrega de ejemplo: {order.timing}.</p><p>Precios y tarifas de demostración. El carrito se conserva.</p><p>Datos solo en memoria; el PDF los guarda en tu dispositivo.</p><p className="receipt-thanks">Gracias por probar</p></footer>
  </article>;
}
