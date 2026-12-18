import Link from "next/link";

export function PaymentReturnView({ title, description }: { title: string; description: string }) {
  return (
    <section className="page-pad purchase-page" aria-labelledby="payment-return-title">
      <div className="section-heading">
        <div>
          <h1 id="payment-return-title">{title}</h1>
          <p>{description}</p>
        </div>
      </div>
      <Link href="/carrito" prefetch={false} className="button button-red">Volver al carrito</Link>
    </section>
  );
}
