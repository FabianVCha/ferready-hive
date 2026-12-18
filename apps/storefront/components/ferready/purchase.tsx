"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { GuestCheckout } from "./guest-checkout";
import { CheckoutContactForm } from "./checkout-contact-form";
import { cartTotal } from "@/lib/prototype.mjs";
import { canStartCheckout, CHECKOUT_START_PATH, readCheckoutAvailability, submitCheckout, type CheckoutState } from "@/lib/checkout-start";
import { products, money } from "./catalog";
import { Icon, useCart } from "./shell";
import { QuantityInput } from "./quantity-input";
import { SafeImage } from "./safe-image";
import { useVisualCatalog } from "./catalog-context";
import { ThermalReceipt } from "./thermal-receipt";
import "./thermal-receipt.css";

export function CartView({ selection = false }: { selection?: boolean }) {
  const { cart, ready, busy, error, setQuantity, commerce } = useCart();
  const catalog = useVisualCatalog();
  const displayedProducts = selection ? catalog.products : products;
  const total = cartTotal(cart, products);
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
  const cartLocked = paying || startingNewCart;
  const canPay = canStartCheckout({ selection, enabled: checkoutEnabled, ready, busy: busy || startingNewCart, error, cart, commerce });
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
    if (!selection) return;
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
  }, [selection]);

  return (
    <div className="page-pad purchase-page">
      <div className="breadcrumb">
        <Link href="/">Inicio</Link>
        <span>/</span>
        <span>Carrito</span>
      </div>
      <div className="section-heading">
        <h1>
          Tu selección,
          <br />a un paso.
        </h1>
        <Link className="text-link" href="/catalogo">
          Seguir explorando <Icon name="arrow" size={20} />
        </Link>
      </div>
      {!ready ? (
        <p>Cargando tu carrito…</p>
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
                    <h2>{item.slug}</h2>
                    <p>Esta referencia ya no está en el catálogo actual.</p>
                    <button className="remove-item" disabled={busy || cartLocked} onClick={() => setQuantity(item.slug, 0)}>
                      Eliminar
                    </button>
                  </div>
                </article>
              ) : null;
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
                    <h2>
                      <Link href={`/p/${item.slug}`}>{product.name}</Link>
                    </h2>
                    <span>{commerce ? nativeLine?.unit_price == null ? "Precio por confirmar" : `${money(nativeLine.unit_price)} por unidad` : product.price === null ? "Precio por confirmar" : `${money(product.price)} por unidad`}</span>
                    <button
                      className="remove-item"
                      disabled={busy || cartLocked}
                      onClick={() => setQuantity(item.slug, 0)}
                    >
                      Eliminar
                    </button>
                  </div>
                  <div className="cart-item-controls">
                    <strong>{commerce ? nativeLine?.total == null ? "Por confirmar" : money(nativeLine.total) : product.price === null ? "Por definir" : money(product.price * item.quantity)}</strong>
                    <QuantityInput name={product.name} value={item.quantity} disabled={busy || cartLocked} commitOnBlur={selection} onChange={(quantity) => setQuantity(item.slug, quantity)} />
                  </div>
                </article>
              );
            })}
            <div className="cart-guidance">
              <Icon name="check" />
              <p>
                ¿Todo listo? Comprueba las medidas y la compatibilidad de cada
                producto antes de continuar.
              </p>
            </div>
          </div>
          <aside className="order-summary">
            <h2>{selection && !commerce ? "Resumen de tu selección" : "Resumen de tu compra"}</h2>
            <div className="summary-row">
              <span>
                Productos ({cart.reduce((n, p) => n + p.quantity, 0)})
              </span>
              <span>{commerce ? priced ? money(commerce.totals.subtotal) : "Por confirmar" : selection ? "Por definir" : money(total)}</span>
            </div>
            <div className="summary-row">
              <span>{selection ? "Envío" : "Envío estimado a Bogotá"}</span>
              <span>{selection ? "Por confirmar" : money(12000)}</span>
            </div>
            {commerce && <div className="summary-row"><span>Impuestos calculados</span><span>{money(commerce.totals.tax_total)}</span></div>}
            <p className="summary-note">
              {commerce ? priced ? "Importes calculados por Medusa. El envío está pendiente de definir." : "Hay referencias sin precio disponible. Retíralas para obtener un total completo." : selection ? "Carrito guardado. Precio y disponibilidad por confirmar." : "Podrás elegir la zona en el siguiente paso."}
            </p>
            <div className="summary-total">
              <span>{commerce ? "Total de productos" : "Total estimado"}</span>
              <strong>{commerce ? priced ? money(commerce.totals.total) : "Por confirmar" : selection ? "Por definir" : money(total + 12000)}</strong>
            </div>
            {selection ? <>
              {!commerce && <a href="#resumen-seleccion" className="button button-dark">Ver resumen <Icon name="arrow" size={20} /></a>}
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
            </> : <Link href="/checkout" className="button button-red">
              Continuar con la compra <Icon name="arrow" size={20} />
            </Link>}
            <p className="demo-note">
              {commerce ? "Carrito guardado. No se ha creado un pedido ni realizado un cobro." : selection ? "No es un pedido ni una reserva; no se realizará ningún cobro." : "Compra simulada. No se realizará ningún cobro."}
            </p>
            {selection && !commerce && <section id="resumen-seleccion" className="thermal-result" aria-label="Resumen de selección">
              <ThermalReceipt mode="selection" items={cart.flatMap(item => {
                const product = displayedProducts.find(p => p.slug === item.slug);
                return product ? [{ slug: item.slug, name: product.name, quantity: item.quantity }] : [];
              })} />
              <button className="button button-dark" onClick={() => window.print()}>Imprimir resumen</button>
            </section>}
          </aside>
        </div>
      )}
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
