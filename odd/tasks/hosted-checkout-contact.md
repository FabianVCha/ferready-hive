# Collect contact and shipping details before hosted checkout
Branch `feat/payment-gateway`; `ask-on-risk` → `feature-branch-chain`. Tests: Medusa Jest/typecheck; storefront Node tests, lint/build; isolated provider fixture. Never issue a live order.

## Specs
- S1: "quiero que implementes el formulario ya que necesiotamos el correo para crear la order en la api de mercado pago y luego prepares con la infromacion la peticion que realizamos a la order api pero esta ves con la infromacion extra aver si arreglamos el problema de el error 400". Require contact and delivery details before dispatch. Keep the hosted redirect; send `payer.email` and `payer.address` in the documented shape, and encode request amounts as integer COP strings. Use fixtures for verification; do not infer that the observed live 400 is resolved.
- S2: "pidamosle al usuario la ubicacion en un form para asegurarnos de tener eso en el checkout ademas de que deja anotado nos sirve para los envios depues"; "en el formulario de direccion hagamos todo opcional, solo obligatorio departamento y ciudad por ahora deja el todo de que se peuda cambiar en caso de que para los envios si necesitemos toda la direccion". Persist Colombian location on the owned Medusa cart; require only department and city within the address, and keep all other address fields optional but validated if supplied. Leave a TODO to revisit this before requiring a complete delivery address. Do not add delivery charges or leak personal data.
- S3: "en la cracion de la order api debemos especificar que abra un maximo de 1 cuota el pago es completo siempre:" Apply the exact provider configuration shown in L9 to hosted Orders without changing amount, mode, or old attempt state.
- S4: "agreguemos las urls de retorno a ferready:" Use `config.online` from L11 on new hosted orders and serve all three return routes. L14 replaces the fixed fallback: require the server's `STOREFRONT_ORIGIN`, loaded from the local checkout overlay when set. No hardcoded return origin. Preserve the one-installment setting. Returning to any route is informational, not proof of payment.

## Tasks
- T1 [S1,S2] inline backend/storefront work and locality-only follow-up verified offline; `3313e2a`. Risk: items 2, 3, 4 (personal data, start contract, durable attempts and locking).
- T2 [S3] inline, single-installment wire setting and retry compatibility verified offline; `3313e2a`. Risk: items 3, 4 (hosted request contract and retry identity).
- T3 [S4] inline; return pages `a4b82b2`, configured origin and v4 retries `3313e2a`, all verified offline. Risk: items 2, 3 (trusted redirect destinations and configuration contract).

## Log
- L1: "quiero que implementes el formulario ya que necesiotamos el correo para crear la order en la api de mercado pago y luego prepares con la infromacion la peticion que realizamos a la order api pero esta ves con la infromacion extra aver si arreglamos el problema de el error 400".
- L2: Existing hosted API accepts only an empty checkout POST; application previously omitted email. Keep the same provider contract and send only the documented payer email, not the Checkout API automatic payload. Frozen POST JSON: `{email,address:{state,city,street_name,street_number,neighborhood,zip_code,complement?}}`; GET and successful response unchanged. Reject missing or extra fields. Require same-origin and existing session, store contact and native shipping address while locked before provider transport, and never rotate an existing unresolved idempotency key blindly. Tests use synthetic data; no restarts against active checkout, payment, credentials, Postman upload, or deploy.
- L3: Supersedes L2's email-only assumption: the [Colombian Checkout Pro API reference](https://www.mercadopago.com.co/developers/es/reference/online-payments/checkout-pro/create-order/post) documents the exact requested `payer.address` fields and requires integer `total_amount` on input even though responses may carry decimals. The sample also uses integer string `unit_price`. Keep frontend request shape, hosted mode, and presence of previous attempt protection. A legacy cart with an incompatible reserved attempt must not be resent with a different request body under the old identifier or silently re-keyed.
- L4: Focused provider RED reproduced decimal outbound amounts and missing address; GREEN 16/16. Storefront RED 7 failures; GREEN 12/12. Backend parser RED 2 failures (syntactic and oversized errors), corrected with a checkout-only 4 KiB limit and sanitized parser responses; focused backend/provider 66/66 and targeted parser 2/2, typecheck passed. Used a credential-free scratch tree for Jest rather than loading the user's dotenv.
- L5: Independent isolated verification: backend Jest 111/111 in 8 suites plus typecheck; storefront 70 passed, 2 expected media skips, lint and build passed. Full synthetic seam normalized contact and omitted blank complement, saved the owned cart before one integer-format provider POST, accepted a decimal-format provider response, and preserved one UUID across retry. Malformed/oversized requests returned generic errors, and incompatible legacy attempts returned 409 without writes or provider dispatch. No visual keyboard/mobile check, actual DB or live provider; live 400 remains unconfirmed.
- L6: Scoped native assessment before the final type-only test adjustment was medium / `under_budget`, review not due, with 1,044 changed lines including earlier uncommitted diagnostics. Await `feature-branch-chain` or `stacked-to-main` before the next work-unit commit. Rollback storefront form/request and backend contact/parser/provider projection as a matched set while preserving unrelated edits and earlier diagnostics. No commits, push, deployment or payments initiated.
- L7: "en el formulario de direccion hagamos todo opcional, solo obligatorio departamento y ciudad por ahora deja el todo de que se peuda cambiar en caso de que para los envios si necesitemos toda la direccion". Overrides L2's required address fields. Email remains required separately. Omit missing optional fields from Medusa/provider writes instead of inventing values; preserve checks for any fields that are sent.
- L8: Locality-only RED was 400 in both storefront and Medusa. Final focused GREEN: backend 67/67 and storefront 13/13; full backend 112/112 with typecheck, storefront 71 passed and 2 optional media skips with lint/build. Independent mocked seam accepted locality-only, partial and full addresses (one provider POST each); 22 generic 400 responses rejected 11 invalid cases across both boundaries without writes or dispatch. Optional fields stay absent, and the TODO is next to the backend address schema. Scoped assessment medium / `under_budget`, review not due; cumulative checkout diff 1,093 lines before this log update. No live provider or visual/mobile check, commit, push or deployment.
- L9: "en la cracion de la order api debemos especificar que abra un maximo de 1 cuota el pago es completo siempre:"

  ```text
  "config": {
    "payment_method": {
      "max_installments": 1
    }
  }
  ```

  Keep the hosted redirect and integer COP amounts. Freeze v3 so a reserved or cached v2 attempt is not reused with a different installment policy.
