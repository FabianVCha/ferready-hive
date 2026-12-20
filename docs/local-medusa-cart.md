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

## Checkout configuration

- Local: the repository launcher (`node scripts/local-ferready-backend.mjs dev`)
  reads `apps/backend/.env.pasarela` when present and passes the four Checkout
  Pro connection settings only to the Medusa process. The regular Medusa
  environment and the local catalog guard remain separate.
- VPS: under **Settings → Secrets and variables → Actions → Repository secrets**,
  add `MERCADOPAGO_ACCESS_TOKEN` (production Access Token),
  `MERCADOPAGO_WEBHOOK_SECRET` (the application's production webhook signing
  secret), and `MERCADOPAGO_RECONCILIATION_SELLER_ID` (the seller's `user_id`,
  not the application ID or an order ID). The workflow no longer reads
  `MERCADOPAGO_COLLECTOR_ID`. Enter values without quotes or spaces. The seller
  ID must be 1–32 digits with no leading zero; nonempty token and webhook values
  must use only letters, digits, or `._~+/=-`.
- `Deploy to VPS` recreates `infra/production/.env.pasarela` with permissions
  `0600` before running Compose. Unset secrets become empty values, so removing
  a secret clears its previous value on the next deployment. Do not edit this
  generated file manually or print its contents in deployment logs.
- Docker Compose 2.24 or newer loads the file for `backend` only, not the
  storefront, migrations, or database. Both public services default to
  `FERREADY_CHECKOUT_MODE=mercadopago`. The backend requires all three values
  and an HTTPS return origin before it accepts a checkout start. Set
  `STOREFRONT_ORIGIN=https://ferready.odelza.com` in the VPS base `.env` if the
  catalog asset origin uses a different hostname. Use the origin without a
  trailing slash.
- Keep the example free of secrets. Private overlays are excluded from Git
  and Docker build contexts. For local development the private backend file is
  the only checkout switch.

### First production payment

1. Merge the reviewed checkout changes into `main` and run **Deploy to VPS**.
2. Use an approved, published First15 product with a positive whole-COP price
   in the default sales channel and the store's single COP region. The regular
   guest cart uses Medusa's price, not the commercial quote or pilot cart.
3. Verify `GET /api/checkout/start` returns `200 {"enabled":true}`. Open a
   checkout from the guest cart and confirm the redirected Mercado Pago page
   shows the correct amount. This phase does not add shipping charges, manage
   inventory, or create a native paid Medusa order; handle paid purchases
   manually using the reconciled receipt.

The URL and availability response are not evidence of a successful charge.
Use the [Order webhook runbook](mercadopago-webhook.md) to verify the payment
against Mercado Pago's canonical Order. To pause new charges, set
`FERREADY_CHECKOUT_MODE=off` in the VPS base `.env` and redeploy; keep the
webhook running for in-flight payments.

### Hosted Mercado Pago checkout (local development)

In the private `apps/backend/.env.pasarela`, set `FERREADY_CHECKOUT_MODE=live`
(or `prod`), keep `MERCADOPAGO_ACCESS_TOKEN` there, and configure the browser's
storefront origin explicitly, for example:

```dotenv
STOREFRONT_ORIGIN=http://localhost:8000
```

Use `off` or leave the mode unset to disable checkout. The storefront discovers
availability from the local backend and does not need a mode variable or the token.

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
and click **Ir a pagar** to open the contact and delivery form. Submitting the
form saves the email and Colombian shipping address on the owned Medusa cart.
Only then does Ferready create or resume an order using the cart total and open
the checkout URL returned by Mercado Pago. The hosted request includes
`payer.email` and `payer.address`, with COP amounts as integer strings. The
request limits payment to one installment (`config.payment_method.max_installments: 1`).
The address does not add a shipping charge. Startup and the read-only availability
check do not create orders. No simulated page is available, and the
VPS configuration still leaves this checkout off. Starting checkout is not
payment confirmation; webhook reconciliation is not part of this flow yet.

New orders return to `/pago/exito`, `/pago/error`, or `/pago/pendiente` on the
storefront. `config.online.auto_return: "approved"` asks Mercado Pago to
redirect automatically only on approval. These pages do not trust payment
status or identifiers in the URL and never complete the Medusa order or clear
the cart. Only use **Empezar un carrito nuevo** after checking older attempts:
orders reserved before the return URLs were added are not reused.

Medusa uses `STOREFRONT_ORIGIN` from the private checkout overlay when set, or
from the launch environment otherwise. Checkout stays disabled if the variable
is missing or invalid; the catalog still works. For a public return origin use
HTTPS, for example `STOREFRONT_ORIGIN=https://ferready.odelza.com`, only if that
origin serves the return routes. This does not enable checkout on the VPS. Set
the same origin without a trailing slash in the storefront terminal and open
checkout on that origin so the cart cookie stays on the same site. Acceptance
of local loopback return URLs by Mercado Pago has not been tested.

Use **Empezar un carrito nuevo** in the local checkout to switch to an empty
guest cart after confirming. The same-origin `POST /api/selection-cart/new`
replaces the guest cookie only; it does not erase the earlier cart, change its
reserved checkout attempt, or cancel or create an order in Mercado Pago.
Verify any earlier pending payment before paying for the same purchase again.

The storefront sends only `email` and `address` in its checkout POST. Email is
required. Within `address`, only `state` (department) and `city` are required.
Street, number, neighborhood, postal code, and complement can be omitted. A
postal code, if provided, must have six digits. This locality-only address lets
checkout proceed; review which fields are required before enabling delivery.
The existing session owns the cart. The payload accepts neither a cart ID nor
an amount.

Provider fixture for one COP 10,000 product (synthetic data only):

```json
{
  "type": "online",
  "processing_mode": "manual",
  "total_amount": "10000",
  "external_reference": "fixture_order",
  "config": {
    "payment_method": { "max_installments": 1 },
    "online": {
      "success_url": "http://localhost:8000/pago/exito",
      "failure_url": "http://localhost:8000/pago/error",
      "pending_url": "http://localhost:8000/pago/pendiente",
      "auto_return": "approved"
    }
  },
  "payer": {
    "email": "buyer@example.test",
    "address": { "state": "Bogotá D.C.", "city": "Bogotá", "street_name": "Calle de prueba", "street_number": "10-20", "neighborhood": "Barrio de prueba", "zip_code": "110221" }
  },
  "items": [{ "title": "Fixture product", "quantity": 1, "unit_price": "10000" }]
}
```

#### Diagnose a local checkout error

In the browser's Network panel, check the request method. `GET /api/checkout/start`
only checks availability, while `POST /api/checkout/start` starts checkout.
A GET with `enabled: true` does not imply that the POST succeeded.

For a failed POST, look for `[checkout:storefront]` in the web server's output
and `[checkout:medusa]` in the backend's output. These development-only logs
include the stage and status. For a Mercado Pago error, the backend also logs
an error code and the provider's HTTP status if available. For a provider HTTP
400, `providerCodes` lists recognized validation codes (for example,
`required_properties`). An empty list means no recognized code was captured.
The response body and its messages or details are never logged. Do not share
cookies, access tokens, or full request headers when reporting the failure.

To inspect the outbound JSON, look for `[checkout:mercadopago] POST /v1/orders
body (redacted)` in the backend's development output. It shows the amount,
quantities, unit prices, and which fields are sent. Titles, references, payer
emails, and addresses are masked; request headers are not logged.
