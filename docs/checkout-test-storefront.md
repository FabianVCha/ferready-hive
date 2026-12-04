# Run the isolated test checkout

The `/checkout-test` page exercises hosted Mercado Pago Checkout Pro in a
dedicated sandbox. It does not use the selection list, demo cart, simulated
checkout or shared PDF. It is disabled by default and must not target production.

## Quick path

For the existing test VPS, use [GitHub-managed deployment configuration](mercadopago-checkout-pro.md).
The following process-variable instructions are for optional local development;
the deployment workflow supplies the VPS storefront flags and private backend URL.

1. Configure the isolated backend following its separate operator guide. The
   backend must independently enable its sandbox and validate test credentials,
   seller context, shipping coverage and native order completion.
2. Set **server-only** `CHECKOUT_TEST_ENABLED=1` and
   `CHECKOUT_TEST_BACKEND_URL=http://checkout-test-backend:9000` in the storefront
   runtime. Use the actual dedicated sandbox port. Do not use `NEXT_PUBLIC_*`
   variables or put provider credentials in storefront configuration.
3. Open `/checkout-test` directly. Use only test identities and test accounts.
   Select a backend-provided product and shipping option, enter test delivery
   details, then continue to Mercado Pago. Card entry happens only there.
4. Return to `/checkout-test?checkout_id=...` in the same browser. A provider return
   is not proof of payment: wait for backend verification and order completion.
   Print the clearly non-fiscal test receipt only after confirmation.

Without the exact enable value `1`, both the page and API return 404. The route is
dynamic and noindex/nofollow; no navigation entry is added. Existing storefront
flags and behavior remain unchanged.

## Active catalog test policy

The fourteen identified references in `data/project/first15-truper.json` display
COP 5,000, marked **TEST**, and **initial** test stock 10. These values come from
`data/project/checkout-test-policy.json`; the original informational JSON and
historical 45-product catalog are unchanged. The unidentified fifteenth reference
remains unavailable. Initial stock is not current availability and is never a
promise that ten units remain after purchases.

When the storefront server has exactly `CHECKOUT_TEST_ENABLED=1`, each test product
offers an explicit `/checkout-test?sku=checkout-test-<reference>` link. Otherwise
it explains that test checkout configuration is pending and offers no disabled
checkout link. The selection cart remains precommercial: no reservation or charge;
its demo purchase handler is not activated.

Selection-cart rows label their displayed unit prices and line amounts as TEST,
with initial stock explicitly distinguished from current availability. These are
not commercial quotes or payable totals. The cart still cannot start a purchase,
reserve stock or charge; its selection summary and printing remain precommercial.
Product care guidance describes the separate server-validated test checkout only
when test metadata exists; legacy informational and demo copy remains unchanged.

The SKU hint is captured before URL cleanup and checked only against the HTTP
server catalog. Unknown hints are ignored, owned checkout recovery takes priority,
and hints never submit a form or authorize a price. The form shows current native
`available_quantity`, caps quantity at `min(10, available_quantity)`, and disables
out-of-stock purchase. Stock is checked again by the backend; a displayed value
does not reserve units. The backend also supplies shipping and all payable amounts.

## HTTP boundary

| Browser endpoint | Dedicated backend endpoint | Contract |
| --- | --- | --- |
| `GET /api/checkout-test` | `GET /checkout-test/catalog` | Test catalog and delivery options; establishes guest ownership |
| `POST /api/checkout-test` | `POST /checkout-test/start` | `Idempotency-Key`; items, email, shipping address, delivery option |
| `GET /api/checkout-test/sessions/:checkout_id` | `GET /checkout-test/sessions/:checkout_id` | Owned status and completed-order receipt |

For the acknowledged test VPS, set `CHECKOUT_TEST_RUNTIME=vps-test`; this additionally
permits exactly `http://backend:9000`. The public signed notification proxy is
`POST /api/checkout-test/notifications`; it forwards only the notification body,
`data.id`, `x-request-id`, and `x-signature` to the private backend. No buyer cookie
or browser origin is required for this server callback. The backend verifies HMAC
and authoritative payment state; the proxy never declares a payment approved.

The explicit backend URL is mandatory: there is **no `MEDUSA_BACKEND_URL`
fallback**. Only `localhost`, `127.0.0.1`, `[::1]`, and the Docker service
`checkout-test-backend` are accepted over HTTP/HTTPS. Credentials, paths, queries
and fragments in that base URL are rejected. Upstream redirects are not followed.
Operators must ensure a loopback port really belongs to the isolated backend;
hostname restriction alone cannot establish database or provider isolation.

Requests contain no prices or return URLs. Address fields are `first_name`,
`last_name`, `address_1`, `city`, `postal_code`, `country_code=co`, `phone`, with
optional `province` and `address_2`. Unknown fields, duplicate SKU lines, unsafe
identifiers, empty shipping options, multiple product lines and quantities outside 1–10 are rejected
before contacting the backend. The backend remains authoritative for SKU
availability, shipping coverage, prices and totals.

