import Link from "next/link";
import { notFound } from "next/navigation";
import { usesApprovedCatalog } from "@/lib/approved-catalog";
import { resolveCheckoutMode } from "@/lib/checkout-start";
import { isDemoEnabled } from "@/lib/prototype.mjs";

export const dynamic = "force-dynamic";
export const metadata = {
  title: "Prueba local de pago",
  robots: { index: false, follow: false },
};

export default function CheckoutPreviewPage() {
  if (resolveCheckoutMode(process.env.NODE_ENV, process.env.FERREADY_CHECKOUT_MODE,
    isDemoEnabled(process.env.FERREADY_DEMO), usesApprovedCatalog) !== "preview") notFound();

  return (
    <div className="page-pad information-page">
      <h1>Prueba de pago</h1>
      <p className="information-intro">Prueba local: no se realizó ningún cobro</p>
      <Link href="/carrito" className="button button-dark">Volver al carrito</Link>
    </div>
  );
}
