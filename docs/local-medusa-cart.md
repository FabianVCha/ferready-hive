# Local native Medusa cart

The existing Ferready pages retain their JSON-owned images, descriptions and
references. Medusa supplies commercial prices, native cart lines and totals.
The gateway is disabled by default. Opting into hosted Mercado Pago checkout
opens the provider's payment page; it does not mark a Medusa order paid.

## Run locally

With the existing loopback-only `hive-web-db` container initialized, back up
`ferready_hive`, then run from the repository root:

```powershell
node scripts/local-ferready-backend.mjs migrate
node scripts/local-ferready-backend.mjs commerce-prepare
node scripts/local-ferready-backend.mjs dev
```

The storefront remains on localhost:8000 and the backend on localhost:9000.
Preparation requires exactly the 14 approved first15 identities and their
default sales channel. It preserves existing currencies, adds COP support and
an isolated COP region without taxes/payment configuration, and publishes only
those local products. It does not reset their prices or modify the JSON.
The previous first15 price-sync command requires drafts: run it **before**
commerce preparation, not after publication.

## Ownership and persistence

- The original HttpOnly selection cookie identifies the visitor. Its hash is
  bound to a native Medusa cart in `cart_session`; cart IDs stay server-side.
- Browser mutations accept only a product slug and an absolute quantity 0–20.
  The server resolves the approved variant, channel and COP pricing context.
  Native Medusa workflows calculate persisted line prices and totals.
- The first native cart includes the visitor's existing eligible selections.
  A durable unique binding marks the transfer complete; later removals do not
  replay the original selection. Original selection rows remain untouched.
- Unavailable historical references stay visible without invented prices and
  remain removable. A partial, unpriced selection does not display a complete
  payable total.
- Session-level locking serializes first access and absolute quantity writes;
  native workflows own their cart locks. The current local provider is
  in-memory: this is not a multi-instance production deployment design.
- Failed requests retain the last known UI state and offer retry; they do not
  claim success or switch to demo storage.

Production/informational behavior remains unchanged unless the explicit local
commerce flag is present. That flag is accepted only with the existing local
catalog guard and the exact loopback database. Never enable it in production.

## Payment boundary

The cart shows Medusa amounts, explicitly leaves shipping unconfigured, and
labels its total as the products total. “Ir a pagar” is disabled by default.
When Mercado Pago is explicitly enabled locally it opens the hosted checkout;
there is no simulated checkout or payment confirmation.

## Verification

Backend unit tests include native workflow calls, retry/concurrent first access,
visitor isolation, migration without resurrection, rejected client prices and
local-only publication. Run backend typecheck and the storefront test/lint/build
commands as documented in the repository. The native HTTP probe additionally
checks the real Medusa database, not only mocked workflow results.

`apps/storefront/tests/browser-native-cart.probe.js` is a Playwright MCP function
fixture: run it through `browser_run_code`'s `filename` parameter. It verifies
that cart-line unit prices remain authoritative if catalog prices change, and
that unavailable historical lines never acquire an invented catalog price.

## Checkout configuration (payments remain off)

- Local: the repository launcher (`node scripts/local-ferready-backend.mjs dev`)
  reads `apps/backend/.env.pasarela` when present and passes the four Checkout
  Pro connection settings only to the Medusa process. The regular Medusa
  environment and the local catalog guard remain separate.
- VPS: place the private `infra/production/.env.pasarela` beside the Compose file.
  Compose 2.24 or newer loads it for `backend` only, not the storefront,
  migrations, or database. A deployment without the file still works. The
  deployment workflow does not create this file yet.
- Keep the example free of secrets. Private overlays are excluded from Git
  and Docker build contexts. The VPS still keeps checkout off. For local
  development the private backend file is the only checkout switch.

### Hosted Mercado Pago checkout (local development)

In the private `apps/backend/.env.pasarela`, set `FERREADY_CHECKOUT_MODE=live`
(or `prod`) and keep `MERCADOPAGO_ACCESS_TOKEN` there. Use `off` or leave the
mode unset to disable checkout. The storefront discovers availability from
the local backend and does not need a mode variable or the token.

The two aliases select the same Mercado Pago integration. The credential
determines the provider environment: a production credential can result in a
real charge if the buyer completes payment.

From the repository root, start Medusa with the existing local database:

```powershell
node scripts/local-ferready-backend.mjs dev
```

In a separate PowerShell terminal, start the web app on loopback:

```powershell
$env:STOREFRONT_ORIGIN = 'http://localhost:8000'
$env:MEDUSA_BACKEND_URL = 'http://127.0.0.1:9000'
cd apps/storefront
npm.cmd run dev -- --hostname 127.0.0.1
```

Add an eligible product from `http://localhost:8000/catalogo`, open the cart,
and click **Ir a pagar**. Startup and the
read-only availability check do not create orders. The click creates or
resumes an order through the Orders API using Medusa's cart total and opens
the URL returned by Mercado Pago. No simulated page is available, and the
VPS configuration still leaves this checkout off. Starting checkout is not
payment confirmation; webhook reconciliation is not part of this flow yet.