Responses require `environment:test`, `currency_code:cop` and integer minor-unit
money. Catalog items require `available_quantity` (nonnegative integer) and
`initial_stock:10`. Receipt and summary lines are unchanged and do not require
availability fields. Fixture SKUs are `checkout-test-<reference>`; payable prices
come only from HTTP catalog data, never the visual overlay. COP 5,000 is `500000` minor units and is
formatted by dividing by 100. Response projection strips extra fields, validates
line arithmetic and totals, and rejects a paid status without a matching receipt
and nonempty native `order_id`. Processing may have `summary:null` before the cart
is ready. Refunded/disputed states may retain a matching historical receipt, but
only paid states allow printing.

## Ownership and failure handling

- A server-generated 32-byte random token lives in a separate HttpOnly,
  SameSite=Lax session cookie scoped to `/api/checkout-test`; production adds
  Secure. Only that cookie becomes `x-checkout-test-token` upstream. Browser
  authorization/token headers are not forwarded. Backend ownership checks must
  hash and verify the token; knowing a checkout identifier is not authorization.
- POST requires the request's exact same-origin `Origin`, JSON content type and
  an idempotency key. No CORS permissions are introduced. Every proxy response
  uses `no-store`, `noindex, nofollow` and `no-referrer`.
- Request bodies are streamed with a 16 KiB cap; upstream responses have a
  128 KiB cap. A ten-second server deadline covers reads and fetch. The client
  uses a twelve-second deadline, aborts on unmount, polls at most twenty times
  with three-second intervals, then offers manual status refresh.
- Errors always have `{error:{code,message,retryable}}`. Public codes are
  `invalid` (400), `unauthorized` (401), `not_found` (404), `conflict` (409) and
  `unavailable` (503). Backend diagnostic messages and secrets are never relayed.
  A processing 409 preserves `retryable:true`; 503 represents an unknown result,
  not a proven payment failure.
- The operation key is stored as an opaque ID before dispatch and restored after
  reload. Unknown results block changed input; backend payload binding prevents
  duplicate operations after reload. No delivery data or payload digest is stored.
  Only an explicit backend `400 invalid_input` proves rejection before checkout
  creation and releases that key for form correction. Generic 400s and transport
  errors remain uncertain. After success only the checkout ID remains stored.
- After start, only the opaque checkout identifier is saved in sessionStorage.
  Reloads and provider returns query backend truth with the owner cookie. Query
  payment claims are discarded; no personal details are included in return URLs,
  logs or browser storage. Blocked storage still permits same-browser return-URL
  recovery. A different browser or missing cookie cannot recover ownership.
- Pending/processing states explain delayed notifications and discourage duplicate
  payment. Failed, cancelled, expired, refunded and disputed states are distinct;
  only verified `paid` exposes printing. An explicit new test resets the client
  operation after a terminal status. Backend extensions must retain these receipt
  invariants or coordinate a contract change.

Redirects must be HTTPS, with no credentials, custom port or fragment, and match
`www.mercadopago.com.co/checkout/` or `www.mercadopago.com/mco/checkout/`. Both server and
client validate this. The returned `init_point` supports Checkout Pro but is **not
evidence of test mode**; the dedicated backend must verify test context. No
arbitrary host or suffix match is accepted.

## Verification and remaining proof

Run in `apps/storefront`, in order:

```text
node --test tests/checkout-test*.test.mjs tests/catalog-test-policy.test.mjs
npm test
npm run lint
npm run build
```

Deterministic tests invoke the real Request/Response route handlers with mocked
fetch, the client controller with mocked transport/storage, and server/rendered
component boundaries with minimal Next/client mocks. They cover default-off
behavior, cookie security, tampering/CSRF, secret projection, owned routing,
idempotent retries, redirect rejection, bounded polling/stream cancellation,
return-claim distrust, receipt gating and escaped rendering. They do not prove
the backend's actual persistence, provider behavior or native Medusa order flow.

Browser layout/interaction checks, a real cross-server sandbox checkout and
notification reconciliation remain pending operator-supplied test credentials and
an independently authorized HTTPS endpoint. No browser dependency is installed,
no API credentials are accessed, and no provider operation is performed here.

### Implementation slices for parent-owned commits

1. Secure sandbox HTTP boundary: contract, proxy, route handlers and route tests.
2. Isolated checkout/status client: controller, page, local CSS, UI and rendered
   boundary tests, together with this operating guide. Keep client-controller
   test cases with this slice when splitting the combined test file.

## Direction contract

Operate-mode extension, not a storefront redesign. The page answers “Can this
test payment be verified?” using the existing Ferready paper/metal/navy palette,
inherited typography and a restrained two-column product/delivery form. On
phones, fields and panels stack with 44 px controls. The paid-order status and
non-fiscal receipt replace the form after return; no decorative imagery, hero
animation or new global tokens are introduced. Existing navigation, selection,
demo, production catalog and PDF stay untouched. Visual browser verification
remains pending; no generated design artifacts or unobserved visual verdicts are
claimed.
