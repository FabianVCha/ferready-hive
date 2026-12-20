"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { GuestCheckout } from "./guest-checkout";
import { CheckoutContactForm } from "./checkout-contact-form";
import { cartTotal } from "@/lib/prototype.mjs";
import { canStartCheckout, CHECKOUT_START_PATH, readCheckoutAvailability, submitCheckout, type CheckoutState } from "@/lib/checkout-start";
import { products, money } from "./catalog";
import { Icon, useCart } from "./shell";
import { QuantityInput } from "./quantity-input";
import { SafeImage } from "./safe-image";
import { useVisualCatalog } from "./catalog-context";
import { ThermalReceipt, type CommercialReceipt } from "./thermal-receipt";
import { formatCOP, merchandiseIssues } from "./commerce-views";
import { cartMatchesQuoteSnapshot, type CartQuote, type GuestCartState, type QuoteCartLine } from "@/lib/cart-quote";
import "./thermal-receipt.css";

type CartQuoteResult = CartQuote | { status: "stale" };
type CommercialCartResponse = { items?: unknown; quote?: CartQuote; revision?: string; guestCart?: GuestCartState };
type CartQuoteSnapshot = {
  cart: QuoteCartLine[];
  attempt: number;
  result: CartQuoteResult;
  revision?: string;
  guestCart?: GuestCartState;
};

