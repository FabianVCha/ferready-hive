import Link from "next/link";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { CartView } from "@/components/ferready/purchase";
import { MerchandiseQuoteSummary } from "@/components/ferready/commerce-views";
import { isDemoEnabled } from "@/lib/prototype.mjs";
import { usesApprovedCatalog } from "@/lib/approved-catalog";
import { cartQuoteConfig } from "@/lib/cart-quote.server";
import { commercialPilot, pilotCartCookie, pilotOwnerCookie, readOwnedPilotCart } from "@/lib/commerce-pilot.server";
import { storefrontCartPath } from "@/lib/commerce-pilot";

export const dynamic = "force-dynamic";
export const metadata = {
  title: "Tu carrito",
  robots: { index: false, follow: false },
};
export default async function CartPage() {
  if (usesApprovedCatalog && !isDemoEnabled(process.env.FERREADY_DEMO)) {
    const pilot = commercialPilot();
    if (!pilot) return <CartView selection commercialQuoteEnabled={Boolean(cartQuoteConfig())} />;

    const jar = await cookies();
    const result = await readOwnedPilotCart(pilot, jar.get(pilotOwnerCookie)?.value, jar.get(pilotCartCookie)?.value);
    const quote = result?.state === "saved" && result.quote?.status === "quoted" ? result.quote : null;
    const changed = result?.state === "changed";
    const manual = result?.conflict === "recovery_required";
    const productPath = `/p/${pilot.product.handle}${result?.quantity ? `?cantidad=${result.quantity}` : ""}`;
    const productNames = new Map([[pilot.product.handle, `${pilot.product.title} · Código ${pilot.product.reference}`]]);

    return <CartView selection commercialReceipt={quote ? { quote, productNames } : { quote: null, unverified: Boolean(result) }} commercialOverview={
      <section className="order-summary commerce-summary confirmed-cart" aria-labelledby="confirmed-cart-title">
        <h2 id="confirmed-cart-title">Productos con precio confirmado</h2>
        {quote ? <>
          <MerchandiseQuoteSummary state={quote} productNames={productNames} embedded />
          <a className="text-link confirmed-cart-action" href={storefrontCartPath}>Verificar precio y disponibilidad</a>
        </> : <p>{manual ? "Estos productos requieren revisión manual. Solicita ayuda antes de volver a prepararlos."
          : changed ? "El precio o la disponibilidad cambió. Vuelve al producto para cotizar la misma cantidad y confirmar el nuevo precio."
            : result ? "No pudimos verificar el precio y la disponibilidad de estos productos."
              : "Todavía no tienes productos con precio confirmado."}</p>}
        {result && !quote && !changed && !manual &&
          <a className="text-link confirmed-cart-action" href={storefrontCartPath}>Verificar precio y disponibilidad</a>}
        {changed && <Link className="text-link confirmed-cart-action" href={productPath}>Volver a cotizar</Link>}
      </section>
    } />;
  }
  if (!isDemoEnabled(process.env.FERREADY_DEMO)) notFound();
  return <CartView />;
}
