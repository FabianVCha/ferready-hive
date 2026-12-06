"use client";

import type { LineIssue } from "../../lib/commerce-quote";

const cop = new Intl.NumberFormat("es-CO", {
  style: "currency",
  currency: "COP",
  currencyDisplay: "code",
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});
export const formatCOP = (minor: number) => cop.format(minor / 100);
export const merchandiseIssues: Record<LineIssue, string> = {
  variant_unavailable: "Esta referencia no está disponible para compra.",
  reference_unavailable: "Esta referencia no está disponible para compra.",
  price_unavailable: "No pudimos confirmar el precio.",
  stock_unavailable: "No hay existencias suficientes para la cantidad solicitada.",
};