export function CartView({ selection = false, commercialQuoteEnabled = false, commercialOverview, commercialReceipt }: {
  selection?: boolean;
  commercialQuoteEnabled?: boolean;
  commercialOverview?: ReactNode;
  commercialReceipt?: CommercialReceipt;
}) {
  const { cart, ready, busy, error, retry, setQuantity, commerce: savedCommerce } = useCart();
  const catalog = useVisualCatalog();
  const displayedProducts = selection ? catalog.products : products;
  const total = cartTotal(cart, products);
  const combined = Boolean(commercialOverview);
  const quoteActive = selection && commercialQuoteEnabled && !combined;
  // Quote and pilot carts never enter the local hosted checkout flow.
  const checkoutActive = selection && !combined && !quoteActive;
  const commerce = checkoutActive ? savedCommerce : null;
  const priced = commerce && commerce.items.every((item) => item.unit_price !== null);
  const [checkoutEnabled, setCheckoutEnabled] = useState(false);
  const [checkoutState, setCheckoutState] = useState<CheckoutState>("idle");
  const [contactOpen, setContactOpen] = useState(false);
  const contactTrigger = useRef<HTMLButtonElement>(null);
  const activeCheckout = useRef<AbortController | null>(null);
  const newCartInProgress = useRef(false);
  const [startingNewCart, setStartingNewCart] = useState(false);
  const [newCartError, setNewCartError] = useState(false);
  const paying = checkoutState === "pending";
  const canPay = canStartCheckout({ selection: checkoutActive, enabled: checkoutEnabled, ready, busy: busy || startingNewCart, error, cart, commerce });
  const showingContact = Boolean(commerce && contactOpen);

  async function startNewCart() {
    if (busy || activeCheckout.current || newCartInProgress.current) return;
    if (!window.confirm("¿Empezar un carrito vacío? El carrito anterior no se elimina y sus pagos no se cancelan. Si hay un pago pendiente, verifica su estado antes de pagar de nuevo.")) return;
    newCartInProgress.current = true;
    setStartingNewCart(true);
    setNewCartError(false);
    try {
      const response = await fetch("/api/selection-cart/new", {
        method: "POST", mode: "same-origin", credentials: "same-origin", cache: "no-store",
        redirect: "error", signal: AbortSignal.timeout(8000),
      });
      if (response.status !== 204) throw new Error("Could not start a new cart");
    } catch {
      setNewCartError(true);
      setStartingNewCart(false);
      newCartInProgress.current = false;
      return;
    }
    try {
      const channel = new BroadcastChannel("ferready-selection");
      channel.postMessage("updated");
      channel.close();
    } catch {
      // Other tabs also refresh on focus when broadcasting is unavailable.
    } finally {
      window.location.reload();
    }
  }

  useEffect(() => {
    if (!checkoutActive) return;
    const controller = new AbortController();
    fetch(CHECKOUT_START_PATH, { cache: "no-store", redirect: "error", signal: controller.signal })
      .then(async response => response.ok && readCheckoutAvailability(await response.json()))
      .then(enabled => { if (!controller.signal.aborted) setCheckoutEnabled(enabled); })
      .catch(() => { if (!controller.signal.aborted) setCheckoutEnabled(false); });
    const restore = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      activeCheckout.current?.abort();
      activeCheckout.current = null;
      setCheckoutState("idle");
      setContactOpen(false);
    };
    window.addEventListener("pageshow", restore);
    return () => {
      controller.abort();
      activeCheckout.current?.abort();
      activeCheckout.current = null;
      window.removeEventListener("pageshow", restore);
    };
  }, [checkoutActive]);

  const [editedSlug, setEditedSlug] = useState<string | null>(null);
  const [quoteAttempt, setQuoteAttempt] = useState(0);
  const [quoteResult, setQuoteResult] = useState<CartQuoteSnapshot>();
  const [preparingCart, setPreparingCart] = useState(false);
  const preparing = useRef(false);
  const guestCartStatus = useRef<HTMLParagraphElement>(null);
  const prepareButton = useRef<HTMLButtonElement>(null);
  const cartLocked = (checkoutActive && (paying || startingNewCart)) || (quoteActive && preparingCart);
  const ItemHeading = combined ? "h3" : "h2";
  const selectionItems = selection ? cart.flatMap(item => {
    const product = displayedProducts.find(p => p.slug === item.slug);
    if (!product && !combined) return [];
    return [{ slug: item.slug, name: product?.name ?? item.slug, quantity: item.quantity }];
  }) : [];
  const showSummary = commercialReceipt && ready &&
    (selectionItems.length > 0 || (commercialReceipt.quote ? true : commercialReceipt.unverified));
  const editingQuantity = editedSlug !== null && cart.some(({ slug }) => slug === editedSlug);
  useEffect(() => {
    if (editedSlug && !editingQuantity) setEditedSlug(null);
  }, [editedSlug, editingQuantity]);
  const quoteReady = quoteActive && ready && !busy && !error && !editingQuantity && cart.length > 0;
  useEffect(() => {
    if (!quoteReady) return;
    const controller = new AbortController();
    const save = (result: CartQuoteResult, revision?: string, guestCart?: GuestCartState) => {
      if (!controller.signal.aborted) setQuoteResult({ cart, attempt: quoteAttempt, result, revision, guestCart });
    };
    async function requestQuote() {
      try {
        const response = await fetch("/api/selection-cart?quote=1", {
          cache: "no-store", credentials: "same-origin",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(14_000)]),
        });
        if (!response.ok) throw new Error("Quote unavailable");
        const { items, quote, revision, guestCart } = await response.json() as CommercialCartResponse;
        if (!cartMatchesQuoteSnapshot(cart, items)
          || (quote?.status === "quoted" && !cartMatchesQuoteSnapshot(cart, quote.items))) save({ status: "stale" });
        else save(quote ?? { status: "unavailable" }, revision, guestCart);
      } catch {
        save({ status: "unavailable" });
      }
    }
    void requestQuote();
    return () => controller.abort();
  }, [cart, quoteAttempt, quoteReady]);
  const snapshot = quoteReady && quoteResult?.cart === cart && quoteResult.attempt === quoteAttempt ? quoteResult : undefined;
  const quote = snapshot?.result;
  const pricedQuote = quote?.status === "quoted" ? quote : undefined;
  const guestCart = snapshot?.guestCart;

  async function prepareCart() {
    if (preparing.current || !pricedQuote || !snapshot?.revision || guestCart === "saved") return;
    preparing.current = true;
    setPreparingCart(true);
    const save = (update: Partial<CartQuoteSnapshot>) => {
      setQuoteResult(current => current === snapshot ? { ...snapshot, ...update } : current);
    };
    try {
      const response = await fetch("/api/selection-cart?commercial-cart=1", {
        method: "POST", cache: "no-store", credentials: "same-origin",
        headers: { "If-Match": `"${snapshot.revision}"` }, signal: AbortSignal.timeout(15_000),
      });
      if (response.status === 412) {
        save({ result: { status: "stale" }, guestCart: undefined });
        return;
      }
      if (!response.ok) throw new Error("Cart unavailable");
      const result = await response.json() as CommercialCartResponse;
      if (result.revision !== snapshot.revision || !cartMatchesQuoteSnapshot(cart, result.items)
        || (result.quote?.status === "quoted" && !cartMatchesQuoteSnapshot(cart, result.quote.items))) {
        save({ result: { status: "stale" }, guestCart: undefined });
      } else {
        save({ result: result.quote ?? pricedQuote, guestCart: result.guestCart ?? "unavailable" });
        if (result.guestCart === "saved" && document.activeElement === prepareButton.current) {
          guestCartStatus.current?.focus();
        }
      }
    } catch {
      save({ guestCart: "unavailable" });
    } finally {
      preparing.current = false;
      setPreparingCart(false);
    }
  }
  const selectionContent = <>
      {!ready ? (
        <p role="status">{combined ? "Cargando tu selección…" : "Cargando tu carrito…"}</p>
      ) : combined && !cart.length ? (
        <p>{error ? "Reintenta la conexión para recuperar tu selección." : "Todavía no tienes productos pendientes de cotización."}</p>
      ) : !cart.length ? (
        <div className="empty-state">
          <Icon name="bag" size={48} />
          <h2>Tu carrito empieza aquí.</h2>
            <p>{error ? "Reintenta la conexión para recuperar tu selección." : "Aún no tienes productos en el carrito."}</p>
          <Link href="/catalogo" className="button button-red">
            Explorar productos <Icon name="arrow" />
          </Link>
        </div>
      ) : (
        <div className="purchase-layout" aria-busy={busy}>
          <div className="cart-items">
            {cart.map((item) => {
              const product = displayedProducts.find((p) => p.slug === item.slug);
              const nativeLine = commerce?.items.find((line) => line.slug === item.slug);
              if (!product) return selection ? (
                <article className="cart-item" key={item.slug}>
                  <div>
                    <ItemHeading>{item.slug}</ItemHeading>
                    <p>Esta referencia ya no está en el catálogo actual.</p>
                    <button className="remove-item" disabled={busy || cartLocked} onClick={() => setQuantity(item.slug, 0)}>
                      Eliminar
                    </button>
                  </div>
                </article>
              ) : null;
              const quotedLine = pricedQuote?.items.find(({ slug }) => slug === item.slug);
              const lineIssue = quote?.status === "line_unavailable" && quote.slug === item.slug ? quote.issue : undefined;
              const unitPrice = commerce ? nativeLine?.unit_price : combined || quoteActive ? null : product.price;
              const lineTotal = commerce ? nativeLine?.total : unitPrice == null ? null : unitPrice * item.quantity;
              return (
                <article className="cart-item" key={item.slug}>
                  <Link href={`/p/${item.slug}`}>
                    <SafeImage
                      src={product.image}
                      width="170"
                      height="170"
                      alt={product.name}
                    />
                  </Link>
                  <div>
                    <span className="product-brand">{product.brand}{"reference" in product && product.reference ? ` · ${product.reference}` : ""}</span>
                    <ItemHeading>
                      <Link href={`/p/${item.slug}`}>{product.name}</Link>
                    </ItemHeading>
                    {quotedLine ? <>
                      <span>{formatCOP(quotedLine.unitAmountMinor)} por unidad {quotedLine.taxInclusive ? "(con impuestos)" : "(sin impuestos)"}</span>
                      <p className="cart-quote-availability">{quotedLine.quantity === 1 ? "1 unidad validada" : `${quotedLine.quantity} unidades validadas`}</p>
                    </> : <>
                      <span>{unitPrice == null ? "Precio por confirmar" : `${money(unitPrice)} por unidad`}</span>
                    </>}
                    {lineIssue && <p className="cart-quote-availability">{merchandiseIssues[lineIssue]}</p>}
                    <button
                      className="remove-item"
                      disabled={busy || cartLocked}
                      onClick={() => setQuantity(item.slug, 0)}
                    >
                      Eliminar
                    </button>
                  </div>
                  <div className="cart-item-controls">
                    {!combined && <strong>{quotedLine ? formatCOP(quotedLine.lineAmountMinor) : lineTotal == null ? commerce ? "Por confirmar" : "Por definir" : money(lineTotal)}</strong>}
                    <QuantityInput name={product.name} value={item.quantity} disabled={busy || cartLocked} commitOnBlur={selection}
                      onDraftChange={quoteActive ? edited => setEditedSlug(edited ? item.slug : null) : undefined}
                      onChange={(quantity) => setQuantity(item.slug, quantity)} />
                  </div>
                </article>
              );
            })}
            {!combined && <div className="cart-guidance">
              <Icon name="check" />
              <p>
                ¿Todo listo? Comprueba las medidas y la compatibilidad de cada
                producto antes de continuar.
              </p>
            </div>}
          </div>
          {!combined && <aside className="order-summary">
            <h2>{selection && !commerce ? "Resumen de tu selección" : "Resumen de tu compra"}</h2>
            <div className="summary-row">
              <span>
                {quoteActive ? "Subtotal de productos" : `Productos (${cart.reduce((n, p) => n + p.quantity, 0)})`}
              </span>
              <strong>{pricedQuote ? formatCOP(pricedQuote.itemsAmountMinor) : commerce ? priced ? money(commerce.totals.subtotal) : "Por confirmar" : selection ? "Por definir" : money(total)}</strong>
            </div>
            <div className="summary-row">
              <span>{selection ? "Envío" : "Envío estimado a Bogotá"}</span>
              <span>{selection ? "Por confirmar" : money(12000)}</span>
            </div>
            {commerce && <div className="summary-row"><span>Impuestos calculados</span><span>{money(commerce.totals.tax_total)}</span></div>}
            {quoteActive ? <>
              <p className="summary-note" role="status">
                {pricedQuote ? "Las cantidades se validaron al consultar. La cotización no reserva existencias ni incluye el envío ni los impuestos pendientes."
                  : quote?.status === "stale" ? "La selección cambió. Actualiza el carrito para consultar las cantidades actuales."
                    : quote?.status === "line_unavailable" ? "Revisa la referencia indicada. No se pudo cotizar toda la selección."
                      : quote?.status === "unavailable" ? "No pudimos consultar el precio y la disponibilidad. Tu selección sigue guardada."
                        : editingQuantity ? "Confirma la cantidad para actualizar la cotización."
                          : quoteReady ? "Consultando precios y disponibilidad…" : "Precio y disponibilidad por confirmar."}
              </p>
              {quoteReady && <button type="button" className="text-link cart-quote-refresh" aria-disabled={!quote || preparingCart} onClick={() => {
                if (preparingCart) return;
                if (quote?.status === "stale") retry();
                else if (quote) setQuoteAttempt(attempt => attempt + 1);
              }}>{quote?.status === "stale" ? "Actualizar carrito" : guestCart === "saved" ? "Volver a verificar carrito" : "Volver a cotizar"}</button>}
              <p className="summary-note cart-guest-status" ref={guestCartStatus} tabIndex={-1} role="status">
                {guestCart === "saved" ? "El carrito comercial está guardado. Todavía no es un pedido."
                  : guestCart === "unresolved" ? "El guardado está pendiente de confirmación. Reintenta con la misma selección."
                    : guestCart === "changed" ? "El carrito comercial cambió. Modifica tu selección para preparar otro."
                      : guestCart === "unavailable" ? "No pudimos confirmar el guardado. Tu selección sigue disponible." : ""}
              </p>
              {pricedQuote && snapshot?.revision && guestCart !== "saved" && guestCart !== "changed" &&
                <button type="button" ref={prepareButton} className="button button-dark" aria-disabled={preparingCart} onClick={() => { void prepareCart(); }}>
                  {preparingCart ? "Preparando carrito…" : guestCart === "unresolved" ? "Reintentar guardado" : "Preparar carrito"}
                </button>}
            </> : <p className="summary-note">
              {commerce ? priced ? "Importes calculados por Medusa. El envío está pendiente de definir." : "Hay referencias sin precio disponible. Retíralas para obtener un total completo." : selection ? "Carrito guardado. Precio y disponibilidad por confirmar." : "Podrás elegir la zona en el siguiente paso."}
            </p>}
            {!quoteActive && <div className="summary-total">
              <span>{commerce ? "Total de productos" : "Total estimado"}</span>
              <strong>{commerce ? priced ? money(commerce.totals.total) : "Por confirmar" : selection ? "Por definir" : money(total + 12000)}</strong>
            </div>}
            {selection ? <>
              {!commerce && <a href="#resumen-seleccion" className={quoteActive ? "text-link cart-quote-refresh" : "button button-dark"}>
                Ver resumen <Icon name="arrow" size={20} />
              </a>}
              {checkoutActive && <>
                <button ref={contactTrigger} type="button" className={showingContact ? "checkout-contact-toggle" : "button button-red"}
                  disabled={cartLocked || (!showingContact && !canPay)} aria-expanded={commerce ? showingContact : undefined}
                  aria-controls={showingContact ? "checkout-contact" : undefined}
                  aria-describedby={commerce && !checkoutEnabled ? "payment-pending" : undefined}
                  onClick={() => {
                    setContactOpen(!showingContact);
                    setCheckoutState("idle");
                    if (showingContact) contactTrigger.current?.focus();
                  }}>
                  {commerce ? showingContact ? "Ocultar formulario" : "Ir a pagar" : "Compra aún no disponible"}
                </button>
                {commerce && !checkoutEnabled && <p id="payment-pending">La pasarela de pago aún no está conectada.</p>}
                {showingContact && <CheckoutContactForm id="checkout-contact" allowed={canPay} state={checkoutState}
                  onEdit={() => { if (checkoutState === "error") setCheckoutState("idle"); }}
                  onSubmit={contact => void submitCheckout(canPay && !newCartInProgress.current, contact, activeCheckout, setCheckoutState, url => window.location.assign(url))} />}
                {commerce && checkoutEnabled && <button type="button" className="checkout-contact-toggle"
                  disabled={busy || cartLocked} onClick={() => void startNewCart()}>
                  {startingNewCart ? "Abriendo carrito nuevo…" : "Empezar un carrito nuevo"}
                </button>}
                {newCartError && <p role="alert">No pudimos abrir un carrito nuevo. Recarga la página antes de reintentar.</p>}
              </>}
            </> : <Link href="/checkout" className="button button-red">
              Continuar con la compra <Icon name="arrow" size={20} />
            </Link>}
            <p className="demo-note">
              {commerce ? "Carrito guardado. No se ha creado un pedido ni realizado un cobro." : selection ? "No es un pedido ni una reserva; no se realizará ningún cobro." : "Compra simulada. No se realizará ningún cobro."}
            </p>
            {selection && !commerce && <section id="resumen-seleccion" className="thermal-result" aria-label="Resumen de selección">
              <ThermalReceipt mode="selection" items={selectionItems} />
              <button className="button button-dark" onClick={() => window.print()}>Imprimir resumen</button>
            </section>}
          </aside>}
        </div>
      )}
  </>;

  return (
    <div className={`page-pad purchase-page${combined ? " combined-cart" : ""}`}>
      <div className="breadcrumb">
        <Link href="/">Inicio</Link>
        <span>/</span>
        <span>Carrito</span>
      </div>
      <div className="section-heading">
        <h1>{combined || quoteActive ? "Tu carrito" : <>Tu selección,<br />a un paso.</>}</h1>
        <Link className="text-link" href="/catalogo">
          Seguir explorando <Icon name="arrow" size={20} />
        </Link>
      </div>
      {combined ? <>
        <p className="combined-cart-note">No se aceptan pagos, no se reservan existencias y no se crean pedidos.</p>
        {showSummary && <a href="#resumen-seleccion" className="button button-dark combined-cart-summary-link">
          Ver resumen <Icon name="arrow" size={20} />
        </a>}
        <div className="combined-cart-sections">
          {commercialOverview}
          <section className="saved-cart" aria-labelledby="saved-selection-title">
            <h2 id="saved-selection-title">Pendientes de cotización</h2>
            <p>Estos productos están guardados con precio y disponibilidad por confirmar. No se incluyen en el subtotal.</p>
            {selectionContent}
          </section>
        </div>
        {showSummary && <section id="resumen-seleccion" className="thermal-result" aria-label="Resumen del carrito" tabIndex={-1}>
          <ThermalReceipt mode="cart" items={selectionItems} commercial={commercialReceipt} />
          <button type="button" className="button button-dark" disabled={busy} onClick={() => window.print()}>Imprimir resumen</button>
        </section>}
      </> : selectionContent}
    </div>
  );
}

