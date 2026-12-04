# Configure Checkout Pro on the existing test VPS

This feature provides hosted Mercado Pago Checkout Pro at `/checkout-test` while
preserving the informational catalog and demo checkout. Only Colombian test seller
accounts and payments reporting `live_mode:false` are accepted. No live purchases
are enabled by changing credentials.

Payment configuration is managed from GitHub; no interactive VPS access is needed
for normal payment configuration changes. A future deployment creates a private
`infra/production/.env.pasarela` without replacing the existing base `.env`.
No real credentials or remote operations were used while preparing this change.

## 1. Configure GitHub, not the VPS

In `FabianVCha/ferready-hive`, open **Settings > Secrets and variables > Actions**.
Under **Secrets**, add:

| Secret | Value |
| --- | --- |
| `MERCADOPAGO_ACCESS_TOKEN` | Access Token for the Colombian test seller context |
| `MERCADOPAGO_WEBHOOK_SECRET` | Signing secret from this application's payment Webhooks |

Under **Variables**, configure:

| Variable | Value / default |
| --- | --- |
| `CHECKOUT_TEST_ENABLED` | Set `1` when ready; missing defaults safely to `0` |
| `CHECKOUT_TEST_RUNTIME` | `vps-test` (also the default) |
| `MERCADOPAGO_TEST_SELLER_ID` | Numeric User ID of the test seller; required when enabled |
| `CHECKOUT_TEST_BACKEND_PUBLIC_URL` | `https://ferready.odelza.com` (default) |
| `CHECKOUT_TEST_STOREFRONT_URL` | `https://ferready.odelza.com` (default) |

Keep the existing `VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY` and `VPS_KNOWN_HOSTS`
deployment secrets. No database, JWT or cookie values need to be duplicated in
GitHub. This workflow reads repository/organization configuration; it does not
currently select a GitHub Environment. Environment-scoped values alone will not
be read unless a future reviewed workflow explicitly selects that environment.

Use the application/test seller and buyer described by the **Checkout Pro via
Preferences** test guide. The seller must match `/users/me`, `site_id:MCO`, and
`tags:test_user`. A token prefix alone does not prove test mode. Never substitute
real seller credentials to bypass this guard. The MCP sign-in is separate from
these runtime credentials.

## 2. What deployment does automatically

1. Run payment tooling tests before contacting the server.
2. Read declared GitHub values through step environment variables, never embed
   secret expressions in shell source. `scripts/pasarela-env.mjs` validates only
   seven allowlisted payment fields and creates a mode-0600 runner file.
3. Transfer file bytes over the existing verified SSH connection via stdin into
   a private same-directory staging file. Credentials are not SSH arguments or
   shell code. An interrupted transfer does not activate the new configuration.
4. Refuse Git targets that track the base, active or staged private environment
   files. Fetch/reset the intended main revision without replacing the base file.
5. Require the existing base `.env`, then activate the complete overlay using a
   same-directory rename. The deploy SSH user needs write access to the existing
   `infra/production` directory; this permission was not verified remotely.
6. Run Compose with `--env-file infra/production/.env` followed by
   `--env-file infra/production/.env.pasarela`. Later payment values override old
   payment entries in the base file; unrelated database/JWT/cookie settings stay.
7. Initialize schema and, only when enabled, checkout fixtures before starting the
   backend. The runner payment file is removed even if deployment fails.

The overlay's absolute VPS path is
`/opt/ferready/repo/infra/production/.env.pasarela`. Its pending file is private and
not active. Both are ignored by Git; private environment files are excluded from
Docker build context. Do not upload them as artifacts, run `cat` on them in CI,
enable shell tracing, or paste `docker compose config` output containing secrets.

Backend and migration containers receive the payment secrets. The storefront
receives only enable/runtime flags and `http://backend:9000`. Tokens/signing
secrets never belong in `NEXT_PUBLIC_*`, build arguments or frontend code.
An enabled deployment missing a credential, seller ID, valid HTTPS origin or exact
test runtime fails before SSH. Credential prefixes do not select the environment;
actual test seller/payment verification still happens in the backend. Unexpected
whitespace or unsafe credential characters are rejected without logging values.

Initialization creates fourteen isolated test-prefixed
copies of the identified project references. Each costs COP 5,000 and starts with
10 units. Shipping remains COP 5,000 and taxes are disabled for these fixtures;
one unit totals COP 10,000. Policy lives in
`data/project/checkout-test-policy.json`. Existing levels are never replenished
on initializer rerun, and historical draft records are not republished or repriced.
Current availability is read from native Medusa inventory; static storefront
labels explicitly describe initial test stock, not a live stock guarantee.
The unidentified reference remains unavailable. Purchases use the separate
test checkout, one selected SKU per operation; the quote-selection cart does not
become a commercial cart. Product links preselect a validated server-catalog SKU
only when checkout is enabled and never override a recovered checkout.

