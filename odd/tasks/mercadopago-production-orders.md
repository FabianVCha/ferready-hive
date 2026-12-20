# Production Mercado Pago Orders
Public hosted checkout and confirmed native Medusa orders. Baseline: `5d1f281` on `feat/payment-gateway`.
Delivery: `ask-on-risk` → `feature-branch-chain`, selected by the user. Forecast: 950–1,250 authored lines, 0 landed. Runners: backend Jest and isolated PostgreSQL/HTTP; storefront test, lint, and build.

## Specs

- S1: “no debe haber d restriccion de ningun tipo de quien peude iniciar el pago ni nada asi solo la pasarela y que se conecte a el checkout de mercado oago permitiendo hacer pagos normal.” Accept: the existing public buyer flow redirects to hosted Mercado Pago in production without a team allowlist, preview, or sandbox. Retain cart ownership and the signed provider boundary. The initial shipping charge is COP 0; select an eligible zero-priced Medusa method before creating the provider order instead of skipping shipping validation.
- S2: “dame el link de el webhook para configurarlo de uan ves en mercado pago”. Contract: `POST https://ferready.odelza.com/api/webhooks/mercadopago`, event `Order`. The URL is reserved, not live. Publish only the callback through the storefront ingress; keep Medusa admin private. Check signed query/headers, durable acknowledgement, and invalid-signature rejection.
- S3: “para validar los webhooks usa la validacion con el endpoint  GET /v1/orders/{id} antes de aprobar el pago” and “con logs de error que indiquen en el backend el error generado”. Use the authority and signing behavior in L1. Check a canonical accredited Order against the signed order ID and the saved reference, amount, currency, and seller. Persist matched payment state; pending, failed, canceled, expired, unrelated, or unverifiable orders never become successes. Use safe diagnostics, distinguishing rejection from upstream or database failure. Verify retries and duplicate delivery against saved state.
- S4: “si generemos tambien el pedido cuando se confirme el pago” and “con la actualizacion y registro en medusa de esa compra”. Accept: the confirmed payment creates exactly one native Medusa order with the paid snapshot and no second charge. Verify restart/replay, unchanged business data on rejects, and correlation of the provider receipt to the resulting order.
- S5: “al terminar dame un resumen tecnico de todo el flujo de compra enfatizando en esta parte que estamos ajustandod e el webhook para entender a detalle cada endpoint involucrado y cada fase de la comprobacion de el pago”. Document endpoints, state transitions, diagnostic codes, and verification boundaries; distinguish local implementation from a deployed capability.

## Tasks

- [ ] T1 (S2) — Signed public ingress and durable webhook inbox. Delegated direct (long-session context backstop). Local source present; independent Medusa/PostgreSQL runtime proof blocked; no commit.
- [ ] T2 (S3) — Durable payment attempt binding and canonical reconciliation. Delegated direct; 160 unit tests and disposable PostgreSQL seam passed; framework boot and reviewed commit pending.
- [ ] T3 (S4) — Native Medusa order completion from the verified paid snapshot. Local worker and workflows implemented; 76 focused unit tests and backend typecheck passed. Runtime verification of migration, scheduler, placement, capture, inventory, and interrupted-write recovery remains open; commit pending.
- [ ] T4 (S1–S5) — Production public checkout wiring, guard preservation, deployment and end-to-end flow documentation, and seam verification. Storefront routing and zero-shipping validation prepared locally; production activation depends on verified native completion and a real eligible shipping method.

## Log

- L1 (2026-12-18, user):

  > no debe haber d restriccion de ningun tipo de quien peude iniciar el pago ni nada asi solo la pasarela y que se conecte a el checkout de mercado oago permitiendo hacer pagos normal.
  >
  > lo otro si falta configurar el webhook configuresmoslo la logica es que cuando este se reciba y nos avise que el pago se realizo con exito  se confirme en nuestra plataforma guardando el estado en la base de datos y dejando el resgitros de un pago exitoso.
  >
  > esto es lo que debemos saber de el webhook que envia mercado pago con los pagos:
  > Qué recibes
  > Mercado Pago envía un POST HTTPS a tu URL con:
  >
  > Query params: data.id y type=order
  > Headers: x-signature, x-request-id
  > Body: action, data.status, data.status_detail, transactions.payments
  > Cómo identificar aprobado / fallido
  > No conviene decidir solo por action. Validá el estado del recurso:
  >
  > Pedido aprobado/exitoso: normalmente verás
  > data.status = processed y data.status_detail = accredited
  >
  > Pedido fallido o cancelado: revisá
  > data.status = failed o canceled
  >
  > Pedido vencido: si data.status_detail = expired, la documentación indica que action puede llegar como canceled o failed
  > Además, después de responder el webhook, podés consultar el recurso con GET /v1/orders/{id} para confirmar el estado actual.
  >
  > Qué debes hacer para que funcione bien
  > Configura en tu aplicación la URL HTTPS en Configuración de Webhooks y activa el evento Order (Mercado Pago).
  > Valida la firma con x-signature usando la firma secreta del webhook.
  > Construye el manifest así: id:[data.id] request-id:[x-request-id] ts:[ts]
  > Calcula HMAC-SHA256 con tu secret y compáralo con v1.
  > Si data.id es alfanumérico, la documentación de Orders indica usarlo en minúsculas para la validación.
  > Responde 200 o 201 dentro de 22 segundos.
  > Procesa la lógica pesada asíncronamente.
  > Haz tu handler idempotente: el mismo webhook puede llegar más de una vez.
  > No uses el webhook como verdad final sin revalidar el pedido si tu flujo necesita consistencia fuerte.

