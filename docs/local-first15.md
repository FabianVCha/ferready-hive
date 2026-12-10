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
