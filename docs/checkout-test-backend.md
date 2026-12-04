# Run the isolated Checkout Pro backend

This backend adds native Medusa carts, payment sessions, and orders under `/checkout-test`. It is disabled by default and never changes the existing selection-cart or demo checkout. Remote sandbox acceptance is **pending**: no credentials, seller account, HTTPS webhook, database runtime, or actual test payment has been verified in this implementation session.

## Quick path

For the existing acknowledged test VPS, configure GitHub Secrets/Variables and use the automated payment overlay described in [the deployment guide](mercadopago-checkout-pro.md). No interactive VPS edit is needed for payment configuration. For optional local development only, from `apps/backend`, after private operator configuration and creation of the dedicated database:

```powershell
# These commands are operator instructions; they were not executed against a database.
$env:CHECKOUT_TEST_ENABLED='1'
.\node_modules\.bin\medusa.cmd db:migrate
.\node_modules\.bin\medusa.cmd exec ./src/scripts/checkout-test-fixtures.ts
npm run dev
```

By default the database URL must use `postgres:` or `postgresql:`, database name `ferready_checkout_test`, and host `localhost`, `127.0.0.1`, `[::1]`, or `checkout-test-db`. User-confirmed test VPS mode `CHECKOUT_TEST_RUNTIME=vps-test` additionally permits Docker host `db`, port 5432, database `ferready`. Query parameters and fragments are rejected. This explicit exception does not enable live payments. See [VPS setup and pending deployment edits](mercadopago-checkout-pro.md).

The initializer creates a dedicated COP region, channel, stock location, fulfillment service zone, native inventory, shipping profile/option, and **14 test products**. Each product's SKU and handle are `checkout-test-<reference>` using the titles/references from `data/project/first15-truper.json`. `data/project/checkout-test-policy.json` supplies COP 5,000 and initial stock 10; malformed policy or duplicate/missing references fail closed. Shipping data SKU remains `ferready-checkout-test-shipping`: COP 5,000. One unit plus shipping totals COP 10,000 before any native tax.

Inventory levels start at 10 **only when new**. Rerunning never replenishes consumed stock, resets the old singleton's stock, reprices an existing product, or republishes historical drafts. Existing handle/SKU ownership, publication, test metadata, exclusive test-channel membership, inventory management and no-backorder flags are validated, not repaired. The legacy `ferready-checkout-test-tool` is not listed or accepted for new checkout. Undefined references remain unavailable. Do not attach the fixture channel to normal storefront API keys.

### Project data in development and deployment

The server reads the two project JSON files above, not client prices or a parallel inventory counter. From `apps/backend` it resolves `../../data/project`; from Medusa's compiled `apps/backend/.medusa/server` working directory it resolves `../../../../data/project`. `apps/backend/Dockerfile` already uses repository-root build context, `COPY data ./data`, and starts in `/app/apps/backend/.medusa/server`, so the deployed source path is `/app/data/project`. Include both JSON files in the deployment image; missing files fail closed. Path resolution is unit-tested from both working directories; no remote deployment was performed.

## Private configuration

| Variable | Requirement |
| --- | --- |
| `CHECKOUT_TEST_ENABLED` | Exactly `1`; absent means disabled |
| `CHECKOUT_TEST_RUNTIME` | `vps-test` only on the acknowledged test VPS; absent retains local-only database guard |
| `DATABASE_URL` | Dedicated local database described above |
| `MERCADOPAGO_ACCESS_TOKEN` | Server-only test seller token; no prefix assumption |
| `MERCADOPAGO_WEBHOOK_SECRET` | Server-only signing secret from the sandbox application's notification settings |
| `MERCADOPAGO_TEST_SELLER_ID` | Numeric seller identity expected from authenticated `/users/me` and payment `collector_id` |
| `CHECKOUT_TEST_BACKEND_PUBLIC_URL` | HTTPS origin with no path, credentials, query, or fragment |
| `CHECKOUT_TEST_STOREFRONT_URL` | HTTPS origin; loopback HTTP is permitted only for local sandbox browser-return testing |

Requests fail closed unless `/users/me` matches the configured ID, `site_id: MCO`, and includes `test_user` in `tags`. This identity response must be confirmed with the operator's actual test account before acceptance. Missing or undocumented identity indicators must not be bypassed. Every authoritative payment must also report `live_mode: false`; token prefixes and hostname names do not prove test mode.

