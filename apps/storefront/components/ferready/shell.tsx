"use client";

import Link from "next/link";
import Image from "next/image";
import { brandLogo } from "@/lib/storefront-brand.mjs";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { restoreCart, updateCart, type CartItem } from "@/lib/prototype.mjs";
import { products, categories } from "./catalog";
import { selectionResult, type ObjectiveItem } from "@/lib/objectives.mjs";
import { RouteMotion } from "./route-motion";
import { storefront } from "@/data/storefront.mjs";
import type { CSSProperties } from "react";
import { VisualCatalogProvider, type VisualCatalog } from "./catalog-context";
import { parseCommerceCart, overlayPrices, type CommerceCart } from "@/lib/commerce-cart";
import { storefrontCartPath } from "@/lib/commerce-pilot";

export function Icon({ name, size = 22 }: { name: string; size?: number }) {
  const paths: Record<string, React.ReactNode> = {
    search: (
      <>
        <circle cx="10.8" cy="10.8" r="6.8" />
        <path d="m16 16 5 5" />
      </>
    ),
    bag: (
      <>
        <path d="M5 7h14l1 14H4L5 7Z" />
        <path d="M9 8V6a3 3 0 0 1 6 0v2" />
      </>
    ),
    home: <path d="m3 10 9-7 9 7v10H3zM9 20v-7h6v7" />,
    catalog: <path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z" />,
    arrow: (
      <>
        <path d="M4 12h16m-6-6 6 6-6 6" />
      </>
    ),
    diagonal: (
      <>
        <path d="M5 19 19 5M5 5h14v14" />
      </>
    ),
    check: <path d="m5 12 4 4L19 6" />,
    truck: (
      <>
        <path d="M2 5h12v12H2zM14 9h4l4 5v3h-8" />
        <circle cx="6" cy="18" r="2" />
        <circle cx="18" cy="18" r="2" />
      </>
    ),
    menu: <path d="M3 6h18M3 12h18M3 18h18" />,
    close: <path d="m5 5 14 14M19 5 5 19" />,
    minus: <path d="M5 12h14" />,
    plus: <path d="M5 12h14M12 5v14" />,
    shield: (
      <>
        <path d="m12 2 8 3v6c0 6-8 11-8 11S4 17 4 11V5l8-3Z" />
        <path d="m8 11 3 3 5-5" />
      </>
    ),
    pin: (
      <>
        <path d="M19 10c0 5-7 12-7 12S5 15 5 10a7 7 0 1 1 14 0Z" />
        <circle cx="12" cy="9" r="2" />
      </>
    ),
  };
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name] || paths.arrow}
    </svg>
  );
}

type CartContextValue = {
  commerce: CommerceCart | null;
  cart: CartItem[];
  ready: boolean;
  busy: boolean;
  eligibleSlugs: string[];
  error: string;
  retry: () => void;
  saveSelection: (slug: string, quantity: number) => Promise<boolean>;
  setQuantity: (slug: string, quantity: number) => void;
  add: (slug: string, quantity?: number) => boolean;
  addSelection: (items: ObjectiveItem[]) => boolean;
  clear: () => void;
};
const CartContext = createContext<CartContextValue | null>(null);
export function useCart() {
  const value = useContext(CartContext);
  if (!value)
    throw new Error("Demo cart must be used inside the prototype shell.");
  return value;
}

function Brand({ dark = false, showMark = false }: { dark?: boolean; showMark?: boolean }) {
  const logo = brandLogo(storefront, dark);
  return logo ? (
    <span className="template-brand-assets">
      {showMark && storefront.mark && (
        <Image className="template-brand-mark" src={storefront.mark.src} width={storefront.mark.width} height={storefront.mark.height} alt="" aria-hidden="true" loading="eager" unoptimized />
      )}
      <Image className="template-logo" src={logo.src} width={logo.width} height={logo.height} alt={storefront.brandName} loading="eager" unoptimized />
    </span>
  ) : <span className="template-wordmark">{storefront.brandName}</span>;
}