The existing `/opt/ferready/repo/infra/production/.env` remains the source of base
application configuration. If it is absent, a server administrator must bootstrap
it once; this workflow deliberately cannot invent database passwords. Do not change
`POSTGRES_DB`: explicit VPS test mode expects `db:5432/ferready`, authorized only
because the operator confirmed this existing database is test.

## 3. Public notification URL

In [Your integrations](https://www.mercadopago.com.co/developers/panel/app), configure
payment Webhooks for the same test application:

```text
https://ferready.odelza.com/api/checkout-test/notifications
```

The existing storefront origin forwards `data.id`, `x-request-id`, `x-signature`
and body to private `/checkout-test/notifications`. Backend HMAC, merchant, test
environment, amount/currency/reference checks remain authoritative. No new public
backend port or Cloudflare route is needed, provided this existing domain exposes
the Next API route without an interactive access challenge. That reachability
must be checked on the VPS; it was not observed locally.

## 4. Deployment and purchase acceptance

Changes must reach `main` through a PR under repository policy. No push, merge or
deployment has been performed by the assistant. Main triggers deployment; after
changing GitHub values, use **Actions > Deploy to VPS > Run workflow** on main to
apply them again. Changing a secret alone does not trigger or update containers.

Watch the validation, staging, deployment and health steps in GitHub. Missing
required settings stop before SSH; server/migration errors stop the job visibly.
Atomic file replacement is not whole-application/database rollback: a later build
or migration failure still requires investigation. Do not delete the database
volume or payment uncertainty records. Once deployment succeeds, open:

```text
https://ferready.odelza.com/checkout-test
```

Use a separate test buyer/private browser session and test cards. Card entry
happens only on Mercado Pago. Returning to Ferready is not proof of payment:
wait for a verified native order and receipt. Check approved, rejected, pending,
rejected-then-approved, repeated notifications and refresh. Unknown preference
outcomes require operator reconciliation, not another blind payment attempt.

The page is disabled/noindex by default and unlinked. The normal selection list
still cannot purchase. A non-fiscal test receipt appears only for verified paid
orders; refunds/disputes are not paid. No automatic refund, shipment or invoice
delivery is implemented.

## 5. Automated proof and remaining checks

CI now includes backend unit tests and
`node --test scripts/pasarela-env.test.mjs scripts/pasarela-deploy.test.mjs scripts/checkout-test-deployment.test.mjs`.
These validate rejected input preserves an existing overlay/base file, credential
redaction, default-off behavior, layered Compose values and secret projection using
fake credentials without starting services or contacting Mercado Pago. A missing
Docker CLI is reported as a skip, not proof of the resolved Compose contract.
Actual workflow shell is exercised with SSH/Git/Docker intercepted locally. The
POSIX symlink/mode subtest is skipped on Windows and runs on Ubuntu CI; a Windows
pass does not independently establish those Linux filesystem outcomes.

Application gates: storefront `npm test`, `npm run lint`, `npm run build`; backend
`npm run test:unit` (POSIX) or Jest with TEST_TYPE=unit in PowerShell,
`npm run typecheck`, `npm run build`. Automatic unit tests do not establish actual
database migrations, inventory reservations, native order completion, network
notification delivery or purchases. These remain operator VPS acceptance checks.

## Disable, rotate and future production

- Disable: set repository variable `CHECKOUT_TEST_ENABLED=0` and run deployment.
  The workflow updates its payment-only file; it does not remove the base `.env`
  or erase pending purchases.
- Rotate: update the relevant GitHub Secret, then run deployment. Never paste a
  replacement into workflow YAML or edit the generated VPS overlay by hand.
- Production: this implementation intentionally rejects `runtime=production`,
  real sellers and `live_mode:true`. A separate reviewed change must configure
  real commerce, account/environment selection, notifications and operational
  controls. Storing a production token in the current secret does not authorize
  live payments or bypass those checks. Separate GitHub Environments can be added
  at that time; no automatic switch is implemented here.

## API references

- `POST https://api.mercadopago.com/checkout/preferences`: create hosted checkout.
- `GET https://api.mercadopago.com/v1/payments/{id}`: verify authoritative payment.
- `GET https://api.mercadopago.com/users/me`: verify configured test seller.
- [Preferences guide](https://www.mercadopago.com.co/developers/es/docs/checkout-pro-preferences/overview)
- [Notifications](https://www.mercadopago.com.co/developers/es/docs/checkout-pro-preferences/payment-notifications)
- [Test purchases](https://www.mercadopago.com.co/developers/es/docs/checkout-pro-preferences/integration-test/test-purchases)
- [Backend details](checkout-test-backend.md) and [storefront details](checkout-test-storefront.md).
