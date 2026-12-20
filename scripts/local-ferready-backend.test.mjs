import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

test("commerce preparation rejects extra arguments before accessing Docker", () => {
  const run = spawnSync(process.execPath, ["scripts/local-ferready-backend.mjs", "commerce-prepare", "unexpected"], { encoding: "utf8", env: { ...process.env, PATH: "" } });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /Use commerce-prepare without additional arguments/);
});

test("the existing first15 reviewed argument guard remains unchanged", () => {
  const run = spawnSync(process.execPath, ["scripts/local-ferready-backend.mjs", "first15-check"], { encoding: "utf8", env: { ...process.env, PATH: "" } });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /Use first15-preview, or first15-check\/apply <reviewed-sha256>/);
});
