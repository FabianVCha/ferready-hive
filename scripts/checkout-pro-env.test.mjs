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
    const config = dotenv({ ...base, DATABASE_URL: "not-allowed", FERREADY_CHECKOUT_MODE: "off" });
    writeFileSync(path, config);
    assert.deepEqual(readLocalCheckoutEnv(path), { ...base, FERREADY_CHECKOUT_MODE: "off" });
    for (const [mode, key] of [["live", "fixture-checkout"], ["prod", "TEST-fixture-checkout"]]) {
      writeFileSync(path, dotenv({ ...base, MERCADOPAGO_ACCESS_TOKEN: key, FERREADY_CHECKOUT_MODE: mode }));
      assert.deepEqual(readLocalCheckoutEnv(path), {
        FERREADY_CHECKOUT_MODE: "mercadopago", MERCADOPAGO_ACCESS_TOKEN: key,
        STOREFRONT_ORIGIN: base.STOREFRONT_ORIGIN,
        HOST: "127.0.0.1", NODE_ENV: "development",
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
    const overlay = dotenv({ ...base, DATABASE_URL: "must-not-override", FERREADY_CHECKOUT_MODE: "off" });
    const fixture = join(app, ".env.pasarela");
    writeFileSync(fixture, overlay);
    const keys = [...Object.keys(base), "DATABASE_URL", "FERREADY_CHECKOUT_MODE", "HOST", "NODE_ENV"];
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
    for (const mode of ["preview", "test", "mercadopago", "live"]) {
      const disabled = launch("dev", "127.0.0.1", { FERREADY_CHECKOUT_MODE: mode });
      assert.equal(disabled.status, 0, disabled.stderr);
      assert.deepEqual(JSON.parse(disabled.stdout.split(/\r?\n/, 2)[1]), {
        ...base, ...database, FERREADY_CHECKOUT_MODE: "off",
      });
    }
    for (const contents of [dotenv({ FERREADY_CHECKOUT_MODE: "live" }), dotenv({ FERREADY_CHECKOUT_MODE: "prod", MERCADOPAGO_ACCESS_TOKEN: "not a header value" })]) {
      writeFileSync(fixture, contents);
      const failed = launch("dev");
      assert.equal(failed.status, 1, failed.stderr);
      assert.equal(failed.stdout, "");
      assert.match(failed.stderr, /^Error: Checkout requires MERCADOPAGO_ACCESS_TOKEN in apps\/backend\/\.env\.pasarela\r?$/m);
      assert.equal(readFileSync(fixture, "utf8"), contents);
    }
    const testOverlay = dotenv({ ...base, MERCADOPAGO_ACCESS_TOKEN: "fixture-checkout", FERREADY_CHECKOUT_MODE: "live" });
    writeFileSync(fixture, testOverlay);
    const hosted = launch("dev", "127.0.0.1", {
      HOST: "0.0.0.0", FERREADY_CHECKOUT_MODE: "off", STOREFRONT_ORIGIN: "http://localhost:8100",
    });
    assert.equal(hosted.status, 0, hosted.stderr);
    assert.equal(hosted.stderr, "");
    assert.deepEqual(JSON.parse(hosted.stdout.split(/\r?\n/, 2)[1]), {
      ...database, FERREADY_CHECKOUT_MODE: "mercadopago", MERCADOPAGO_ACCESS_TOKEN: "fixture-checkout",
      STOREFRONT_ORIGIN: base.STOREFRONT_ORIGIN,
      HOST: "127.0.0.1", NODE_ENV: "development",
    });
    const rejected = launch("dev", "0.0.0.0");
    assert.equal(rejected.status, 1);
    assert.equal(rejected.stdout, "");
    assert.match(rejected.stderr, /Error: Refusing an unexpected database listener/);
    assert.equal(readFileSync(fixture, "utf8"), testOverlay);
    const nonDevelopment = launch("dev", "127.0.0.1", { NODE_ENV: "production" });
    assert.equal(nonDevelopment.status, 1, nonDevelopment.stderr);
    assert.equal(nonDevelopment.stdout, "");
    assert.match(nonDevelopment.stderr, /Local checkout requires NODE_ENV=development/);
    assert.equal(readFileSync(fixture, "utf8"), testOverlay);

    writeFileSync(fixture, dotenv({ MERCADOPAGO_ACCESS_TOKEN: "fixture-checkout", FERREADY_CHECKOUT_MODE: "live" }));
    const inherited = launch("dev", "127.0.0.1", { STOREFRONT_ORIGIN: "http://localhost:8100" });
    assert.equal(inherited.status, 0, inherited.stderr);
    assert.equal(JSON.parse(inherited.stdout.split(/\r?\n/, 2)[1]).STOREFRONT_ORIGIN, "http://localhost:8100");
    writeFileSync(fixture, testOverlay);

    for (const command of ["dev", "migrate"]) {
      const failed = launch(command, "127.0.0.1", { FIXTURE_NO_INSPECT: "1" });
      assert.equal(failed.status, 1);
      assert.equal(failed.stdout, "");
      assert.match(failed.stderr, /^Error: Unexpected Docker inspection\r?$/m);
      assert.equal(readFileSync(fixture, "utf8"), testOverlay);
    }
    rmSync(fixture);
    mkdirSync(fixture);
    const unreadable = launch("dev");
    assert.equal(unreadable.status, 1);
    assert.equal(unreadable.stdout, "");
    assert.match(unreadable.stderr, /^Error: Unable to read the local Checkout Pro environment\r?$/m);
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
test("Compose selects hosted checkout in both public services and gives credentials only to Medusa", { skip: !hasCompose }, () => {
  const scratch = mkdtempSync(join(tmpdir(), "ferready-compose-"));
  try {
    copyFileSync("infra/production/docker-compose.yml", join(scratch, "compose.yml"));
    const env = {
      ...process.env,
      POSTGRES_USER: "synthetic_user", POSTGRES_PASSWORD: "synthetic-password", POSTGRES_DB: "ferready",
      STORE_CORS: base.STOREFRONT_ORIGIN, ADMIN_CORS: base.STOREFRONT_ORIGIN, AUTH_CORS: base.STOREFRONT_ORIGIN,
      JWT_SECRET: "synthetic-jwt", COOKIE_SECRET: "synthetic-cookie", CATALOG_ASSET_ORIGIN: base.STOREFRONT_ORIGIN,
    };
    delete env.FERREADY_CHECKOUT_MODE;
    delete env.STOREFRONT_ORIGIN;
    const config = () => {
      const run = spawnSync("docker", ["compose", "-f", "compose.yml", "config", "--format", "json"], { cwd: scratch, encoding: "utf8", env });
      assert.equal(run.status, 0, run.stderr);
      return JSON.parse(run.stdout).services;
    };
    const before = config();
    assert.equal(before.backend.environment.FERREADY_CHECKOUT_MODE, "mercadopago");
    assert.equal(before.storefront.environment.FERREADY_CHECKOUT_MODE, "mercadopago");
    assert.equal(before.backend.environment.STOREFRONT_ORIGIN, before.storefront.environment.STOREFRONT_ORIGIN);
    const path = join(scratch, ".env.pasarela");
    const overlay = dotenv({ ...base, FERREADY_CHECKOUT_MODE: "live" });
    writeFileSync(path, overlay);
    const after = config();
    assert.deepEqual(after.backend.environment, { ...base, ...before.backend.environment });
    for (const name of ["storefront", "migrate", "db"]) assert.deepEqual(after[name], before[name]);
    assert.equal(readFileSync(path, "utf8"), overlay);
    env.FERREADY_CHECKOUT_MODE = "off";
    const paused = config();
    assert.equal(paused.backend.environment.FERREADY_CHECKOUT_MODE, "off");
    assert.equal(paused.storefront.environment.FERREADY_CHECKOUT_MODE, "off");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