- L10: Focused RED had three expected failures (missing wire config and both old v2 cases); final GREEN 69/69 focused, 114/114 full backend and typecheck. Verified independently: four targeted Jest cases and the synthetic probe, including no old URL or write for cached or reserved v2, and equal wire bytes and UUID after a lost v3 response. Headerless availability was intentionally enabled before S3 by the prior removal of the mode header; S3 does not change the pre-S3 GET behavior. Scoped native assessment medium / `under_budget` before the final assertion update. No live provider, commit, push, or deployment.
- L11: User example (the existing Medusa amount and one-installment rules still apply):

  ```text
  agreguemos las urls de retorno a ferready:
  {
    "type": "online",
    "processing_mode": "manual",
    "total_amount": "10000.00",
    "external_reference": "orden_herramienta_001",
    "payer": {
      "email": "comprador_prueba@example.com"
    },
    "items": [
      {
        "title": "Taladro inalámbrico",
        "unit_price": "10000.00",
        "quantity": 1
      }
    ],
    "config": {
      "online": {
        "success_url": "https://tu-dominio.com/pago/exito",
        "failure_url": "https://tu-dominio.com/pago/error",
        "pending_url": "https://tu-dominio.com/pago/pendiente",
        "auto_return": "approved"
      }
    }
  }
  ```
- L12: The [Colombian Orders guide](https://www.mercadopago.com.co/developers/es/docs/checkout-pro-orders/web-integration/configure-back-urls) confirms `config.online`. Default local origin is `http://localhost:8000`; the operator can set the same trusted `STOREFRONT_ORIGIN` for both launches. The v4 fingerprint covers the normalized origin. Return routes are informational; the signed confirmation and Medusa order completion in `odd/tasks/mercadopago-local.md` remain separate.
- L13: RED: three expected failures for the missing wire field and incompatible v3 attempts. Final GREEN: backend focused 75/75, full 120/120 and typecheck; storefront 74 passed, two optional media skips, lint and build passed. Independent checks: eight focused backend tests and a synthetic wire/retry probe; all three routes rendered at desktop and mobile viewport sizes. The first browser probe found that the shared shell created an anonymous cart cookie; the final probe passed all three returns with zero cart API calls and all three cart links loaded the cart only after the click. Scoped native assessment medium / `under_budget`; review not due. No physical mobile, live provider, commit, push or deployment. Mercado Pago acceptance of loopback return URLs remains unverified.
- L14 (2026-12-18): `las redirecciones no deben tener "http://localhost:8000 " debemos tener una variable de entorno que defina el valor de la url ya sea local host en local o sea https://ferready.odelza.com/`. Supersedes L12's default only. Missing or invalid origin disables checkout, not the local catalog. Keep v4 because identical configured origins still produce the exact same bytes.
- L15: RED: two launcher cases dropped the active overlay origin and one backend case accepted a missing origin. GREEN: launcher 6/6, focused backend 77/77, full 122/122 and typecheck. Independent 2/2 launcher and 16/16 backend plus a synthetic launcher-to-wire probe: loopback and public HTTPS generated the exact three URLs; blank or invalid overlay values do not inherit an ambient origin, and a missing origin prevents all cart or provider activity. Slash-only differences preserve v4 bytes; changing the origin refuses cached and reserved attempts. Scoped assessment medium / `under_budget`, review not due. No live provider, restart, commit, push or deployment.
- L16 (2026-12-18): "ahora has commit y push con los cambios que trabajamos"; `feature-branch-chain` selected. Slice order: informational return pages → storefront and Medusa checkout contract → guest-cart rotation. The contract is intentionally paired across both sides of the POST, including its typed request, idempotency, diagnostics fixtures, and tests. No PR or deployment requested. Local configuration, tooling bindings, generated output, and unrelated edits excluded.
- L17: Local slices are `a4b82b2` (111 changed lines; roll back the passive return routes only after removing their provider wiring), `3313e2a` (1,313 changed lines; roll back the paired storefront and Medusa POST, provider policy, and launcher origin together), then the guest-cart rotation commit (roll back only the new endpoint, helper, cart action, and matching guide/tests). A future PR for the paired contract needs a size exception unless separately resliced; no test or documentation was dropped. Native medium / `under_budget` for the first two committed candidates. The staged checkout slice independently passed storefront 71 tests, two optional media skips, lint/build and five synthetic probes. The final combined snapshot had already passed 74 storefront tests, two optional media skips, lint/build, 122 backend tests and six launcher tests before commit preparation.