Current Preferences API documentation deprecates `sandbox_init_point` for testing. The integration uses `init_point` with test accounts and an exact HTTPS host/path allowlist: `www.mercadopago.com.co/checkout/…` or `www.mercadopago.com/mco/checkout/…`. Other redirect formats fail closed pending explicit review against official documentation. No arbitrary client return URL is accepted.

## HTTP contract

All JSON responses include `Cache-Control: no-store`. Success objects include `environment: test` and `currency_code: cop`. HTTP money is **integer minor units**, while Medusa and Mercado Pago use **major units**: COP 5,000 is `500000` over this HTTP interface. Conversion uses decimal string arithmetic and rejects extra precision or unsafe integers.

| Route | Input / result |
| --- | --- |
| `GET /checkout-test/catalog` | Isolated items `{sku,title,unit_amount,available_quantity,initial_stock}` and delivery options `{id,label,amount}` |
| `POST /checkout-test/start` | Requires `Idempotency-Key` (8–128 word/hyphen characters) and separate guest token; returns `{checkout_id,status,redirect_url,summary,receipt}` |
| `GET /checkout-test/sessions/:checkout_id` | Same guest token; returns backend state and native-order receipt, or `receipt:null` |
| `POST /checkout-test/notifications?data.id=PAYMENT_ID` | Mercado Pago signed payment notifications only; returns `{received:true}` after reconciliation |

The guest token is generated by the frontend proxy using 32 random bytes, stored in a separate HttpOnly cookie, and forwarded as `x-checkout-test-token` (64 lowercase hex or 43 base64url characters). Backend storage contains only its SHA-256 hash. Selection-cart state, cart IDs, checkout IDs, and idempotency keys are not ownership credentials.

Start body, with no extra properties:

```json
{
  "items": [{"sku":"checkout-test-104412","quantity":1}],
  "email":"buyer@example.test",
  "delivery_option_id":"the-native-option-id-from-catalog",
  "shipping_address": {
    "first_name":"Test", "last_name":"Buyer", "address_1":"Test street 1",
    "city":"Bogota", "postal_code":"110111", "country_code":"co", "phone":"3001234567"
  }
}
```

`province` and `address_2` are optional. Quantity is an integer from 1 to 10; only one selected policy SKU entry is permitted. Unknown SKUs/shipping and all client amounts/redirects are rejected. `initial_stock:10` describes initialization, **not live availability**. `available_quantity` comes from native inventory's stock minus reservations at the dedicated fixture location and is clamped at zero. The channel must route only to that location. Start rechecks quantity against `min(10, available_quantity)` before creating the native cart; native inventory workflow failures propagate without creating a payment preference. Concurrent changes can still reject native cart/order workflows: displayed availability is not a stock hold.

Native pricing, shipping, tax and total are re-read before payment initialization and completion. Summary validates a single policy SKU, quantity, price, line subtotal and total conservation. Summary remains `{items:[{sku,title,quantity,unit_amount,subtotal}],shipping,tax,total,currency_code}` with no live availability on historical lines. Receipt adds `{order_id,reference}` and comes from the completed native order, never browser return parameters.

Start first looks up an existing attempt using **both guest-owner hash and idempotency-key hash**, then checks its payload hash. Existing owned pending/paid responses and uncertain-preference recovery do not depend on today's catalog or stock. For a new attempt only, unavailable quantity returns `400 invalid_input` with `Requested sandbox quantity is unavailable.` **before claiming an attempt**: no stored attempt or native cart/session is created, and a corrected quantity may reuse that key. The handler uses a narrow read-only PostgreSQL lookup for this ordering; all claim/update/locking operations remain in the repository. Database uniqueness still arbitrates competing claims.

Stock can change after preflight. A later native inventory/workflow rejection creates no preference, but may retain the already-claimed attempt with `preference_sent:false`; it is not represented as a side-effect-free preflight rejection. Public-route tests model these boundaries using mocked storage/native services, not real PostgreSQL or concurrent reservation execution.

