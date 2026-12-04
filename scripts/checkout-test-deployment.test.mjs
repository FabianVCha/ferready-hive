import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildPasarelaEnv } from './pasarela-env.mjs';

function compose(overrides) {
  const directory = mkdtempSync(join(tmpdir(), 'pasarela-compose-'));
  const base = join(directory, 'base');
  const overlay = join(directory, 'payment');
  const original = 'POSTGRES_USER=test\nPOSTGRES_PASSWORD=fake-db-password\nPOSTGRES_DB=ferready\n' +
    'STORE_CORS=https://ferready.odelza.com\nADMIN_CORS=https://ferready.odelza.com\nAUTH_CORS=https://ferready.odelza.com\n' +
    'JWT_SECRET=fake-jwt\nCOOKIE_SECRET=fake-cookie\nCATALOG_ASSET_ORIGIN=https://ferready.odelza.com\n' +
    'CHECKOUT_TEST_ENABLED=1\nMERCADOPAGO_ACCESS_TOKEN=old-base-token\n';
  try {
    writeFileSync(base, original);
    writeFileSync(overlay, buildPasarelaEnv(overrides));
    const env = { ...process.env };
    for (const key of ['POSTGRES_USER', 'POSTGRES_PASSWORD', 'POSTGRES_DB', 'STORE_CORS', 'ADMIN_CORS', 'AUTH_CORS',
      'JWT_SECRET', 'COOKIE_SECRET', 'CATALOG_ASSET_ORIGIN', 'CHECKOUT_TEST_ENABLED', 'CHECKOUT_TEST_RUNTIME',
      'MERCADOPAGO_ACCESS_TOKEN', 'MERCADOPAGO_WEBHOOK_SECRET', 'MERCADOPAGO_TEST_SELLER_ID',
      'CHECKOUT_TEST_BACKEND_PUBLIC_URL', 'CHECKOUT_TEST_STOREFRONT_URL', 'MEDUSA_PUBLISHABLE_KEY']) delete env[key];
    const result = spawnSync('docker', ['compose', '--env-file', base, '--env-file', overlay,
      '-f', 'infra/production/docker-compose.yml', 'config', '--format', 'json'], { encoding: 'utf8', env });
    if (result.error?.code === 'ENOENT') return null;
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(base, 'utf8'), original);
    return JSON.parse(result.stdout);
  } finally { rmSync(directory, { recursive: true, force: true }); }
}
test('existing deploy stays off by default and passes test secrets only to backend processes', t => {
  const disabled = compose({});
  if (!disabled) return t.skip('Docker Compose CLI unavailable; no services are needed for this structural check');
  assert.equal(disabled.services.backend.environment.CHECKOUT_TEST_ENABLED, '0');
  assert.equal(disabled.services.storefront.environment.CHECKOUT_TEST_ENABLED, '0');
  assert.equal(disabled.services.backend.environment.MERCADOPAGO_ACCESS_TOKEN, '');
  assert.equal(disabled.services.backend.environment.JWT_SECRET, 'fake-jwt');
  const enabled = compose({ CHECKOUT_TEST_ENABLED: '1', CHECKOUT_TEST_RUNTIME: 'vps-test',
    MERCADOPAGO_ACCESS_TOKEN: 'fake-test-token', MERCADOPAGO_WEBHOOK_SECRET: 'fake-test-signing',
    MERCADOPAGO_TEST_SELLER_ID: '123', CHECKOUT_TEST_BACKEND_PUBLIC_URL: 'https://ferready.odelza.com',
    CHECKOUT_TEST_STOREFRONT_URL: 'https://ferready.odelza.com' });
  for (const name of ['backend', 'migrate']) {
    assert.equal(enabled.services[name].environment.MERCADOPAGO_ACCESS_TOKEN, 'fake-test-token');
    assert.equal(enabled.services[name].environment.CHECKOUT_TEST_RUNTIME, 'vps-test');
  }
  const frontend = enabled.services.storefront.environment;
  assert.equal(frontend.CHECKOUT_TEST_BACKEND_URL, 'http://backend:9000');
  assert.equal(frontend.MERCADOPAGO_ACCESS_TOKEN, undefined);
  assert.equal(frontend.MERCADOPAGO_WEBHOOK_SECRET, undefined);
  assert.match(enabled.services.migrate.command.join(' '), /checkout-test-fixtures/);
  assert.equal(enabled.services.backend.ports[0].host_ip, '127.0.0.1');
  assert.equal(enabled.services.storefront.ports[0].host_ip, '127.0.0.1');
});
