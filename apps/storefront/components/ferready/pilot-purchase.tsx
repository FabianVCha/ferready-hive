"use client";

import { useEffect, useId, useRef, useState } from "react";
import { parsePendingPilotAttempt, parsePilotQuantity, pilotCartAPI, storefrontCartPath,
  type PendingPilotAttempt, type PilotCartReply } from "@/lib/commerce-pilot";
import { formatCOP, merchandiseIssues } from "./commerce-views";
import { Icon } from "./shell";

const pendingKey = "ferready-pilot-attempt";

export function PilotPurchase({ initialQuantity = 1, reconfirmPrice = false }: { initialQuantity?: number; reconfirmPrice?: boolean }) {
  const [input, setInput] = useState(String(initialQuantity));
  const [attempt, setAttempt] = useState(0);
  const [reply, setReply] = useState<PilotCartReply>();
  const [reconfirm, setReconfirm] = useState(reconfirmPrice);
  const [pending, setPending] = useState<PendingPilotAttempt | null>(null);
  const [saving, setSaving] = useState(false);
  const lock = useRef(false);
  const inputId = useId();
  const quantity = parsePilotQuantity(input);
  const quote = reply?.quote;
  const line = quote?.status === "quoted" && quote.items[0]?.quantity === quantity ? quote.items[0] : undefined;
  const saved = reply?.guestCart === "saved";
  const changed = reply?.guestCart === "changed";
  const canPrepare = Boolean((pending && !pending.manual) || (!pending && line && reply?.revision && !saved && !changed));

  useEffect(() => {
    try {
      const previous = parsePendingPilotAttempt(sessionStorage.getItem(pendingKey));
      if (previous) {
        setInput(String(previous.quantity));
        setPending(previous);
      }
    } catch { /* In-memory recovery still works when storage is blocked. */ }
  }, []);

  function rememberAttempt(value: PendingPilotAttempt | null) {
    setPending(value);
    try {
      if (value) sessionStorage.setItem(pendingKey, JSON.stringify(value));
      else sessionStorage.removeItem(pendingKey);
    } catch { /* In-memory recovery still works when storage is blocked. */ }
  }

  useEffect(() => {
    if (!quantity || pending || reply) return;
    const controller = new AbortController();
    const update = (data: PilotCartReply) => {
      if (!controller.signal.aborted) setReply(data);
    };
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(`${pilotCartAPI}?quantity=${quantity}`, {
          cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(7_000)]),
        });
        if (![200, 409, 503].includes(response.status)) throw new Error("Quote unavailable");
        update(await response.json() as PilotCartReply);
      } catch {
        update({ quote: { status: "unavailable" } });
      }
    }, 180);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [quantity, attempt, pending, reply]);

  async function prepare() {
    if (lock.current || !canPrepare || !quantity) return;
    const revision = pending?.revision ?? reply?.revision;
    if (!revision) return;
    const operation = pending ?? { quantity, revision };
    lock.current = true;
    setSaving(true);
    rememberAttempt(operation);
    try {
      const response = await fetch(`${pilotCartAPI}?quantity=${quantity}`, {
        method: "POST", cache: "no-store", signal: AbortSignal.timeout(14_000),
        headers: { "If-Match": `"${revision}"` },
      });
      if (response.status === 401) {
        rememberAttempt({ ...operation, manual: true });
        return;
      }
      if (![200, 409, 412, 503].includes(response.status)) throw new Error("Cart unavailable");
      const result = await response.json() as PilotCartReply;
      if (result.recovery === "manual" || (pending && response.status === 412)) {
        rememberAttempt({ ...operation, manual: true });
        setReply(undefined);
      } else if (result.reconfirm || response.status === 412 || result.guestCart === "changed") {
        rememberAttempt(null);
        setReconfirm(true);
        setReply(result.quote ? result : { ...result, quote: { status: "unavailable" } });
      } else if (result.guestCart === "saved" && result.revision === revision) {
        rememberAttempt(null);
        setReply(result);
      } else if (!pending && result.quote?.status === "line_unavailable") {
        rememberAttempt(null);
        setReply(result);
      }
    } catch {
      // Neither the network nor a timeout can tell us whether the write ran.
      // Keep the original confirmation, including across reload, for checks.
    } finally {
      lock.current = false;
      setSaving(false);
    }
  }

  const notice = pending?.manual ? "Este intento necesita revisión manual. No vuelvas a enviarlo. Puedes consultar lo que ya está confirmado en tu carrito."
    : pending ? "El guardado aún no se confirma. Espera un momento y verifica el mismo intento."
    : !quantity ? "Ingresa una cantidad entre 1 y 100."
    : !reply ? "Consultando precio y disponibilidad…"
      : quote?.status === "line_unavailable" ? merchandiseIssues[quote.issue]
        : reconfirm && !saved ? line && !changed
          ? "Revisa y confirma el precio que se muestra para preparar el carrito."
          : "La cotización cambió. Vuelve a consultar el precio para confirmarlo."
          : saved ? "Carrito preparado. Aún no es un pedido."
            : line ? `${quantity} ${quantity === 1 ? "unidad validada" : "unidades validadas"} al consultar.`
              : "No pudimos confirmar el precio y la disponibilidad.";

  return (
    <section className="pilot-purchase" aria-label="Precio y disponibilidad para el carrito">
      {line && <p className="detail-price">
        {formatCOP(line.unitAmountMinor)} <small>por unidad {line.taxInclusive ? "· con impuestos" : "· sin impuestos"}</small>
      </p>}
      <div className="pilot-quantity">
        <label htmlFor={inputId}>Cantidad</label>
        <input id={inputId} type="number" inputMode="numeric" min={1} max={100} step={1} value={input}
          aria-invalid={!quantity || undefined} aria-describedby={`${inputId}-status`} readOnly={saving || Boolean(pending)} onChange={event => {
            setInput(event.target.value);
            setReply(undefined);
          }} />
      </div>
      <p id={`${inputId}-status`} role="status">{notice}</p>
      <div className="pilot-actions">
        {!pending?.manual && <button type="button" className="button button-red" aria-disabled={!canPrepare || saving}
          onClick={() => { void prepare(); }}>
          <Icon name="bag" size={18} />
          {saving ? "Verificando carrito…" : pending ? "Verificar el mismo intento" : saved ? "Carrito preparado"
            : reconfirm && line && !changed ? "Confirmar precio y preparar carrito" : "Preparar carrito"}
        </button>}
        {!pending && reply && (quote?.status === "unavailable" || changed) &&
          <button type="button" className="text-link" onClick={() => { setReply(undefined); setAttempt(value => value + 1); }}>
            Volver a consultar
          </button>}
        {saved && <a className="text-link" href={storefrontCartPath}>Ver carrito <Icon name="arrow" size={18} /></a>}
        {pending?.manual && <a className="text-link" href={storefrontCartPath}>Revisar carrito <Icon name="arrow" size={18} /></a>}
      </div>
      <p className="summary-note">Preparar el carrito no reserva productos ni realiza cobros.</p>
    </section>
  );
}
