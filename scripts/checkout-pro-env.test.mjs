import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const base = {
  MERCADOPAGO_ACCESS_TOKEN: "synthetic-token",
  MERCADOPAGO_WEBHOOK_SECRET: "synthetic-signature-secret",
  MERCADOPAGO_COLLECTOR_ID: "1234",
  STOREFRONT_ORIGIN: "https://shop.example.test",
};
const dotenv = (values) => Object.entries(values).map(([key, value]) => `${key}=${value}\n`).join("");

test("local startup loads only checkout settings and stays off, even without an overlay", async () => {
  const { readLocalCheckoutEnv } = await import("./checkout-pro-env.mjs");
  const scratch = mkdtempSync(join(tmpdir(), "ferready-checkout-"));
  const path = join(scratch, ".env.pasarela");
  try {
    assert.deepEqual(readLocalCheckoutEnv(path), { FERREADY_CHECKOUT_MODE: "off" });
    const config = dotenv({ ...base, DATABASE_URL: "not-allowed", FERREADY_CHECKOUT_MODE: "live" });
    writeFileSync(path, config);
    assert.deepEqual(readLocalCheckoutEnv(path), { ...base, FERREADY_CHECKOUT_MODE: "off" });
    assert.throws(() => readLocalCheckoutEnv(path, "test"), /Checkout test requires a TEST- access token/);
    const key = "TEST-fixture-checkout";
    for (const source of [{ FERREADY_MERCADOPAGO_TEST_ACCESS_TOKEN: key }, { MERCADOPAGO_ACCESS_TOKEN: key }]) {
      writeFileSync(path, dotenv({ ...base, ...source, FERREADY_CHECKOUT_MODE: "live" }));
      assert.deepEqual(readLocalCheckoutEnv(path, "test"), {
        FERREADY_CHECKOUT_MODE: "test", FERREADY_MERCADOPAGO_TEST_ACCESS_TOKEN: key,
        MERCADOPAGO_ACCESS_TOKEN: "", MERCADOPAGO_WEBHOOK_SECRET: "", MERCADOPAGO_COLLECTOR_ID: "",
      });
    }
    writeFileSync(path, config);
    assert.equal(readFileSync(path, "utf8"), config);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("only the dev child receives the fixture, after the local database guard", () => {
  const scratch = mkdtempSync(join(tmpdir(), "ferready-launch-"));
  try {
    const app = join(scratch, "apps/backend");
    const cliDir = join(app, "node_modules/@medusajs/cli");
    mkdirSync(join(scratch, "scripts"));
    mkdirSync(cliDir, { recursive: true });
    for (const name of ["local-ferready-backend.mjs", "checkout-pro-env.mjs"]) {
      copyFileSync(`scripts/${name}`, join(scratch, "scripts", name));
    }
    const overlay = dotenv({ ...base, DATABASE_URL: "must-not-override", FERREADY_CHECKOUT_MODE: "live" });
    const fixture = join(app, ".env.pasarela");
    writeFileSync(fixture, overlay);
    const keys = [...Object.keys(base), "DATABASE_URL", "FERREADY_CHECKOUT_MODE", "FERREADY_MERCADOPAGO_TEST_ACCESS_TOKEN"];
    const childView = `Object.fromEntries(${JSON.stringify(keys)}.map(key => [key, process.env[key]]))`;
    writeFileSync(join(cliDir, "cli.js"), `process.stdout.write(JSON.stringify(${childView}));`);
    // Stub Docker inside the scratch Node process so it never reads the real container.
    writeFileSync(join(scratch, "fake-docker.cjs"), `delete process.env.NODE_OPTIONS;
      require('node:child_process').execFileSync = () => {
        if (process.env.FIXTURE_NO_INSPECT) throw Error('Unexpected Docker inspection');
        if (process.env.MERCADOPAGO_ACCESS_TOKEN) throw Error('Overlay leaked to launcher');
        return JSON.stringify([{NetworkSettings:{Ports:{'5432/tcp':[{HostIp:process.env.FIXTURE_IP,HostPort:'55433'}]}},Config:{Env:['POSTGRES_USER=fixture','POSTGRES_PASSWORD=fake']}}]);
      }; require('node:module').syncBuiltinESMExports();`);
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(SystemRoot|windir|TEMP|TMP|HOME|USERPROFILE)$/i.test(key)));
    const launch = (command, ip = "127.0.0.1", extra = {}) => spawnSync(process.execPath, ["scripts/local-ferready-backend.mjs", command], {
      cwd: scratch, encoding: "utf8", env: { ...env, NODE_OPTIONS: "--require ./fake-docker.cjs", FIXTURE_IP: ip, ...extra },
    });
    const database = { DATABASE_URL: "postgres://fixture:fake@127.0.0.1:55433/ferready_hive" };
    for (const [command, expected] of [["dev", { ...base, ...database, FERREADY_CHECKOUT_MODE: "off" }], ["migrate", database]]) {
      const result = launch(command);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stderr, "");
      const [notice, child] = result.stdout.split(/\r?\n/, 2);
      assert.equal(notice, `Using local ferready_hive on 127.0.0.1:55433 (${command}).`);
      assert.deepEqual(JSON.parse(child), expected);
    }
    for (const nodeEnv of [{}, { NODE_ENV: "production" }]) {
      const invalidPreview = launch("dev", "127.0.0.1", {
        ...nodeEnv, FERREADY_CHECKOUT_MODE: "preview", FIXTURE_NO_INSPECT: "1",
      });
      assert.equal(invalidPreview.status, 1);
      assert.equal(invalidPreview.stdout, "");
      assert.match(invalidPreview.stderr, /Error: Checkout preview requires NODE_ENV=development/);
      assert.match(invalidPreview.stderr, /^file:\/\/\/[^\r\n]+\/scripts\/local-ferready-backend\.mjs:79\r?\n    throw new Error\("Checkout preview requires NODE_ENV=development"\);\r?\n/);
      assert.equal(readFileSync(fixture, "utf8"), overlay);
    }
    const preview = launch("dev", "127.0.0.1", { NODE_ENV: "development", FERREADY_CHECKOUT_MODE: "preview" });
    assert.equal(preview.status, 0, preview.stderr);
    assert.equal(preview.stderr, "");
    assert.deepEqual(JSON.parse(preview.stdout.split(/\r?\n/, 2)[1]), {
      ...database, FERREADY_CHECKOUT_MODE: "preview",
      MERCADOPAGO_ACCESS_TOKEN: "", MERCADOPAGO_WEBHOOK_SECRET: "", MERCADOPAGO_COLLECTOR_ID: "",
      FERREADY_MERCADOPAGO_TEST_ACCESS_TOKEN: "",
    });
    const testMode = { NODE_ENV: "development", FERREADY_CHECKOUT_MODE: "test" };
    const missing = launch("dev", "127.0.0.1", testMode);
    assert.equal(missing.status, 1, missing.stderr);
    assert.equal(missing.stdout, "");
    assert.match(missing.stderr, /Checkout test requires a TEST- access token/);
    const production = launch("dev", "127.0.0.1", { ...testMode, NODE_ENV: "production", FIXTURE_NO_INSPECT: "1" });
    assert.equal(production.status, 1, production.stderr);
    assert.match(production.stderr, /Checkout test requires NODE_ENV=development/);
    for (const contents of [null, dotenv({ FERREADY_MERCADOPAGO_TEST_ACCESS_TOKEN: "TEST-", MERCADOPAGO_ACCESS_TOKEN: "TEST-fixture-alias" })]) {
      if (contents === null) rmSync(fixture);
      else writeFileSync(fixture, contents);
      const failed = launch("dev", "127.0.0.1", { ...testMode, FERREADY_MERCADOPAGO_TEST_ACCESS_TOKEN: "TEST-ambient-placeholder" });
      assert.equal(failed.status, 1, failed.stderr);
      assert.equal(failed.stdout, "");
      assert.match(failed.stderr, /^Error: Checkout test requires a TEST- access token in apps\/backend\/\.env\.pasarela\r?$/m);
      if (contents !== null) assert.equal(readFileSync(fixture, "utf8"), contents);
    }
    const testOverlay = dotenv({ ...base, MERCADOPAGO_ACCESS_TOKEN: "TEST-fixture-checkout", FERREADY_CHECKOUT_MODE: "live" });
    writeFileSync(fixture, testOverlay);
    const sandbox = launch("dev", "127.0.0.1", testMode);
    assert.equal(sandbox.status, 0, sandbox.stderr);
    assert.equal(sandbox.stderr, "");
    assert.deepEqual(JSON.parse(sandbox.stdout.split(/\r?\n/, 2)[1]), {
      ...database, FERREADY_CHECKOUT_MODE: "test", FERREADY_MERCADOPAGO_TEST_ACCESS_TOKEN: "TEST-fixture-checkout",
      MERCADOPAGO_ACCESS_TOKEN: "", MERCADOPAGO_WEBHOOK_SECRET: "", MERCADOPAGO_COLLECTOR_ID: "",
    });
    const rejected = launch("dev", "0.0.0.0");
    assert.equal(rejected.status, 1);
    assert.equal(rejected.stdout, "");
    assert.match(rejected.stderr, /Error: Refusing an unexpected database listener/);
    assert.equal(readFileSync(fixture, "utf8"), testOverlay);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("Git and Docker exclude private files at both locations, but not the example", () => {
  for (const dir of ["apps/backend", "infra/production"]) {
    for (const name of [".env.pasarela", ".env.pasarela.tmp.synthetic"]) {
      const git = spawnSync("git", ["check-ignore", "--no-index", "-q", `${dir}/${name}`]);
      assert.equal(git.status, 0);
    }
    assert.equal(spawnSync("git", ["check-ignore", "--no-index", "-q", `${dir}/.env.pasarela.example`]).status, 1);
  }
  const ignore = readFileSync(".dockerignore", "utf8").split(/\r?\n/);
  assert.ok(ignore.includes("**/.env.pasarela"));
  assert.ok(ignore.includes("**/.env.pasarela.tmp.*"));
});

const hasCompose = spawnSync("docker", ["compose", "version"]).status === 0;
test("Compose resolves with or without the overlay, passes it only to Medusa and keeps checkout off", { skip: !hasCompose }, () => {
  const scratch = mkdtempSync(join(tmpdir(), "ferready-compose-"));
  try {
    copyFileSync("infra/production/docker-compose.yml", join(scratch, "compose.yml"));
    const env = {
      ...process.env,
      POSTGRES_USER: "synthetic_user", POSTGRES_PASSWORD: "synthetic-password", POSTGRES_DB: "ferready",
      STORE_CORS: base.STOREFRONT_ORIGIN, ADMIN_CORS: base.STOREFRONT_ORIGIN, AUTH_CORS: base.STOREFRONT_ORIGIN,
      JWT_SECRET: "synthetic-jwt", COOKIE_SECRET: "synthetic-cookie", CATALOG_ASSET_ORIGIN: base.STOREFRONT_ORIGIN,
    };
    const config = () => {
      const run = spawnSync("docker", ["compose", "-f", "compose.yml", "config", "--format", "json"], { cwd: scratch, encoding: "utf8", env });
      assert.equal(run.status, 0, run.stderr);
      return JSON.parse(run.stdout).services;
    };
    const before = config();
    assert.equal(before.backend.environment.FERREADY_CHECKOUT_MODE, "off");
    const path = join(scratch, ".env.pasarela");
    const overlay = dotenv({ ...base, FERREADY_CHECKOUT_MODE: "live" });
    writeFileSync(path, overlay);
    const after = config();
    assert.deepEqual(after.backend.environment, { ...before.backend.environment, ...base });
    for (const name of ["storefront", "migrate", "db"]) assert.deepEqual(after[name], before[name]);
    assert.equal(readFileSync(path, "utf8"), overlay);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
