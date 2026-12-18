import { PaymentReturnView } from "../return-view";

export default function PaymentFailurePage() {
  return <PaymentReturnView title="Pago sin confirmar"
    description="Si cancelaste el pago o viste un error, confirma en Mercado Pago que no se haya hecho un cobro antes de volver a intentar." />;
}
