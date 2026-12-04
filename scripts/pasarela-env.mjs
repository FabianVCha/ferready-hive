import { open, rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

class ConfigurationError extends Error {}

function invalid(key) {
  // Field names are safe diagnostics; credential values must never reach logs.
  throw new ConfigurationError(`Invalid payment configuration: ${key}.`);
}

function value(env, key, fallback = '') {
  const result = env[key] ?? fallback;
  if (typeof result !== 'string' || result.length > 8192 || /[\u0000-\u0020\u007f]/.test(result)) invalid(key);
  return result;
}

function origin(input, key) {
  try {
    const url = new URL(input);
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) invalid(key);
    return url.origin;
  } catch { return invalid(key); }
}

export function buildPasarelaEnv(env = process.env) {
  const enabled = value(env, 'CHECKOUT_TEST_ENABLED', '0');
  const runtime = value(env, 'CHECKOUT_TEST_RUNTIME', 'vps-test');
  if (!['0', '1'].includes(enabled)) invalid('CHECKOUT_TEST_ENABLED');
  if (runtime !== 'vps-test') invalid('CHECKOUT_TEST_RUNTIME');
  const payment = { CHECKOUT_TEST_ENABLED: enabled, CHECKOUT_TEST_RUNTIME: runtime };
  for (const key of ['MERCADOPAGO_ACCESS_TOKEN', 'MERCADOPAGO_WEBHOOK_SECRET']) {
    const credential = value(env, key);
    // Bearer/token-safe alphabet excludes dotenv/shell interpolation and comments.
    // No APP_USR/TEST prefix assumption is used to determine payment environment.
    if ((enabled === '1' && !credential) || (credential && !/^[A-Za-z0-9._~+/=-]+$/.test(credential))) invalid(key);
    payment[key] = credential;
  }
  const seller = value(env, 'MERCADOPAGO_TEST_SELLER_ID');
  if ((enabled === '1' && !seller) || (seller && !/^[1-9]\d{0,18}$/.test(seller))) invalid('MERCADOPAGO_TEST_SELLER_ID');
  payment.MERCADOPAGO_TEST_SELLER_ID = seller;
  for (const key of ['CHECKOUT_TEST_BACKEND_PUBLIC_URL', 'CHECKOUT_TEST_STOREFRONT_URL']) {
    payment[key] = origin(value(env, key, 'https://ferready.odelza.com'), key);
  }
  return '# Generated payment-only configuration; keep private and outside Git.\n' +
    Object.entries(payment).map(([key, item]) => `${key}=${item}\n`).join('');
}

export async function writePasarelaEnv(output, env = process.env) {
  const contents = buildPasarelaEnv(env); // Validate before touching existing files.
  const target = resolve(output);
  const temporary = `${target}.${randomUUID()}.tmp`;
  let handle;
  let created = false;
  try {
    handle = await open(temporary, 'wx', 0o600);
    created = true;
    await handle.writeFile(contents, { encoding: 'utf8' });
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(temporary, target);
  } finally {
    if (handle) await handle.close();
    if (created) await rm(temporary, { force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--help') {
    console.log('Usage: node scripts/pasarela-env.mjs --output <private-file>\nReads declared payment environment variables; defaults disabled. Never prints credentials.');
  } else if (args.length !== 2 || args[0] !== '--output' || !args[1] || args[1].startsWith('--')) {
    console.error('Usage: node scripts/pasarela-env.mjs --output <private-file>');
    process.exitCode = 1;
  } else {
    try {
      await writePasarelaEnv(args[1]);
      console.log('Payment environment prepared.');
    } catch (error) {
      console.error(error instanceof ConfigurationError ? error.message : 'Unable to write private payment configuration.');
      process.exitCode = 1;
    }
  }
}
