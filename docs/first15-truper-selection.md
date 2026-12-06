# First Ferready product selection

The active informational storefront reads `data/project/first15-truper.json`.
It contains the 14 identified references supplied in the owner's
`primeros-15-truper` batch. The fifteenth slot, the lavatory hose, is pending:
it has no invented SKU, brand, image, price, or product route.

`data/approved/catalog.json` remains the historical 45-reference dataset.
This selection does not delete, publish, import, or update Medusa records.
Prices and availability remain unconfirmed by default; online purchase stays disabled.
Adding these references to the persisted quotation selection is also disabled
until the backend has been explicitly synchronized. Existing saved selections
are not deleted.

## Optional cart quote

Enable the storefront quote with server-side settings only:

| Setting | Value |
| --- | --- |
| `FERREADY_COMMERCE_QUOTE_ENABLED` | `1` |
| `FERREADY_COMMERCE_REGION_ID` | The Medusa region serving Colombia in COP |
| `FERREADY_COMMERCE_SALES_CHANNEL_ID` | The single expected sales channel |
| `MEDUSA_PUBLISHABLE_KEY` | The key scoped to that channel |
| `MEDUSA_BACKEND_URL` | The explicit Medusa origin, with no URL path |

The storefront reads the saved selection through its existing guest cookie,
maps approved slugs to references, and calls `POST /store/commerce/quote`
server-to-server. Only an exact, complete quote is shown for the current
selection. Prices and validated quantities are a merchandise snapshot; there
is no stock reservation, shipping quote, final payable total or payment link.
From a current quote the shopper can prepare a native guest cart. The
storefront re-reads the saved selection before creation, uses the same
idempotency key for an unchanged selection in that browser, and revalidates
the owned cart on return. Losing the guest cookies loses access to that cart.
The draft-only first-15 policy for adding to saved selections remains separate
from Medusa's eligibility for a commercial quote.

### Direct product pilot

To verify the independent product-to-cart path locally, set
`FERREADY_COMMERCE_PILOT_SLUG=104412-a12-rot-1` in addition to the settings above.
Use the disposable Medusa fixture's settings and set `STOREFRONT_ORIGIN` to the
exact loopback storefront origin. The direct path starts at
`/p/104412-a12-rot-1` and opens `/carrito/comercial` after preparation. It does
not depend on the selection API or share its cart. It shows a price only for
the quantity Medusa verified, then compares the current price before preparing
the cart. The other approved PDPs retain their existing behavior.

#### Browser verification

Start the disposable fixture as described in the
[backend pilot instructions](../apps/backend/src/api/README.md). Run `npm run
build` in `apps/storefront`, then use the documented storefront environment
with `npm run start -- --hostname 127.0.0.1` so the probe can check `Secure`
cookies. With Playwright and Chromium available, run this from
`apps/storefront`, using the `unitAmountMinor` value from the fixture:

```bash
STOREFRONT_URL=http://127.0.0.1:8000 \
  PILOT_FIXTURE_UNIT_AMOUNT_MINOR=27000000 \
  node tests/browser-commerce-pilot.probe.cjs
```

Set `PLAYWRIGHT_MODULE` if Playwright is installed separately. To also verify
repricing, set `PILOT_FIXTURE_DB_CONTAINER` to the full ID of this run's
disposable PostgreSQL container; the probe changes the test product's price.

## Source and media

- `first15-truper-provenance.json` records original filenames, source SHA-256
  hashes, photo/illustration classification, and the supplied verification claim.
  That claim is not a new independent manufacturer verification.
- `first15-truper-scenes.json` assigns exact-model scene media and individually
  supplied component illustrations for the three drills.
- All 53 supplied images are available in each product's gallery. Derived WebP
  files preserve aspect ratio and native alpha. Only near-white backgrounds
  connected to the image boundary are removed; enclosed product labels remain.
- Source JSON and source images are never edited. Component quantities come
  from each supplied `includes` array, not from image count or gallery order.
- The original four-stage journey and home motion remain in place. Home product
  references and search links now address this selection.

Regenerate from the owner's local source directory:

```bash
python scripts/prepare-first15-truper.py /absolute/path/to/primeros-15-truper
```

An optional second argument generates the same derived files inside a separate
checkout. Each checkout owns its JSON and images; no cross-worktree symlink is
required. Generate all files before restarting its development server.

## Verification

```bash
cd apps/storefront
npm test
npm run lint
npm run build
STOREFRONT_URL=http://localhost:8000 node tests/browser-first15-truper.probe.cjs
```

The browser probe expects Playwright and Chromium to be available. Set
`PLAYWRIGHT_MODULE` if Playwright is installed outside the storefront.
The unit suite always validates media references and provenance. It checks the
physical files when the first-selection media directory is available.

The browser probe checks the homepage, 15 catalog slots, all 14 detail routes at
1440/390/320 pixels, four reversible phases, reduced motion, console errors,
and failed local requests. A stopped selection-cart service causes the strict
probe to fail with `/api/selection-cart` 503; that is not a hydration or media
failure and is not silently ignored.
