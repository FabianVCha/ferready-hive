# Local Mercado Pago Checkout Pro
Build the checkout locally before any VPS delivery or real charge. Branch `feat/payment-gateway`; delivery by responsibility on the existing feature branch, forecast 850 authored lines across slices. Checks: backend Jest/typecheck, isolated cart and checkout fixtures, then an authorized provider test.

## Specs
- S1: "Un solo cliente o servicio centralizado para Mercado Pago, en vez de fetch regados por todo el código." and "Interfaces de TypeScript para cada request y response." Implement one backend-only client with typed and validated provider contracts.
- S2: "sigamos con la implementacion para ahecr una prueba de pago local y ver que nos responde mercado pago revision de los precios confirmaciones que los botones funciones etc". Build and test a Medusa-authoritative COP preference, button redirect, and verified order status. First fixture: two units at COP 10,000, no shipping charge.
- S3: "configurare el endponit de el webhook para ver que manda mercado pago cuando un pago se complete". User configures the external webhook; verify messages and canonical payment before changing order state.

## Tasks
- T1 [S1,S2] inline, verified: typed provider client and pure preference mapper, work unit `feat(checkout): add typed Mercado Pago client`. Risk: item 2 (provider credentials).
- T2 [S2] pending: authorized guest, persisted attempt, Medusa eligibility, test-only start route and button; no live charges.
- T3 [S2,S3] pending: signed webhook, verified payment and idempotent order completion, owned status view; local and sandbox validation.

## Log
- L1: "dime cual es la sesion de github registrada en esta maquina para saber si puedo aprobartela, lo otro configurare el endponit de el webhook para ver que manda mercado pago cuando un pago se complete asi que sigamos con la implementacion para ahecr una prueba de pago local y ver que nos responde mercado pago revision de los precios confirmaciones que los botones funciones etc".
- L2: Mapping from the preceding turn identified guest ownership, native order and webhook seams. T1 is inline: no disjoint writes required. No GitHub, VPS or Mercado Pago account calls; use synthetic credentials and transport only.
- L3: RED was the absent client. Initial GREEN was 5/5 focused tests and backend typecheck. Offline independent suite: 50/50 candidate versus 45/45 baseline; it found two invalid outbound inputs could bypass the mapper. One correction revalidates and rebuilds the payload at the transport boundary. Both tests failed before and passed after; final focused suite 7/7 and typecheck passed, and targeted independent recheck passed 2/2 plus both synthetic cases with zero transport calls. T2/T3 and an integrated provider test remain pending. Rollback boundary: remove the unused client and its tests; no runtime configuration or persistence changed.
