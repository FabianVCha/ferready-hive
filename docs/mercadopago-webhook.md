# Mercado Pago Order webhook and payment verification

**Reserved callback:** `POST https://ferready.odelza.com/api/webhooks/mercadopago` for the Mercado Pago **Order** event. This code is not deployed; do not configure the provider until a release is authorized and verified. Acknowledging a delivery does not mark a payment paid or create a Medusa order.

## Release checks

1. Apply both additive `mercadoPagoWebhook` migrations through the normal Medusa release process before routing callbacks. Keep Medusa and its admin private.
2. Set `MEDUSA_BACKEND_URL` on the storefront server to the private Medusa origin, with no embedded credentials. Provision `MERCADOPAGO_WEBHOOK_SECRET` only on Medusa using the provider's webhook signing secret, not the checkout access token. Never use the local fixture key in a deployed environment.
3. Verify the public-to-private seam with disposable PostgreSQL and synthetic notifications before switching on the callback. Verify that ingress access logs never record callback query strings or proof headers; the Medusa handler strips the query from its application access log.

## Delivery contract

The storefront forwards a bodyless `POST /webhooks/mercadopago` with only `data.id`, `type`, `x-request-id`, and `x-signature` from the request. It does not forward cookies or credentials, follow redirects, or relay an upstream response body or headers. The private handler requires one `data.id` and one `type=order`. It verifies HMAC-SHA256 in constant time over `id:<lowercase data.id>;request-id:<x-request-id>;ts:<ts>;`, per the [Mercado Pago Orders notification guide](https://www.mercadopago.com.mx/developers/es/docs/checkout-api-orders/optional-notifications).

| Empty response | Meaning |
| --- | --- |
| `201` | A new signed delivery was recorded in PostgreSQL. |
| `200` | The signed identity already exists; the existing row and its processing state are unchanged. |
| `400` | Required query parameters or proof fields are malformed, duplicated, or over size limits. |
| `401` | Proof headers are absent or the HMAC does not match. |
| `503` | Configuration, transport, or the inbox is unavailable; this is not an acknowledgement. |

The inbox keys receipts by a SHA-256 hash of the signed identity (lowercase ID, request ID, and timestamp). It preserves the original order ID for a later canonical GET and stores neither the untrusted body nor the signature. A fresh request ID for the same order can stage another check. There is no signature age cutoff; retries use the database uniqueness constraint. Medusa gives the write 6 seconds and the storefront allows 8 seconds for Medusa. A timed-out insert may still commit; the next exact retry will find it without resetting `processed_at`.

## How a payment becomes verified

1. **Medusa `POST /checkout/start`:** For a configured reconciliation seller, save the native cart's attempt key and reserve `mercadopago_payment_attempt` before sending Mercado Pago `POST /v1/orders`. The same UUID is the idempotency key and `external_reference`; duplicate starts must match the frozen snapshot, amount, currency and seller. Only the authenticated create response binds a unique provider Order ID. No seller configured means the existing development checkout continues without reconciliation eligibility; those older attempts are not imported. Production requires the seller ID and webhook signing secret before creating a hosted checkout.
2. **Webhook ACK:** The signed callback only inserts a receipt. Its body is not read, even if it claims `live_mode: true`, `processed` or `accredited`. The Medusa worker `mercadopago-reconciliation` runs every minute when `MERCADOPAGO_RECONCILIATION_SELLER_ID` is configured. It uses the backend `MERCADOPAGO_ACCESS_TOKEN` and never the signing secret for provider calls. Run the job on a Medusa instance with background processors enabled.
3. **Provider `GET https://api.mercadopago.com/v1/orders/{id}`:** The path uses the original signed query ID; the returned ID must match after only the documented lowercase signature convention. The Order must be `online`, never `point`, and match the bound ID, canonical `external_reference`, configured recipient `user_id`, and exact whole-peso `total_amount`. An early delivery finds its reservation via the canonical reference and retries until the authenticated create binds the ID. It cannot create or bind an attempt itself.
4. **Currency and approval:** Check both `currency` and `currency_id` when present. The only fallback is `country_code: "COL"` on the bound Checkout Pro Order: Mercado Pago's [hosted create guide](https://www.mercadopago.com.co/developers/en/docs/checkout-pro-orders/create-order) says the transaction currency follows the seller's country and shows `COL`/`COP`. Missing proof or contradictory evidence fails closed. The [Colombian hosted GET reference](https://www.mercadopago.com.co/developers/en/reference/online-payments/checkout-pro/get-order/get) specifies the seller, amounts and transaction fields. Approval requires `processed/accredited`, exact `total_paid_amount`, and one matching accredited payment ID and amount. Test-resource IDs shown in the provider's test examples and sandbox redirects cannot bind a reconciled attempt. No live account or delivery is verified by these fixtures.

### Results and recovery

| Result | Durable effect / diagnostic |
| --- | --- |
| Created, processing, action required | `pending`; a later signed delivery can reconcile the current state. |
| Failed, canceled, expired, refunded, charged back | `rejected` with `order_failed`, `order_canceled`, `order_expired`, `order_refunded`, or `order_charged_back`. An existing `approved` record is never downgraded; a later approval over `rejected` logs `terminal_conflict`. |
| Fully matched and accredited | `approved` once with `approved_at` and unique payment ID; a replay logs `already_approved`. Reuse of a payment ID by a different Order logs `payment_identity_conflict`. |
| No valid match or proof | No change to the payment attempt. Examples: `attempt_not_found`, `order_id_mismatch`, `order_type_mismatch`, `order_test_resource`, `reference_mismatch`, `binding_mismatch`, `seller_mismatch`, `currency_mismatch`, `currency_unverifiable`, `amount_mismatch`, `paid_amount_mismatch`, `canonical_invalid`, `canonical_status_unknown`, `payment_unverifiable`. |
| Early or unavailable | `attempt_unbound`, `provider_not_found` (including HTTP 404), `provider_auth`, `provider_rate_limited`, `provider_unavailable`, or `provider_invalid_response`: up to six recorded failures, with exponential backoff and jitter. Other unexpected HTTP failures use `provider_http_error` and end that receipt. None approve or reject a payment. |
| Database or lease issue | `db_job_failed`, `db_claim_failed`, `db_finish_failed`, or `lease_lost`; failed transactions never mark the receipt processed. A crashed worker's lease expires and a new worker can reclaim it. Invalid seller configuration logs `reconciliation_config_invalid`. |

The worker claims at most five receipts per run with short PostgreSQL locks and a 30-second fenced lease. It releases the DB transaction before GET and commits the result and receipt acknowledgement together. Logs contain an opaque receipt hash, a fixed code, and retry disposition/count when available—not provider payloads, errors, buyer data or authentication inputs. After exhaustion, inspect `last_code`, `retry_count`, and `exhausted` privately. After fixing the cause, a fresh signed receipt can retry, or an authorized operator can requeue only the exhausted receipt by its hash (clear `processed_at`, `lease_id`, `exhausted`; reset `retry_count` to zero and `next_attempt_at` to now). Do not modify the reserved attempt or reuse a successful receipt to recover an error.

### Handoff to Medusa completion

**`approved` means payment verified, not order placed or recorded as paid in Medusa.** The read-only [completion preflight](../apps/backend/src/modules/mercadopago-webhook/medusa-order.ts) looks up one `approved` attempt by `external_reference` and compares its immutable COP amount, cart context, line IDs/products/variants/quantities/prices, and buyer contact to the native cart. It checks Medusa's `order_cart` link directly; the presence of a link alone does not prove accounting succeeded. No HTTP route, scheduled completion job, or Medusa order/payment write is enabled by this preflight.

| Preflight code | What to check |
| --- | --- |
| `attempt_not_approved` | No eligible, durably approved attempt with both provider receipt identities. Do not use notifications or cart metadata as payment evidence. |
| `cart_snapshot_mismatch` | The cart is missing, completed without a link, or differs from the paid snapshot. Do not attach the payment to the edited cart. |
| `native_order_exists`, `native_payment_collection_exists` | Inspect existing native links privately. Do not place another order or replace an uncorrelated payment session. |
| `shipping_method_missing`, `shipping_profile_mismatch` | A shipping-required line needs a real selected Medusa method whose option satisfies its product profile. The current hosted calculation charges zero shipping; no shipping option is selected by this flow. |
| `manual_provider_not_enabled` | The active cart's region does not list `pp_system_default`. The local COP bootstrap deliberately creates that region with no payment providers. |
| `preflight_unavailable`, `preflight_checks_passed` | Reads failed with a sanitized code, or the checks passed at the time of the reads. Neither result changes payment state or authorizes a write. |

**Before enabling completion:** In a disposable Medusa/PostgreSQL fixture, use an approved synthetic receipt, a COP region with the system provider available only to the trusted completion path, and a real fixture shipping option selected before payment when the cart requires shipping. Keep the option consistent with the verified zero-shipping total; do not invent a method or disable fulfillment or inventory validation. Verify untrusted Store requests cannot initialize the manual payment path for these carts.

In installed Medusa 2.22.6, `createPaymentCollectionForCartWorkflow` creates the cart collection and `createPaymentSessionsWorkflow` checks that the provider is enabled in the active cart's region. `completeCartWorkflow` validates shipping profiles, reserves inventory, creates the native order and its links, then authorizes the payment session. The built-in system provider only authorizes locally; `capturePaymentWorkflow` is a separate local accounting step that also records an order transaction. A future writer must use the persisted receipt identities, recheck the snapshot under the checkout/cart mutation locks (or build from the snapshot), and use stable native correlation rather than an order metadata scan. Prove recovery on both sides of the `order_cart` write and between capture and its order transaction, with restart, rollback, and concurrent retries. Keep payment approval distinct from durable completion state and its diagnostics. Never log buyer contact or forward provider payloads to Medusa.

## Local fixture checks

Use [the local Postman collection](../postman/collections/mercadopago-webhook) only against an isolated local storefront and a fresh local inbox. Its signatures use the public test fixture key `synthetic-test-fixture-only`. The three requests expect `201`, `200`, and `401`; verify only one receipt exists afterward. For integration verification, also submit a valid notification with a body and no `Content-Type`, replay after setting `processed_at`, and check that disabling the inbox or removing the signing key produces `503`.

T2's [canonical GET fixtures](../apps/backend/src/lib/mercadopago/__tests__/order-status.unit.spec.ts) and [mocked transport checks](../apps/backend/src/modules/mercadopago-webhook/__tests__/reconciliation.unit.spec.ts) do not contact Mercado Pago. Before release, prove both migrations, competing workers, lease expiry and restart, atomic attempt/receipt writes, and the scheduled job on isolated PostgreSQL with a fake provider. Test missing currency proof, seller/amount/ID mismatches, 404, and stale delivery after approval. Do not run against a live account, payment, or production database for local verification.

The [Medusa preflight unit fixture](../apps/backend/src/modules/mercadopago-webhook/__tests__/medusa-order.unit.spec.ts) runs with `TEST_TYPE=unit` and the backend Jest config. It exercises reads with mocked Medusa and database adapters only; it does not establish native order creation, accounting, restart/replay of writes, or production readiness.
