import { useEffect, useRef, useState } from "react";
import { checkoutEmailPattern, checkoutPostalPattern, contactLimits, parseCheckoutContact, requiredAddressFields, type CheckoutContact } from "@/lib/checkout-contact";
import { CHECKOUT_START_ERROR, CHECKOUT_START_PATH, type CheckoutState } from "@/lib/checkout-start";
import "./checkout-contact-form.css";

const addressRows = [
  [{ name: "state", label: "Departamento", autoComplete: "shipping address-level1" },
   { name: "city", label: "Ciudad o municipio", autoComplete: "shipping address-level2" }],
  [{ name: "street_name", label: "Calle, carrera o vía", autoComplete: "off", hint: "Ej.: Calle 10" },
   { name: "street_number", label: "Número de la dirección", autoComplete: "off", hint: "Ej.: 12-34" }],
  [{ name: "neighborhood", label: "Barrio", autoComplete: "shipping address-level3" },
   { name: "zip_code", label: "Código postal", autoComplete: "shipping postal-code", hint: "6 dígitos" }],
  [{ name: "complement", label: "Complemento", autoComplete: "shipping address-line2", hint: "Ej.: apartamento o interior" }],
] as const satisfies readonly (readonly {
  name: Exclude<keyof typeof contactLimits, "email">; label: string; autoComplete: string; hint?: string;
}[])[];

function readForm(form: HTMLFormElement) {
  const values = new FormData(form);
  const address = Object.fromEntries(addressRows.flat().map(({ name }) => [name, values.get(name)] as const)
    .filter(([name, value]) => requiredAddressFields.some(field => field === name) ||
      (typeof value === "string" && value.trim() !== "")));
  return parseCheckoutContact({ email: values.get("email"), address });
}

export function CheckoutContactForm({ id, allowed, state, onSubmit, onEdit }: {
  id: string; allowed: boolean; state: CheckoutState;
  onSubmit: (contact: CheckoutContact) => void; onEdit: () => void;
}) {
  const email = useRef<HTMLInputElement>(null);
  const status = useRef<HTMLParagraphElement>(null);
  const [valid, setValid] = useState(false);
  const [invalidSubmit, setInvalidSubmit] = useState(false);
  const paying = state === "pending";

  useEffect(() => { email.current?.focus(); }, []);
  useEffect(() => {
    if (paying || state === "error" || invalidSubmit) status.current?.focus();
  }, [paying, state, invalidSubmit]);

  const syncValidity = (form: HTMLFormElement) => setValid(form.matches(":valid") && !!readForm(form));

  return (
    <form id={id} method="post" action={CHECKOUT_START_PATH} className="checkout-contact" aria-labelledby={`${id}-title`}
      onFocus={event => { if (!paying) syncValidity(event.currentTarget); }}
      onChange={event => {
        syncValidity(event.currentTarget);
        setInvalidSubmit(false);
        onEdit();
      }}
      onSubmit={event => {
        event.preventDefault();
        if (!allowed || paying) return;
        const contact = readForm(event.currentTarget);
        if (contact) onSubmit(contact);
        else { setValid(false); setInvalidSubmit(true); }
      }}>
      <h3 id={`${id}-title`}>Datos de contacto y envío</h3>
      <p className="checkout-contact-note">Solo el correo, el departamento y la ciudad son obligatorios.</p>
      <div className="checkout-contact-field">
        <label htmlFor={`${id}-email`}>Correo electrónico</label>
        <input id={`${id}-email`} ref={email} name="email" type="email" autoComplete="email" required disabled={paying}
          maxLength={contactLimits.email} pattern={checkoutEmailPattern} aria-describedby={`${id}-email-hint`} />
        <small id={`${id}-email-hint`}>Ej.: nombre@ejemplo.com</small>
      </div>
      <fieldset className="checkout-contact-address" disabled={paying}>
        <legend>Dirección en Colombia</legend>
        {addressRows.map(row => <div key={row[0].name} className="checkout-contact-row">
          {row.map(field => {
            const fieldId = `${id}-${field.name}`;
            const postal = field.name === "zip_code";
            const required = requiredAddressFields.some(name => name === field.name);
            const hint = "hint" in field ? field.hint : undefined;
            return <div key={field.name} className="checkout-contact-field">
              <label htmlFor={fieldId}>{field.label}{required ? "" : " (opcional)"}</label>
              <input id={fieldId} name={field.name} autoComplete={field.autoComplete} required={required}
                maxLength={contactLimits[field.name]} inputMode={postal ? "numeric" : undefined}
                pattern={postal ? checkoutPostalPattern : required ? String.raw`.*\S.*` : undefined}
                aria-describedby={hint ? `${fieldId}-hint` : undefined} />
              {hint && <small id={`${fieldId}-hint`}>{hint}</small>}
            </div>;
          })}
        </div>)}
      </fieldset>
      <button type="submit" className="button button-red" disabled={!allowed || !valid || paying}>Continuar a Mercado Pago</button>
      {state === "error" || invalidSubmit ? (
        <p ref={status} role="alert" tabIndex={-1}>{invalidSubmit ? "Revisa el formato de los datos antes de continuar." : CHECKOUT_START_ERROR}</p>
      ) : (
        <p ref={status} role="status" tabIndex={-1}>
          {paying ? "Iniciando el pago…" : !allowed ? "El carrito aún no está listo para el pago." : ""}
        </p>
      )}
    </form>
  );
}
