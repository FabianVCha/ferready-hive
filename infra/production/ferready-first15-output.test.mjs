import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const { products } = JSON.parse(readFileSync(new URL("../../data/project/first15-truper.json", import.meta.url)));
const release = "a".repeat(40);
const hash = "b".repeat(64);
const rows = products.map(({ reference, handle }, index) =>
  `${reference} ${handle}: ${index ? "create; draft; none" : "update; draft; 200000"} → 350000 COP`);
const preview = [
  `Catalog: preview | 350000 COP | release ${release}`,
  ...rows,
  "Create: 13 | Update: 1 | Unchanged: 0",
  "Drafts awaiting the selection marker: 14",
  `Reviewed plan SHA-256: ${hash}`,
].join("\n");

function verify(input, mode = "preview") {
  return spawnSync(process.execPath, [
    fileURLToPath(new URL("./ferready-first15-output.mjs", import.meta.url)), mode, release,
  ], { input, encoding: "utf8" });
}

test("prints exactly the reviewed 14-row preview, discarding unrelated CLI output", () => {
  const result = verify(`{"message":"startup"}\n${preview}\n{"message":"finished"}\n`);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, `${preview}\n`);
});

for (const [name, output] of Object.entries({
  "empty stdout": "",
  "partial rows": preview.replace(`${rows[0]}\n`, ""),
  "wrong SKU": preview.replace(products[0].reference, "99999"),
  "wrong handle": preview.replace(products[0].handle, "unapproved-handle"),
  "duplicate row": preview.replace(rows[1], rows[0]),
  "wrong release": preview.replace(release, "c".repeat(40)),
  "wrong summary": preview.replace("Create: 13", "Create: 14"),
  "missing hash": preview.replace(`Reviewed plan SHA-256: ${hash}`, ""),
  "invalid hash": preview.replace(hash, "not-a-hash"),
  "ambiguous hash": `${preview}\nReviewed plan SHA-256: ${"c".repeat(64)}`,
})) {
  test(`rejects ${name} with no reviewable stdout`, () => {
    const result = verify(output);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
  });
}

test("apply requires explicit Medusa verification after its 14-row result", () => {
  const apply = preview.replace("Catalog: preview", "Catalog: apply").split("\n").slice(0, -2).join("\n");
  assert.equal(verify(apply, "apply").status, 1);
  assert.equal(verify(`${apply}\nVerified 14 draft prices in Medusa.`, "apply").status, 0);
});
