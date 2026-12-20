import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const commerceSettings = {
  FERREADY_COMMERCE_QUOTE_ENABLED: '0',
  FERREADY_COMMERCE_REGION_ID: '',
  FERREADY_COMMERCE_SALES_CHANNEL_ID: '',
  FERREADY_COMMERCE_PILOT_SLUG: '',
};

function compose(baseOverrides = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'pasarela-compose-'));
  const base = join(directory, 'base');
  const file = join(directory, 'docker-compose.yml');
  const dotenv = 'POSTGRES_USER=test\nPOSTGRES_PASSWORD=fake-db-password\nPOSTGRES_DB=ferready\n' +
    'STORE_CORS=https://ferready.odelza.com\nADMIN_CORS=https://ferready.odelza.com\nAUTH_CORS=https://ferready.odelza.com\n' +
    'JWT_SECRET=fake-jwt\nCOOKIE_SECRET=fake-cookie\nCATALOG_ASSET_ORIGIN=https://ferready.odelza.com\n' +
    Object.entries(baseOverrides).map(([key, value]) => `${key}=${value}\n`).join('');
  try {
    writeFileSync(base, dotenv);
    copyFileSync(new URL('../infra/production/docker-compose.yml', import.meta.url), file);
    const env = { ...process.env };
    for (const key of ['POSTGRES_USER', 'POSTGRES_PASSWORD', 'POSTGRES_DB', 'STORE_CORS', 'ADMIN_CORS', 'AUTH_CORS',
      'JWT_SECRET', 'COOKIE_SECRET', 'CATALOG_ASSET_ORIGIN', 'MEDUSA_PUBLISHABLE_KEY', 'FERREADY_CHECKOUT_MODE',
      ...Object.keys(commerceSettings)]) delete env[key];
    const result = spawnSync('docker', ['compose', '--env-file', base,
      '-f', file, 'config', '--format', 'json'], { encoding: 'utf8', env });
    if (result.error?.code === 'ENOENT') return null;
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  } finally { rmSync(directory, { recursive: true, force: true }); }
}
test('the commercial pilot is disabled by default and comes only from the base storefront settings', t => {
  const defaults = compose();
  if (!defaults) return t.skip('Docker Compose CLI unavailable; no services are needed for this structural check');
  const configured = {
    FERREADY_COMMERCE_QUOTE_ENABLED: '1',
    FERREADY_COMMERCE_REGION_ID: 'reg_fixture',
    FERREADY_COMMERCE_SALES_CHANNEL_ID: 'sc_fixture',
    FERREADY_COMMERCE_PILOT_SLUG: '104412-a12-rot-1',
  };
  const enabled = compose({ ...configured, MEDUSA_PUBLISHABLE_KEY: 'pk-fixture', CHECKOUT_TEST_ENABLED: '1' });
  for (const key of Object.keys(commerceSettings)) {
    assert.equal(defaults.services.storefront.environment[key], commerceSettings[key]);
    assert.equal(enabled.services.storefront.environment[key], configured[key]);
    for (const name of ['backend', 'db', 'migrate']) {
      assert.equal(enabled.services[name].environment[key], undefined);
    }
  }
  assert.equal(enabled.services.storefront.environment.MEDUSA_PUBLISHABLE_KEY, 'pk-fixture');
  assert.equal(enabled.services.storefront.environment.MEDUSA_BACKEND_URL, 'http://backend:9000');
  assert.equal(enabled.services.storefront.environment.CHECKOUT_TEST_ENABLED, undefined);
  assert.equal(enabled.services.backend.environment.CHECKOUT_TEST_ENABLED, undefined);
  assert.equal(enabled.services.backend.environment.FERREADY_CHECKOUT_MODE, 'mercadopago');
});
