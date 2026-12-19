import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const workflow = readFileSync(new URL("../.github/workflows/deploy-vps.yml", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const deployStep = workflow.split("- name: Deploy on the VPS\n")[1].split("\n      - name:")[0];
const run = deployStep.split("        run: |\n")[1].replace(/^ {10}/gm, "");
const sellerKey = "MERCADOPAGO_RECONCILIATION_SELLER_ID";
const keys = ["MERCADOPAGO_ACCESS_TOKEN", "MERCADOPAGO_WEBHOOK_SECRET", sellerKey];
const credentials = {
  MERCADOPAGO_ACCESS_TOKEN: "synthetic-access-token",
  MERCADOPAGO_WEBHOOK_SECRET: "synthetic-webhook-secret+/=",
  [sellerKey]: "123456789",
};

function simulateDeploy(t, env, { trackedFile = "", hasCompose = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "deploy-vps-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const production = join(dir, "infra", "production");
  mkdirSync(production, { recursive: true });
  mkdirSync(join(dir, "bin"));
  writeFileSync(join(production, ".env"), "BASE=untouched\n");
  writeFileSync(join(production, ".env.pasarela"), "MERCADOPAGO_ACCESS_TOKEN=stale\n");
  writeFileSync(join(dir, "bin", "git"), `#!/bin/sh
case "$1" in
  fetch|reset) exit 0 ;;
  cat-file) { test "$HAS_COMPOSE" = yes && test "$3" = FETCH_HEAD:infra/production/docker-compose.yml; } || test "$3" = "FETCH_HEAD:$TRACKED_FILE" ;;
  *) exit 2 ;;
esac
`, { mode: 0o755 });
  writeFileSync(join(dir, "bin", "docker"), `#!/bin/sh
printf '%s\n' "$*" >> compose-calls
if [ "$5" = infra/production/docker-compose.yml ] && [ "$6" = up ]; then
  cp infra/production/.env.pasarela overlay-at-up
fi
`, { mode: 0o755 });

  // Substitute the checkout path and emulate OpenSSH's remote login shell; never connect.
  const sshStub = `
export PATH="$PWD/bin:/usr/bin:/bin:$PATH"
ssh() {
  local remote_command="\${!#}"
  [[ "$remote_command" != *synthetic-* ]] || return 92
  if [[ "$remote_command" == 'bash -s' ]]; then
    sed 's|/opt/ferready/repo|.|' | bash -s
  else
    sh -c "\${remote_command/\\/opt\\/ferready\\/repo/.}"
  fi
}
`;
  const result = spawnSync(process.env.DEPLOY_TEST_BASH || "bash", ["-euo", "pipefail", "-s"], {
    cwd: dir, input: sshStub + run,
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, VPS_USER: "fixture", VPS_HOST: "fixture.invalid",
      TRACKED_FILE: trackedFile, HAS_COMPOSE: hasCompose ? "yes" : "no", ...env,
    },
    encoding: "utf8", timeout: 15_000,
  });
  assert.ifError(result.error);
  assert.equal(readFileSync(join(production, ".env"), "utf8"), "BASE=untouched\n");
  assert.equal(readdirSync(production).some((name) => name.startsWith(".env.pasarela.tmp.")), false);
  const overlayPath = join(production, ".env.pasarela");
  return { ...result, dir, overlay: readFileSync(overlayPath, "utf8"), mode: statSync(overlayPath).mode & 0o777 };
}

test("the deploy sends only named payment secrets and replaces the overlay before Compose starts", (t) => {
  const deployment = simulateDeploy(t, credentials);
  assert.equal(deployment.status, 0, deployment.stderr);
  const expected = keys.map((key) => `${key}=${credentials[key]}\n`).join("");
  assert.equal(deployment.overlay, expected);
  assert.equal(readFileSync(join(deployment.dir, "overlay-at-up"), "utf8"), expected);
  if (process.platform !== "win32") assert.equal(deployment.mode, 0o600);
  assert.equal(readFileSync(join(deployment.dir, "compose-calls"), "utf8"),
    "compose --env-file infra/production/.env -f infra/production/docker-compose.yml up -d --build\n" +
    "compose --env-file infra/production/.env -f infra/production/docker-compose.yml ps\n");
  for (const key of keys) {
    assert.ok(deployStep.includes(`${key}: \${{ secrets.${key} }}`));
    assert.equal((deployment.stdout + deployment.stderr).includes(credentials[key]), false);
  }
});

test("an unset secret removes the old value without blocking deployment", (t) => {
  const deployment = simulateDeploy(t, { MERCADOPAGO_COLLECTOR_ID: "987654321" });
  assert.equal(deployment.status, 0, deployment.stderr);
  assert.equal(deployment.overlay, keys.map((key) => `${key}=\n`).join(""));
});

test("a malformed secret aborts without printing it or changing the existing overlay", (t) => {
  const deployment = simulateDeploy(t, { ...credentials, MERCADOPAGO_ACCESS_TOKEN: "synthetic-rejected\nEXTRA=bad" });
  assert.notEqual(deployment.status, 0);
  assert.match(deployment.stderr, /Invalid format for MERCADOPAGO_ACCESS_TOKEN/);
  assert.doesNotMatch(deployment.stderr + deployment.stdout, /synthetic-rejected|EXTRA=bad/);
  assert.equal(deployment.overlay, "MERCADOPAGO_ACCESS_TOKEN=stale\n");
  assert.ok(!readdirSync(deployment.dir).includes("compose-calls"));
});

test("a nonnumeric reconciliation seller ID cannot replace the existing overlay", (t) => {
  const deployment = simulateDeploy(t, { ...credentials, [sellerKey]: "synthetic-not-a-seller-id" });
  assert.equal(deployment.status, 1);
  assert.equal(deployment.stderr.trim(), `Deploy aborted: Invalid format for ${sellerKey}.`);
  assert.doesNotMatch(deployment.stderr + deployment.stdout, /synthetic-not-a-seller-id/);
  assert.equal(deployment.overlay, "MERCADOPAGO_ACCESS_TOKEN=stale\n");
  assert.ok(!readdirSync(deployment.dir).includes("compose-calls"));
});

const existingError = "Deploy aborted: the target must contain the Compose file and must not track infra/production/.env.";
for (const [name, target, message] of [
  ["missing the Compose file", { hasCompose: false }, existingError],
  ["tracking .env", { trackedFile: "infra/production/.env" }, existingError],
  ["tracking .env.pasarela", { trackedFile: "infra/production/.env.pasarela" },
    "Deploy aborted: the target must not track infra/production/.env.pasarela."],
]) {
  test(`a deployment target ${name} is rejected before Compose starts`, (t) => {
    const deployment = simulateDeploy(t, credentials, target);
    assert.equal(deployment.status, 1);
    assert.equal(deployment.stderr.trim(), message);
    assert.equal(deployment.overlay, "MERCADOPAGO_ACCESS_TOKEN=stale\n");
    assert.ok(!readdirSync(deployment.dir).includes("compose-calls"));
  });
}
