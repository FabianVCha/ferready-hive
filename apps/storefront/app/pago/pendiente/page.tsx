import { PaymentReturnView } from "../return-view";

export default function PaymentPendingPage() {
  return <PaymentReturnView title="Verifica el estado del pago"
    description="Si tu pago quedó pendiente, sigue las instrucciones de Mercado Pago y espera la confirmación antes de intentar pagar de nuevo." />;
}
