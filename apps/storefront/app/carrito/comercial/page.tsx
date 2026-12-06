import Link from "next/link";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { MerchandiseQuoteSummary } from "@/components/ferready/commerce-views";
import { commercialPilot, pilotCartCookie, pilotOwnerCookie, readOwnedPilotCart } from "@/lib/commerce-pilot.server";
import { pilotCartPath } from "@/lib/commerce-pilot";

export const dynamic = "force-dynamic";
export const metadata = { title: "Carrito comercial", robots: { index: false, follow: false } };

export default async function CommercialCartPage() {
  const pilot = commercialPilot();
  if (!pilot) notFound();
  const jar = await cookies();
  const result = await readOwnedPilotCart(pilot, jar.get(pilotOwnerCookie)?.value, jar.get(pilotCartCookie)?.value);
  const quote = result?.state === "saved" && result.quote?.status === "quoted" ? result.quote : null;
  const productPath = `/p/${pilot.product.handle}${result?.quantity ? `?cantidad=${result.quantity}` : ""}`;
  return (
    <div className="page-pad purchase-page pilot-cart-page">
      <div className="breadcrumb"><Link href="/">Inicio</Link><span>/</span><span>Carrito comercial</span></div>
      <h1>Carrito comercial</h1>
      <p>Este carrito está separado de tu selección guardada. Todavía no puedes pagar ni generar un pedido.</p>
      {quote ? (
        <section className="order-summary commerce-summary" aria-label="Resumen del carrito comercial">
          <h2>Productos del carrito</h2>
          <MerchandiseQuoteSummary state={quote} productNames={new Map([[pilot.product.handle, pilot.product.title]])} embedded />
          <a className="text-link pilot-cart-action" href={pilotCartPath}>Volver a verificar carrito</a>
        </section>
      ) : (
        <div className="order-summary" role="status">
          <h2>{result ? "Carrito por verificar" : "Tu carrito comercial está vacío"}</h2>
          {result && <p>{result.conflict === "recovery_required"
            ? "Este carrito requiere revisión manual. Solicita ayuda antes de preparar otro."
            : result.state === "changed"
            ? "El carrito ya no coincide con el precio o la disponibilidad. Vuelve a cotizar la misma cantidad y confirma el precio para preparar otro."
            : "No pudimos confirmar tu carrito. Vuelve a verificar o consulta el producto."}</p>}
          {result && result.conflict !== "recovery_required" &&
            <a className="text-link pilot-cart-action" href={pilotCartPath}>Volver a verificar carrito</a>}
        </div>
      )}
      <div className="pilot-cart-links">
        <Link className="button button-dark" href={productPath}>{result?.state === "changed" ? "Volver a cotizar" : "Volver al producto"}</Link>
        <Link className="text-link pilot-cart-action" href="/carrito">Ver selección guardada</Link>
      </div>
    </div>
  );
}
