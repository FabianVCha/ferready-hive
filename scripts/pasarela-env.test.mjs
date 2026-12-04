import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildPasarelaEnv, writePasarelaEnv } from './pasarela-env.mjs';

const enabled = {
  CHECKOUT_TEST_ENABLED: '1', CHECKOUT_TEST_RUNTIME: 'vps-test',
  MERCADOPAGO_ACCESS_TOKEN: 'fake-opaque-token', MERCADOPAGO_WEBHOOK_SECRET: 'fake-signature-secret',
  MERCADOPAGO_TEST_SELLER_ID: '123456',
  CHECKOUT_TEST_BACKEND_PUBLIC_URL: 'https://ferready.odelza.com',
  CHECKOUT_TEST_STOREFRONT_URL: 'https://ferready.odelza.com',
};

test('default-off overlay allowlists only payment configuration and never exports base secrets', () => {
  const result = buildPasarelaEnv({ JWT_SECRET: 'never-export', POSTGRES_PASSWORD: 'never-export' });
  assert.match(result, /^CHECKOUT_TEST_ENABLED=0$/m);
  assert.match(result, /^CHECKOUT_TEST_RUNTIME=vps-test$/m);
  assert.doesNotMatch(result, /JWT_SECRET|POSTGRES_PASSWORD|never-export/);
  assert.equal(result.split('\n').filter(line => line && !line.startsWith('#')).length, 7);
});

test('complete test configuration is serialized literally without requiring a credential prefix', () => {
  const result = buildPasarelaEnv(enabled);
  for (const [key, value] of Object.entries(enabled)) assert.ok(result.includes(`${key}=${value}\n`));
});

test('missing, unsafe, live-runtime and malformed values fail without disclosing their contents', () => {
  for (const [key, value] of [
    ['CHECKOUT_TEST_ENABLED', 'true'], ['CHECKOUT_TEST_RUNTIME', 'production'],
    ['MERCADOPAGO_ACCESS_TOKEN', ''], ['MERCADOPAGO_WEBHOOK_SECRET', ''],
    ['MERCADOPAGO_TEST_SELLER_ID', 'not-a-number'],
    ['MERCADOPAGO_ACCESS_TOKEN', 'private\nJWT_SECRET=injected'],
    ['MERCADOPAGO_WEBHOOK_SECRET', '$(private-command)'],
    ['CHECKOUT_TEST_BACKEND_PUBLIC_URL', 'http://ferready.odelza.com'],
    ['CHECKOUT_TEST_STOREFRONT_URL', 'https://user:private@ferready.odelza.com/path'],
  ]) {
    assert.throws(() => buildPasarelaEnv({ ...enabled, [key]: value }), error => {
      assert.match(error.message, /configuration/i);
      if (value.length > 10) assert.ok(!error.message.includes(value));
      return true;
    });
  }
});

test('invalid configuration leaves existing output and unrelated base file byte-identical', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pasarela-env-'));
  try {
    const target = join(directory, 'overlay');
    const base = join(directory, 'base');
    await writeFile(target, 'previous configuration\n');
    await writeFile(base, 'POSTGRES_PASSWORD=preserve-this\n');
    await assert.rejects(writePasarelaEnv(target, { ...enabled, MERCADOPAGO_ACCESS_TOKEN: '' }));
    assert.equal(await readFile(target, 'utf8'), 'previous configuration\n');
    await writePasarelaEnv(target, enabled);
    assert.equal(await readFile(target, 'utf8'), buildPasarelaEnv(enabled));
    assert.equal(await readFile(base, 'utf8'), 'POSTGRES_PASSWORD=preserve-this\n');
    if (process.platform !== 'win32') assert.equal((await stat(target)).mode & 0o777, 0o600);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('CLI never prints credentials and rejects unsupported arguments before changing a file', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pasarela-cli-'));
  try {
    const path = join(directory, 'overlay');
    const command = fileURLToPath(new URL('./pasarela-env.mjs', import.meta.url));
    const result = spawnSync(process.execPath, [command, '--output', path], { encoding: 'utf8', env: { ...process.env, ...enabled } });
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout + result.stderr, /fake-opaque-token|fake-signature-secret/);
    const before = await readFile(path, 'utf8');
    const rejected = spawnSync(process.execPath, [command, '--output', path, '--production'], { encoding: 'utf8', env: { ...process.env, ...enabled } });
    assert.equal(rejected.status, 1);
    assert.equal(await readFile(path, 'utf8'), before);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