export function DemoShell({ children, informational = false, approvedCategories = [], visualCatalog, pilotProductSlug }: {
  children: React.ReactNode; informational?: boolean; approvedCategories?: { handle: string; name: string }[];
  visualCatalog?: VisualCatalog; pilotProductSlug?: string;
}) {
  const [commerce, setCommerce] = useState<CommerceCart | null>(null);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [eligibleSlugs, setEligibleSlugs] = useState<string[]>([]);
  const [cartError, setCartError] = useState<{ message: string; operation: "load" | "save" } | null>(null);
  const saving = useRef(false);
  const loading = useRef(false);
  const requestVersion = useRef(0);
  const [toast, setToast] = useState("");
  const [menu, setMenu] = useState(false);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const menuNav = useRef<HTMLElement>(null);
  const header = useRef<HTMLElement>(null);
  useEffect(() => {
    const element = header.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      menuNav.current?.style.setProperty("--fr-header-height", `${entry.target.getBoundingClientRect().height}px`);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const cartRef = useRef(cart);
  cartRef.current = cart;
  useEffect(() => {
    if (!menu) return;
    const escape = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== "Escape") return;
      setMenu(false);
      menuTrigger.current?.focus();
    };
    const outside = (event: Event) => {
      if (event.target instanceof Node && !menuNav.current?.contains(event.target) && !menuTrigger.current?.contains(event.target)) {
        setMenu(false);
      }
    };
    document.addEventListener("keydown", escape);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("keydown", escape);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [menu]);
  const path = usePathname();
  const paymentReturn = /^\/pago\/(exito|error|pendiente)\/?$/.test(path);
  const pilotRoute = Boolean(pilotProductSlug && path === `/p/${pilotProductSlug}`);
  const skipsSelection = paymentReturn || pilotRoute;
  const localCommerce = !skipsSelection && !pilotProductSlug ? commerce : null;
  const projectHome = informational && path === "/";
  const browsingCatalog = path === "/catalogo" || path.startsWith("/c/");
  const catalogCurrent = path === "/catalogo" ? "page" : browsingCatalog || path.startsWith("/p/") ? "location" : undefined;
  const cartCurrent = path === storefrontCartPath ? "page" : path === "/checkout" ? "location" : undefined;
  const cartCount = pilotProductSlug || paymentReturn ? 0 : cart.reduce((total, product) => total + product.quantity, 0);
  const error = skipsSelection ? "" : cartError?.message ?? "";
  useEffect(() => {
    // Even a read can create a saved-selection session; neither route needs one.
    if (skipsSelection) return;
    if (informational) {
      const refresh = () => { void loadSelection(); };
      refresh();
      window.addEventListener("focus", refresh);
      const channel = new BroadcastChannel("ferready-selection");
      channel.onmessage = refresh;
      return () => { window.removeEventListener("focus", refresh); channel.close(); };
    }
    try {
      setCart(
        restoreCart(localStorage.getItem("ferready-demo-cart-v1"), products),
      );
    } catch {
      /* Private mode may disable browser storage. */
    }
    setReady(true);
  }, [informational, skipsSelection]);
  async function loadSelection() {
    if (saving.current || loading.current) return;
    loading.current = true;
    const version = requestVersion.current;
    try {
      const response = await fetch("/api/selection-cart", { cache: "no-store" });
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (version !== requestVersion.current) return;
      setCommerce(parseCommerceCart(data, visualCatalog?.products.map(({ slug }) => slug) ?? []));
      setCart(data.items);
      setEligibleSlugs(data.eligible_slugs ?? []);
      setCartError(null);
    } catch {
      if (version !== requestVersion.current) return;
      setEligibleSlugs([]);
      setCartError({ message: "No pudimos cargar el carrito. Intenta de nuevo.", operation: "load" });
    }
    finally { loading.current = false; setReady(true); }
  }
  async function saveSelection(slug: string, quantity: number) {
    if (saving.current) return false;
    saving.current = true;
    requestVersion.current += 1;
    setBusy(true);
    setCartError(null);
    try {
      const response = await fetch("/api/selection-cart", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug, quantity }),
      });
      if (!response.ok) throw new Error();
      const data = await response.json();
      const native = parseCommerceCart(data, visualCatalog?.products.map(({ slug }) => slug) ?? []);
      setCommerce(native);
      setCart(data.items);
      setEligibleSlugs(data.eligible_slugs ?? []);
      setToast(quantity > 0 ? native ? "Carrito actualizado." : "Carrito guardado. Precio y disponibilidad por confirmar." : "Producto eliminado del carrito.");
      const channel = new BroadcastChannel("ferready-selection");
      channel.postMessage("updated");
      channel.close();
      return true;
    } catch {
      setCartError({ message: "No pudimos guardar el carrito. Intenta de nuevo.", operation: "save" });
      setEligibleSlugs([]);
      return false;
    } finally { saving.current = false; setBusy(false); }
  }
  useEffect(() => {
    if (paymentReturn) return;
    if (ready && !informational) {
      try {
        localStorage.setItem("ferready-demo-cart-v1", JSON.stringify(cart));
      } catch {
        /* The in-memory cart remains usable. */
      }
    }
  }, [cart, ready, informational, paymentReturn]);
  useEffect(() => {
    setMenu(false);
  }, [path]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(""), 12000);
    return () => clearTimeout(timer);
  }, [toast]);
  const setQuantity = (slug: string, quantity: number) => {
    if (informational) { void saveSelection(slug, quantity); return; }
    setCart((current) => updateCart(current, slug, quantity, products));
  };
  const add = (slug: string, quantity = 1) => {
    if (!ready || informational) return false;
    return addSelection([{ slug, quantity }]);
  };
  const addSelection = (items: ObjectiveItem[]) => {
    if (!ready || informational) return false;
    const result = selectionResult(cartRef.current, items, products);
    cartRef.current = result.cart;
    setCart(result.cart);
    setToast(result.message);
    return result.added > 0;
  };
  return (
    <CartContext.Provider
      value={{ commerce, cart, ready, busy, eligibleSlugs, error, retry: () => { void loadSelection(); }, saveSelection, setQuantity, add, addSelection, clear: () => { if (!informational) setCart([]); } }}
    >
      <div className="ferready campaign-theme neutral-template" style={Object.fromEntries(Object.entries(storefront.tokens).map(([key, value]) => [`--template-${key}`, value])) as CSSProperties}>
        <a className="skip-link" href="#contenido">
          Ir al contenido
        </a>
        <div className="announcement">
          <span>
             <Icon name="truck" size={17} /> {localCommerce ? "Carrito local · pago pendiente de conexión" : informational ? "Catálogo informativo · sin compra en línea" : "Tienda de demostración."}
          </span>
          <span>
            Bogotá y alrededores <Icon name="pin" size={15} />
          </span>
        </div>
        <header ref={header} className="fr-header">
          <Link href="/" className="fr-brand" aria-label={`${storefront.brandName}, inicio`}>
            <Brand showMark />
          </Link>
          <form action="/catalogo" className="header-search" role="search" aria-label="Catálogo">
            <input
              type="search"
              name="q"
              placeholder="Nombre, código o modelo"
              aria-label="Buscar productos"
            />
            <button type="submit">
              <Icon name="search" size={18} /> Buscar
            </button>
          </form>
          <nav className="primary-navigation" aria-label="Navegación principal">
            <Link href="/" aria-current={path === "/" ? "page" : undefined}><Icon name="home" size={18} /> Inicio</Link>
            <Link href="/catalogo" aria-current={catalogCurrent}><Icon name="catalog" size={18} /> Catálogo</Link>
            <Link href={storefrontCartPath} prefetch={pilotProductSlug ? false : undefined} className="cart-link" aria-current={cartCurrent}
              aria-label={informational && error && !pilotProductSlug ? "Carrito no disponible" : !pilotProductSlug && !paymentReturn ? `Carrito, ${cartCount} productos` : undefined}>
              <Icon name="bag" size={18} /> Carrito
              {ready && !error && cartCount > 0 && <span className="cart-count" aria-hidden="true">{cartCount}</span>}
            </Link>
            <button
              ref={menuTrigger}
              type="button"
              aria-controls="category-navigation"
              className="mobile-menu icon-button"
              onClick={() => setMenu(!menu)}
              aria-expanded={menu}
            >
              <Icon name={menu ? "close" : "menu"} size={18} /> Menú
            </button>
          </nav>
        </header>
        <nav
          id="category-navigation"
          ref={menuNav}
          onClick={(event) => {
            if (!(event.target instanceof Element) || !event.target.closest("a")) return;
            if (menu) menuTrigger.current?.focus();
            setMenu(false);
          }}
          className={`category-nav ${informational ? "approved-navigation" : ""} ${informational && browsingCatalog ? "catalog-category-navigation" : ""} ${menu ? "is-open" : ""}`}
          aria-label={projectHome ? "Secciones de Inicio" : "Categorías de productos"}
        >
          {projectHome ? <><Link href="/#empresa">La empresa</Link><Link href="/#cobertura">Cobertura</Link></> : informational ? approvedCategories.map((c) => (
            <Link key={c.handle} href={`/c/${c.handle}`} aria-current={path === `/c/${c.handle}` ? "page" : undefined}>{c.name}</Link>
          )) : categories.map((c) => (
            <Link key={c.slug} href={`/c/${c.slug}`} aria-current={path === `/c/${c.slug}` ? "page" : undefined}>
              {c.short}
            </Link>
          ))}
          {(!informational || !browsingCatalog) && <Link href="/#por-tarea" className="task-nav">
            {projectHome ? "¿Qué vas a hacer?" : informational ? "Explorar por categoría" : "Explorar por objetivo"} <Icon name="arrow" size={15} />
          </Link>}
        </nav>
        <main id="contenido" className="fr-main" tabIndex={-1}>
          {informational && cartError && !projectHome && (!browsingCatalog || cartError.operation === "save") && !skipsSelection && <div className="page-pad selection-error" role="alert"><p>{error}</p><button className="text-link" style={{ minHeight: 44, paddingBlock: 8 }} onClick={() => { void loadSelection(); }}>Reintentar conexión</button></div>}
          <RouteMotion>{visualCatalog ? <VisualCatalogProvider catalog={localCommerce ? { ...visualCatalog, commerce: true, products: overlayPrices(visualCatalog.products, localCommerce.prices) } : visualCatalog}>{children}</VisualCatalogProvider> : children}</RouteMotion>
        </main>
        <footer className="fr-footer">
          <div className="footer-top">
            <div>
              <Brand dark />
              <p>
                {informational ? "Herramientas Truper." : "Tu contenido."}
                <br />
                {informational ? "Referencias y fichas técnicas." : "Tu espacio."}
              </p>
            </div>
            <div>
              <h2>Explora tu tienda.</h2>
              <Link href="/">Inicio <Icon name="arrow" /></Link>
              <Link href="/catalogo">
                Catálogo <Icon name="arrow" />
              </Link>
              <Link href="/#por-tarea">
                {informational ? "Explora por categoría" : "Encuentra por objetivo"} <Icon name="arrow" />
              </Link>
              {!informational && <Link href="/informacion">
                Envíos y preguntas frecuentes <Icon name="arrow" />
              </Link>}
            </div>
            <div className="footer-location">
              <Icon name="pin" size={26} />
              <p>
                {informational ? projectHome ? "Catálogo de herramientas y accesorios." : "Catálogo aprobado." : "Plantilla de demostración."}
                <br />{informational ? projectHome ? "Selección sin pago en línea." : "Sin compra en línea." : "Personaliza tu información."}
              </p>
              <span>{localCommerce ? "Precios en pesos colombianos · entorno local." : informational ? "Precio y disponibilidad por confirmar." : "Precios en pesos colombianos."}</span>
            </div>
          </div>
          <div className="footer-bottom">
            <span>© {new Date().getFullYear()} {storefront.brandName}.</span>
            <span>
              {informational ? projectHome ? "Precios y disponibilidad por confirmar." : "Referencias aprobadas · condiciones comerciales por confirmar." : "Prototipo privado · imágenes y condiciones comerciales de demostración."}
            </span>
            {!informational && <Link href="/informacion#demo">Acerca de esta demo</Link>}
          </div>
        </footer>
        <div className="toast" role="status" aria-live="polite">
          {toast && (
            <>
              <Icon name="check" size={18} /> {toast}{" "}
              <Link href="/carrito">Ver carrito</Link>
              <button
                className="icon-button"
                aria-label="Cerrar aviso"
                onClick={() => setToast("")}
              >
                <Icon name="close" size={16} />
              </button>
            </>
          )}
        </div>
      </div>
    </CartContext.Provider>
  );
}
