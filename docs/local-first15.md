# Local first15 catalog

The visible selection contains 14 confirmed references and one pending hose.
Original photographs and generated assets are local-only, not Git artifacts.

## Restore the images

Owner-supplied originals live in `data/research/primeros-15-truper/`.
Both that directory and `apps/storefront/public/project/products/` are ignored.
On Windows, generate the images with explicit UTF-8 to preserve Spanish text:

```powershell
python -m venv data/research/.venv-first15
data/research/.venv-first15/Scripts/python.exe -m pip install Pillow numpy
data/research/.venv-first15/Scripts/python.exe -X utf8 scripts/prepare-first15-truper.py data/research/primeros-15-truper
node --test apps/storefront/tests/first15-truper.test.mjs
```

Expected result: 14 products, 53 WebP images and one pending slot. The generated
JSON should not change when regenerating the same supplied batch. Neither
source photographs nor generated images should be staged for a commit.

## Synchronize local Medusa at COP 10,000

Run from the repository root with the local `hive-web-db` Docker container
already initialized. The launcher uses only `127.0.0.1:55433/ferready_hive`,
overrides inherited database credentials and requires that exact loopback
Docker binding. It refuses the test-price context in production mode.

```powershell
node scripts/local-ferready-backend.mjs first15-preview
node scripts/local-ferready-backend.mjs first15-check <reviewed-sha256>
node scripts/local-ferready-backend.mjs first15-apply <reviewed-sha256>
node scripts/local-ferready-backend.mjs first15-preview
node scripts/local-ferready-backend.mjs dev
```

Copy the SHA-256 from preview into check/apply. A changed plan is rejected
before writes; after apply a new preview should show 14 unchanged drafts.
Only the 14 visible reference/SKU pairs are synchronized; unrelated products
are retained. Existing first15 products must be unambiguous approved drafts.
Existing product IDs, variant IDs, sales channels and non-COP prices remain
unchanged. Newly created products use storefront images on localhost:8000.

The local backend must run through this launcher to accept the COP 10,000
selection prices. Restart an existing development server explicitly if it was
started without that context. The production entrypoint retains its original
release/image/origin checks and COP 350,000 contract.

This does not enable checkout or real charges. The frontend still uses its
informational selection flow and does not display these backend test prices.
The hose remains pending until its reference and assets are supplied.

For the next local phase, see [the native Medusa cart](local-medusa-cart.md).
Its preparation publishes the local references. After that, the draft-only
first15 price synchronization intentionally refuses to run on those products.
