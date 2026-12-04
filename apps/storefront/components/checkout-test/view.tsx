'use client';

import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { catalogQuantityLimit, createCheckoutClient, formatCOP, recoverCheckoutId, selectCatalogSku } from '../../lib/checkout-test/client';
import type { Catalog, CheckoutInput, Session, Summary } from '../../lib/checkout-test/contract';
import styles from '../../app/checkout-test/checkout-test.module.css';

const statusLabels: Record<string, string> = {
  pending: 'Pendiente de confirmación', processing: 'Verificando el pago', paid: 'Pago de prueba confirmado',
  failed: 'El pago no fue aprobado', cancelled: 'Pago cancelado', expired: 'La sesión ha vencido',
  refunded: 'Pago reembolsado', disputed: 'Pago en disputa',
};
const fields = [
  ['first_name', 'Nombre', 'given-name'], ['last_name', 'Apellido', 'family-name'],
  ['address_1', 'Dirección de entrega', 'address-line1'], ['city', 'Ciudad o municipio', 'address-level2'],
  ['postal_code', 'Código postal', 'postal-code'], ['phone', 'Teléfono', 'tel'],
  ['province', 'Departamento (opcional)', 'address-level1'], ['address_2', 'Complemento (opcional)', 'address-line2'],
] as const;
function makeClient() {
  return createCheckoutClient({ storage: {
    getItem: key => window.sessionStorage.getItem(key),
    setItem: (key, value) => window.sessionStorage.setItem(key, value),
    removeItem: key => window.sessionStorage.removeItem(key),
  } });
}
function Totals({ summary }: { summary: Summary }) {
  return <>
    <ul className={styles.lines}>{summary.items.map(item => <li key={item.sku}><span>{item.title} × {item.quantity}</span><strong>{formatCOP(item.subtotal)}</strong></li>)}</ul>
    <dl className={styles.totals}>
      <div><dt>Envío</dt><dd>{formatCOP(summary.shipping)}</dd></div>
      <div><dt>Impuestos</dt><dd>{formatCOP(summary.tax)}</dd></div>
      <div><dt>Total confirmado</dt><dd><strong>{formatCOP(summary.total)}</strong></dd></div>
    </dl>
  </>;
}
export function CheckoutTestReceipt({ state }: { state: Session | null }) {
  const receipt = state?.status === 'paid' ? state.receipt : null;
  if (!receipt?.order_id) return null;
  return <div className={styles.receipt}>
    <h3>Comprobante de prueba</h3>
    <p>Pedido completado: {receipt.order_id}</p><p>Referencia: {receipt.reference}</p>
    <p>Pago verificado en entorno de prueba. Este comprobante no es una factura ni un documento fiscal.</p>
    <button type="button" onClick={() => window.print()}>Imprimir comprobante de prueba</button>
  </div>;
}
export function CheckoutTestView() {
  const client = useRef<ReturnType<typeof makeClient> | null>(null);
  const active = useRef<AbortController | null>(null);
  const submitting = useRef(false);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [state, setState] = useState<Session | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [sku, setSku] = useState('');
  const [quantity, setQuantity] = useState(1);

  async function checkStatus(id: string, signal: AbortSignal) {
    setBusy(true);
    setError('');
    setNotice('Consultando el estado con el servidor…');
    try {
      await client.current!.poll(id, signal, next => setState(next));
      if (!signal.aborted) setNotice('Consulta finalizada. Si el pago sigue pendiente, puede consultar de nuevo; las notificaciones pueden tardar. No repita el pago.');
    } catch (cause) {
      if (!signal.aborted) { setError(cause instanceof Error ? cause.message : 'No fue posible consultar el estado.'); setNotice(''); }
    } finally { if (!signal.aborted) setBusy(false); }
  }
  async function loadCatalog(signal: AbortSignal, search = '') {
    setError('');
    try {
      const data = await client.current!.catalog(signal);
      if (!signal.aborted) {
        setCatalog(data);
        setSku(selectCatalogSku(data, search, null));
        setQuantity(1);
      }
    }
    catch { if (!signal.aborted) setError('No se pudo cargar el catálogo de prueba. Reintente cuando el servicio esté disponible.'); }
  }
  useEffect(() => {
    client.current = makeClient();
    const controller = new AbortController();
    active.current = controller;
    const search = window.location.search;
    const id = recoverCheckoutId(search, window.sessionStorage);
    // Remove provider status claims from the URL; they never establish payment truth.
    window.history.replaceState(null, '', id ? `/checkout-test?checkout_id=${id}` : '/checkout-test');
    setSessionId(id);
    setReady(true);
    if (id) void checkStatus(id, controller.signal);
    else void loadCatalog(controller.signal, search);
    return () => controller.abort();
  }, []);
  function retryStatus() {
    if (!sessionId || busy) return;
    active.current?.abort();
    active.current = new AbortController();
    void checkStatus(sessionId, active.current.signal);
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || busy || !catalog || !Number.isInteger(quantity) || quantity < 1 || quantity > quantityLimit) return;
    const form = new FormData(event.currentTarget);
    const input: CheckoutInput = {
      items: [{ sku: String(form.get('sku')), quantity }], email: String(form.get('email')),
      delivery_option_id: String(form.get('delivery_option_id')),
      shipping_address: Object.fromEntries([...fields.map(([key]) => [key, String(form.get(key) || '')]), ['country_code', 'co']]),
    };
    submitting.current = true;
    setBusy(true);
    setError('');
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    try {
      const result = await client.current!.start(input, controller.signal);
      if (controller.signal.aborted) return;
      setSessionId(result.checkout_id);
      if (['pending', 'processing'].includes(result.status) && result.redirect_url) {
        window.location.assign(result.redirect_url);
      } else await checkStatus(result.checkout_id, controller.signal);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'No fue posible iniciar el pago. Reintente con los mismos datos.');
    } finally {
      submitting.current = false;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  function newTest() {
    active.current?.abort();
    active.current = new AbortController();
    client.current = makeClient();
    try { window.sessionStorage.removeItem('checkout-test-id'); window.sessionStorage.removeItem('checkout-test-operation'); } catch { /* No personal data is stored. */ }
    window.history.replaceState(null, '', '/checkout-test');
    setSessionId(null); setState(null); setNotice(''); setBusy(false);
    void loadCatalog(active.current.signal);
  }
  const terminal = state && !['pending', 'processing'].includes(state.status);
  const selectedItem = catalog?.items.find(item => item.sku === sku);
  const quantityLimit = catalogQuantityLimit(selectedItem);
  return <section className={styles.checkout} aria-labelledby="checkout-test-title">
    <header className={styles.header}>
      <h1 id="checkout-test-title">Checkout de prueba</h1>
      <p>Entorno sandbox de Ferready. Utilice únicamente datos y cuentas de prueba. No es una compra de producción.</p>
      <p>El pago se realiza en Mercado Pago. No ingrese datos de tarjetas en este sitio.</p>
    </header>
    <div role="alert">{error && <p className={styles.error}>{error}</p>}</div>
    {!ready && <p role="status">Preparando el entorno de prueba…</p>}
    {sessionId ? <section className={styles.panel} aria-labelledby="test-status-title">
      <h2 id="test-status-title">{state ? statusLabels[state.status] : 'Consultar pago de prueba'}</h2>
      <p>El regreso de Mercado Pago no confirma el pago. Solo el servidor puede verificarlo y completar el pedido.</p>
      <p role="status" aria-live="polite">{busy ? 'Verificando con el servidor…' : notice}</p>
      {state?.summary && <Totals summary={state.summary} />}
      <CheckoutTestReceipt state={state} />
      <div className={styles.actions}>
        <button type="button" disabled={busy} onClick={retryStatus}>Consultar estado</button>
        {terminal && <button type="button" onClick={newTest}>Iniciar otra prueba</button>}
      </div>
    </section> : <>
      {!catalog && ready && <section className={styles.panel}><h2>Catálogo de prueba</h2><p>{error ? 'El catálogo no está disponible.' : 'Cargando productos y opciones de envío…'}</p><button type="button" onClick={() => { active.current?.abort(); active.current = new AbortController(); void loadCatalog(active.current.signal); }}>Reintentar catálogo</button></section>}
      {catalog && (!catalog.items.length || !catalog.delivery_options.length) && <p>No hay productos o envíos de prueba disponibles. No se puede iniciar un pago.</p>}
      {catalog && catalog.items.length > 0 && catalog.delivery_options.length > 0 && <form onSubmit={submit} className={styles.form}>
        <fieldset disabled={busy} className={styles.panel}>
          <legend>Productos y envío de prueba</legend>
          <label>Producto<select name="sku" value={sku} onChange={event => { setSku(event.target.value); setQuantity(1); }}>{catalog.items.map(item => <option key={item.sku} value={item.sku} disabled={item.available_quantity === 0}>{item.title} — {formatCOP(item.unit_amount)} TEST{item.available_quantity === 0 ? ' — Sin existencias' : ''}</option>)}</select></label>
          <p role="status">Disponibilidad actual según el servidor: {selectedItem?.available_quantity ?? 0}. Existencias iniciales de prueba: {selectedItem?.initial_stock ?? 10} (no indica disponibilidad actual).</p>
          {quantityLimit === 0 && <p>Sin existencias de prueba. Seleccione otro producto o consulte el catálogo de nuevo.</p>}
          <label>Cantidad<input type="number" name="quantity" min="1" max={quantityLimit || 1} disabled={quantityLimit === 0} step="1" required value={quantity} onChange={event => setQuantity(Number(event.target.value))} /></label>
          <label>Opción de envío<select name="delivery_option_id" required defaultValue=""><option value="" disabled>Seleccione un envío disponible</option>{catalog.delivery_options.map(option => <option key={option.id} value={option.id}>{option.label} — {formatCOP(option.amount)}</option>)}</select></label>
          <p>Precios en COP enviados por el servidor. El total definitivo y la cobertura se validan antes de abrir Mercado Pago.</p>
        </fieldset>
        <fieldset disabled={busy} className={styles.panel}>
          <legend>Datos de prueba para entrega</legend>
          <label>Correo de prueba<input type="email" name="email" required maxLength={254} autoComplete="email" /></label>
          <div className={styles.fields}>{fields.map(([key, label, autoComplete]) => <label key={key}>{label}<input name={key} required={!['province', 'address_2'].includes(key)} maxLength={key.startsWith('address') ? 200 : 100} autoComplete={autoComplete} type={key === 'phone' ? 'tel' : 'text'} /></label>)}</div>
          <p>País de entrega: Colombia. Los datos se usan para esta prueba; no se guardan en el almacenamiento del navegador.</p>
          <button type="submit" disabled={quantityLimit === 0 || !Number.isInteger(quantity) || quantity < 1 || quantity > quantityLimit}>{busy ? 'Iniciando prueba…' : 'Continuar a Mercado Pago (prueba)'}</button>
          <p>Si hay un resultado desconocido, reintente con los mismos datos y sin recargar esta página. No cree otro pago.</p>
        </fieldset>
      </form>}
    </>}
  </section>;
}
