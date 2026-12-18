import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Regreso de Mercado Pago",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function PaymentReturnLayout({ children }: { children: ReactNode }) {
  return children;
}