- L2 (2026-12-18, user): “si generemos tambien el pedido cuando se confirme el pago, dame el link de el webhook para configurarlo de uan ves en mercado pago”.
- L3 (2026-12-18, baseline): Cart metadata persists an attempt UUID and the provider order ID; there is no public Mercado Pago callback, durable reconciliation, or Medusa completion. The Cloudflare tunnel targets the storefront. Prior worktree changes include uncommitted secret provisioning and unrelated files; preserve them and exclude all private values. No remote operation, checkout activation, or charge is authorized. Before rollout, verify the seller application's Orders support and rotate any previously exposed credentials. No code or functional verification yet.
- L4 (2026-12-18, user): “Rama de integración (Recommended)”. Slice order: T1 ingress/inbox → T2 reconciliation → T3 Medusa completion → T4 production wiring. Inline, because these units depend on one another and no parallel writer is needed. No remote delivery authorized.
- L5 (2026-12-18, routing): Delegate only T1 at the long-session context backstop. The route stays off the production host until an authorized release; no callback is advertised as operational.
- L6 (2026-12-18, example): The user supplied an `order.processed` example with `data.status = processed`, `data.status_detail = accredited`, `live_mode = false`, and `data.type = point`. It is useful as a synthetic negative control, not proof of an accredited production `online` order. Do not copy account identifiers into fixtures; confirm the canonical resource and match the saved attempt in T2.
- L7 (2026-12-18, verification): T1 local implementation and draft collection only. Writer observed RED and unit GREEN (backend 16, storefront 4). Independent storefront tests (4), production storefront build, both typechecks, and parent spot check (4) passed. Independent Windows scratch runner failed to load the SWC native binding on both baseline and candidate; Medusa CLI could not load `medusa-config` and stopped before migration. Disposable PostgreSQL itself started and was cleaned up. HTTP acknowledgement, database invariants, migration, runtime log redaction, and collection execution remain unverified. Repeat only that missing proof on a working isolated runtime; no native review or commit, no VPS changes, and T2–T4 remain open.
- L8 (2026-12-18, user): “para validar los webhooks usa la validacion con el endpoint  GET /v1/orders/{id} antes de aprobar el pago,implrmenta la logica completa de el flujo de actacion y rechazo de los pagos con abse en el estado de estos y si corresponden a una order/{id} o no corresponden con logs de error que indiquen en el backend el error generado para tener certeza de que falla en casos de fallo y tambien con la actualizacion y registro en medusa de esa compra, al terminar dame un resumen tecnico de todo el flujo de compra enfatizando en esta parte que estamos ajustandod e el webhook para entender a detalle cada endpoint involucrado y cada fase de la comprobacion de el pago”.
- L9 (2026-12-18, routing): Resume local implementation. T2 is bounded to provider GET, durable correlation, state transitions, and sanitized failure diagnostics; T3 consumes the verified record. No provider account, production service, or payment operations are authorized.
- L10 (2026-12-18, verification): Independent 160/160 unit tests, backend typecheck, both emitted migrations on PostgreSQL, actual route handlers over loopback, and 29 fake provider GETs passed. Verified reservation-before-POST, exact retry, pending and no-write mismatch paths, stale lease fencing, and rollback on failed receipt acknowledgement. Medusa migration discovery, scheduler registration, framework access logs, and review remain open. Use the verified T2 attempt for T3; keep production off pending T4 and end-to-end checks.
- Production rollout clarification: use the public hosted checkout with real payments, no preview or sandbox, and COP 0 shipping. The storefront relay now supports the private production Medusa origin and rejects sandbox redirects when explicitly configured for live checkout. The zero-shipping helper requires a matching Medusa option before and after applying it. These are local changes, not a production release. The deployed checkout-start URL returned HTTP 404 during the read-only check.
- Native-order verification: the completion worker uses separate durable intents for placement and order-only local accounting. It requires native capture and transaction read-back, does not charge the provider a second time, and does not replay uncertain writes. Fixed an incomplete typed test fixture and rejected native placement results without valid order items. All five focused suites (76 tests), plus backend typecheck, passed. No running Medusa/PostgreSQL integration, real-provider payment, or deployment was verified.