export function CheckoutView() { return <GuestCheckout />; }

export function InformationView() {
  return (
    <div className="page-pad information-page">
      <div className="breadcrumb">
        <Link href="/">Inicio</Link>
        <span>/</span>
        <span>Información</span>
      </div>
      <h1>
        Elegir con claridad.
        <br />
        Comprar con confianza.
      </h1>
      <p className="information-intro">
        Información de ejemplo para personalizar tu tienda.
      </p>
      <section>
        <h2>Entregas cerca de ti.</h2>
        <p>
          Para probar el flujo, esta plantilla usa Bogotá, Chía y Soacha como
          zonas de ejemplo. No representan la cobertura de una tienda activa.
        </p>
        <p>
          Tarifas de ejemplo: Bogotá $12.000 y alrededores $18.000. Plazos de
          ejemplo: 1–2 y 2–3 días hábiles respectivamente. La cobertura, tarifas
          y fechas reales aún no están definidas.
        </p>
      </section>
      <section>
        <h2>La pieza correcta empieza por los detalles.</h2>
        <p>
          En cada ficha encontrarás usos, especificaciones, contenido y
          consideraciones de compatibilidad. No es necesario seguir una guía
          para comprar: puedes buscar un producto o entrar directamente a su
          ficha.
        </p>
        <p>
          Reemplaza estos textos por la información real de tus productos antes
          de publicar el catálogo.
        </p>
      </section>
      <section>
        <h2>Cambios y garantías, sin inventar condiciones.</h2>
        <p>
          Las políticas comerciales, garantías por producto y condiciones de
          devolución se definirán antes de habilitar ventas. Esta demo no
          promete coberturas ni plazos de garantía que todavía no han sido
          aprobados.
        </p>
      </section>
      <section id="demo">
        <h2>Una demostración, no una tienda activa.</h2>
        <p>
          Precios, existencias, envíos y el flujo de compra son simulados. No
          hay pasarela de pago, pedidos reales ni formularios enviados. El carrito
          y las selecciones de objetivos se guardan en este navegador. Los datos
          de entrega solo permanecen en memoria; el PDF se descarga localmente.
        </p>
        <p>
          El catálogo contiene tres productos de ejemplo con espacios reservados
          para imágenes. Los nombres, descripciones, precios y contenidos no
          representan productos a la venta.
        </p>
        <p>
          Personaliza la identidad, el catálogo y las condiciones comerciales
          antes de habilitar ventas. No se incluyen reseñas ni garantías ficticias.
        </p>
      </section>
      <Link className="button button-dark" href="/catalogo">
        Volver a la tienda <Icon name="arrow" />
      </Link>
    </div>
  );
}
