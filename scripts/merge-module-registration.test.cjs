const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('../apps/backend/node_modules/typescript');

const root = path.resolve(__dirname, '..');

function evaluate(env) {
  function compile(file) {
    return ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText;
  }
  const guard = { exports: {} };
  vm.runInNewContext(compile('apps/backend/src/modules/checkout-test/config.ts'), {
    module: guard, exports: guard.exports, process: { env }, URL,
  });
  const config = { exports: {} };
  vm.runInNewContext(compile('apps/backend/medusa-config.ts'), {
    module: config,
    exports: config.exports,
    process: { env, cwd: () => root },
    require(id) {
      if (id === '@medusajs/framework/utils') {
        return { loadEnv() {}, defineConfig: value => value };
      }
      if (id === './src/modules/checkout-test/config') return guard.exports;
      throw Error(`Unexpected import: ${id}`);
    },
  });
  return JSON.parse(JSON.stringify(config.exports));
}

test('merge preserves unconditional modules and default-off checkout', () => {
  for (const flag of [undefined, '0', 'true', '1']) {
    const config = evaluate({
      CHECKOUT_TEST_ENABLED: flag,
      DATABASE_URL: 'postgres://fake:fake@localhost/ferready_checkout_test',
    });
    assert.deepEqual(config.modules.slice(0, 2), [
      { resolve: './src/modules/selection-cart' },
      { resolve: './src/modules/order-intake' },
    ]);
    assert.equal(config.modules.length, flag === '1' ? 4 : 2);
    assert.equal(JSON.stringify(config).includes('mercadopago'), flag === '1');
  }
});

test('enabled checkout retains exact sandbox database rejection', () => {
  for (const url of ['', 'malformed', 'postgres://fake:fake@localhost/ferready']) {
    assert.throws(
      () => evaluate({ CHECKOUT_TEST_ENABLED: '1', DATABASE_URL: url }),
      error => error.code === 'unavailable' && error.status === 503 &&
        error.message === 'An isolated sandbox database is required.',
    );
  }
});
