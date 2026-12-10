# Local first15 catalog
Move owner-supplied assets into ignored project storage and synchronize the visible references with local Medusa at COP 10,000.
Branch: feat/payment-gateway. Delivery: ask-on-risk; forecast ~300 authored lines. Checks: Node tests, backend Jest, storefront test/lint/build, isolated verifier.

## Specs
- S1: "Comenzando por las imagenes estan todas en esta carpeta: \"C:\Users\ljuan\OneDrive\Escritorio\Proyectos\referencias\Ferready\primeros-15-truper\"" and "muevela sal proyecto has que el .gitignore las ignore auqnue creo que ya hay algo implementado ahi". Move the original batch into ignored project storage; generate and verify every referenced image without committing binaries.
- S2: "luego hagamos qeu el catalogo visible first 15 y el de medusa tengan las mismas referencias para poder revsiar los pagos y fija los precios en 10 mil pesos". Synchronize the 14 identified visible references to local Medusa with a COP 10,000 base price; preserve unrelated historical products. Assumption: prices are local test data, not a production pricing change. Preserve the existing selection UX; real payment enablement is not part of this unit.

## Tasks
- T1 [S1] inline, verified; moved 72 original files with identical SHA-256 hashes; generated all 53 referenced images; 7/7 first15 tests passed; commit pending. No runnable RED for asset movement; structural checks apply.
- T2 [S2] inline, pending; local-only reviewed catalog sync and eligibility, tests and documentation; commit pending. Independent verification required for stored prices and eligibility guards (risk items 1, 2, 3).

## Log
- L1 (2026-12-10): User request verbatim: Comenzando por las imagenes estan todas en esta carpeta:
  "C:\Users\ljuan\OneDrive\Escritorio\Proyectos\referencias\Ferready\primeros-15-truper"
  muevela sal proyecto has que el .gitignore las ignore auqnue creo que ya hay algo implementado ahi, luego hagamos qeu el catalogo visible first 15 y el de medusa tengan las mismas referencias para poder revsiar los pagos y fija los precios en 10 mil pesos
- L2: Existing .gitignore covers data/research/ and generated storefront product images. Preserve pre-existing dirty files: apps/storefront/next-env.d.ts, infra/.env.example, infra/production/.env.example and apps/backend/static/. Existing services already listen on 8000/9000; do not terminate unidentified processes. Docker hive-web-db binds loopback 55433. Python lacks Pillow and NumPy. First15 production price/guards remain unchanged; add explicit local context. Mapping delegated because evidence exceeded inline budget; implementation stays inline without a writer trigger. Engram mirror pending.
- L3: T1 moved 72 files into data/research/primeros-15-truper and verified unchanged hashes. Installed image dependencies only in ignored local venv. Initial generation exceeded a 30s command limit; rerun finished. Windows locale output changed JSON encoding, corrected by regenerating with -X utf8; all three generated JSON files now exactly match HEAD. All 53 image paths exist and both asset roots are ignored. First15 focused tests: 7 passed. Rollback: move originals back if explicitly requested; tracked change only documents ignored asset restoration.