Errors use `{error:{code,message,retryable}}`: 400 invalid input/payment, 401 absent token or invalid notification signature, 404 disabled/not found/not owned, 409 conflicting key or unresolved preference, 503 unavailable. Status is `pending|processing|paid|failed|cancelled|expired|refunded|disputed`; `expired` is reserved, not inferred from a browser return. MP `in_process`/`authorized` map to processing, `rejected` to failed, `in_mediation`/`charged_back` to disputed. Post-payment adverse states retain the native receipt but are visibly not paid. This integration does not initiate refunds, cancellations, or shipments.

## Notification security and recovery

Configure the application's **payment** webhook to the HTTPS notification route. Native `/hooks/payment/:provider` is deliberately not used: installed Medusa 2.22.6 forwards body/rawBody/headers but omits query parameters required for Mercado Pago's HMAC manifest. Its provider handler rejects requests rather than interpreting unverified events as authorization.

The custom route validates the official `id:{lowercase query data.id};request-id:{x-request-id};ts:{ts};` HMAC-SHA256 manifest using constant-time comparison, checks body/query identity, then retrieves `/v1/payments/:id` using the private token. The timestamp is signed but has no short freshness window because provider retries span days. Replays re-fetch current remote truth and cannot create a second native order. The route verifies payment identity, reference, merchant, test mode, exact currency and exact amount, then dispatches the native complete-cart workflow under a PostgreSQL transaction-scoped advisory lock. A fresh lookup inside that lock avoids event-body/reordering regressions.

Durability boundaries:

- Database uniqueness owns `(owner_hash,key_hash)`, native cart, and payment ID; attempts do not contain a homegrown order store.
- Start commits an uncertainty marker before invoking native session creation. The provider atomically claims a second dispatch guard before its single Preferences POST. Authorization is bound to the persisted native session, checkout and amount.
- Same owner/key/payload reuses the result. Changed payload conflicts. A timed-out preference is **not** retried automatically, even after a restart.
- Verified payment ID is persisted before native completion. Notification retries or an owned status reload retry an interrupted completion through Medusa's idempotent native workflow. Receipt remains null until the native order is retrieved and its totals match.
- Rejected payment IDs may be replaced by a newly verified approved payment for the same checkout. `approved_payment_id` is persisted before native completion and cannot be replaced after approval, including during crash recovery. Delayed rejected events cannot downgrade it or create a second order. Migration `Migration20261202090000` adds this durable marker.
- If preference creation returned remotely but the native session/response was lost, the checkout remains `processing` with 409 on repeat start; there may be no redirect. An operator must reconcile the remote preference and native payment session in the isolated database before retrying. Do not delete markers, reuse the payment for another checkout, or start another preference blindly. There is deliberately no unauthenticated repair endpoint.
- Workflow compensation will not silently initiate a remote refund/cancellation: those provider methods reject and require separately authorized operator handling. Inspect native workflow failures before any manual repair.

## Verification and pending acceptance

Local suites mock MP and native commerce boundaries. They cover ownership, tampering, duplicate attempts, signature mismatch, duplicate notifications, amount/currency/reference/seller/environment mismatch, return-only claims, state mapping, failed-completion recovery, native workflow composition, and fixture database guards. They do **not** establish PostgreSQL locking/uniqueness or actual seller/payment behavior.

Operator acceptance still requires an isolated PostgreSQL startup/migration/initializer run (including initializer rerun), real native inventory reservation/order completion, concurrent duplicate starts/webhooks, process-restart recovery, actual Colombian test seller identity, signed HTTPS notifications, approved/rejected/pending sandbox purchases, and an order/receipt comparison. Never mark this evidence passed without running it. No Docker services or payment APIs were started by the implementation writer.

## Official references

- [Preferences integration](https://www.mercadopago.com.co/developers/es/docs/checkout-pro-preferences/create-payment-preference)
- [Preferences create API](https://www.mercadopago.com.co/developers/es/reference/online-payments/checkout-pro-preferences/create-preference/post)
- [Payment notifications](https://www.mercadopago.com.co/developers/es/docs/checkout-pro-preferences/payment-notifications)
- [Get payment](https://www.mercadopago.com.co/developers/es/reference/online-payments/checkout-pro-preferences/get-payment/get)
- [Test accounts](https://www.mercadopago.com.co/developers/es/docs/checkout-pro-preferences/test-accounts)

Installed Medusa 2.22.6 types/source are the signature authority. Context7's 2.22.3 provider guidance was consulted only as background. Production enablement, real credentials/payments, deployment, remote refunds and API migration require separate authorization.
