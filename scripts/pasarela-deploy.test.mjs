import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildPasarelaEnv } from './pasarela-env.mjs';

const workflow = readFileSync(new URL('../.github/workflows/deploy-vps.yml', import.meta.url), 'utf8');
function step(name) {
  const lines = workflow.split(/\r?\n/);
  const start = lines.findIndex(line => line.trim() === `- name: ${name}`);
  assert.ok(start >= 0, `Missing workflow step: ${name}`);
  const run = lines.findIndex((line, index) => index > start && line.startsWith('        run:'));
  assert.ok(run > start, `Missing run block: ${name}`);
  const inline = lines[run].slice('        run:'.length).trim();
  if (inline !== '|') return inline;
  const result = [];
  for (const line of lines.slice(run + 1)) {
    if (line.trim() && !line.startsWith('          ')) break;
    result.push(line.slice(10));
  }
  return result.join('\n');
}

test('actual deployment shell transports secrets as data, preserves base and rejects tracked private targets', async t => {
  const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : '/bin/bash';
  if (!existsSync(bash)) return t.skip('Bash unavailable; Ubuntu CI runs this local mocked-SSH contract');
  const directory = mkdtempSync(join(tmpdir(), 'pasarela-transport-')).replaceAll('\\', '/');
  const repo = `${directory}/repo`;
  const production = `${repo}/infra/production`;
  const original = 'POSTGRES_PASSWORD=preserve-base\n';
  const overlay = buildPasarelaEnv({ CHECKOUT_TEST_ENABLED: '1', MERCADOPAGO_ACCESS_TOKEN: 'fake-transfer-token',
    MERCADOPAGO_WEBHOOK_SECRET: 'fake-transfer-secret', MERCADOPAGO_TEST_SELLER_ID: '123' });
  mkdirSync(production, { recursive: true });
  writeFileSync(`${production}/.env`, original);
  writeFileSync(`${directory}/ferready-pasarela.env`, overlay);
  const environment = { ...process.env, RUNNER_TEMP: directory, HOME: directory,
    VPS_USER: 'fake-user', VPS_HOST: 'fake-host.invalid', MOCK_ARGS: `${directory}/args`,
    MOCK_DOCKER: `${directory}/docker`, MOCK_RESET: `${directory}/reset` };
  // These functions intercept every remote boundary. No SSH, Git fetch/reset,
  // Docker service, deployment or provider operation is performed by this test.
  const mocks = `
    ssh() { printf '%s\\n' "$@" >> "$MOCK_ARGS"; bash --noprofile --norc -c "\${@: -1}"; }
    git() {
      case "$1" in
        fetch) return 0 ;;
        reset) printf 'reset\\n' >> "$MOCK_RESET"; return 0 ;;
        cat-file)
          if [[ "$3" == FETCH_HEAD:infra/production/docker-compose.yml ]]; then return 0; fi
          if [[ "\${MOCK_TRACKED_FILE:-}" == "$3" ]]; then return 0; fi
          return 1 ;;
        *) return 1 ;;
      esac
    }
    docker() { printf '%s\\n' "$@" >> "$MOCK_DOCKER"; return "\${MOCK_DOCKER_EXIT:-0}"; }
    cat() { if [[ "\${MOCK_UPLOAD_FAIL:-0}" == 1 ]]; then head -c 1; return 23; else command cat "$@"; fi; }
    export -f ssh git docker cat
  `;
  function run(name, extra = {}) {
    const code = step(name).replaceAll('/opt/ferready/repo', repo);
    const syntax = spawnSync(bash, ['--noprofile', '--norc', '-n'], { input: code, encoding: 'utf8' });
    assert.equal(syntax.status, 0, syntax.stderr);
    return spawnSync(bash, ['--noprofile', '--norc', '-e', '-c', mocks + '\n' + code], {
      encoding: 'utf8', env: { ...environment, ...extra },
    });
  }
  try {
    const uploaded = run('Stage private payment configuration on the VPS');
    assert.equal(uploaded.status, 0, uploaded.stderr);
    assert.equal(readFileSync(`${production}/.env.pasarela.pending`, 'utf8'), overlay);
    assert.equal(readFileSync(`${production}/.env`, 'utf8'), original);
    for (const path of ['.env', '.env.pasarela', '.env.pasarela.pending']) {
      const rejected = run('Deploy on the VPS', { MOCK_TRACKED_FILE: `FETCH_HEAD:infra/production/${path}` });
      assert.equal(rejected.status, 1);
      assert.equal(existsSync(environment.MOCK_RESET), false);
      assert.equal(existsSync(`${production}/.env.pasarela`), false);
      assert.equal(readFileSync(`${production}/.env.pasarela.pending`, 'utf8'), overlay);
    }
    const interrupted = run('Stage private payment configuration on the VPS', { MOCK_UPLOAD_FAIL: '1' });
    assert.equal(interrupted.status, 23);
    assert.equal(readFileSync(`${production}/.env.pasarela.pending`, 'utf8'), overlay);
    assert.ok(!readdirSync(production).some(name => name.startsWith('.env.pasarela.stage.')));
    rmSync(`${production}/.env`);
    assert.equal(run('Deploy on the VPS').status, 1);
    assert.equal(existsSync(`${production}/.env.pasarela`), false);
    assert.equal(readFileSync(`${production}/.env.pasarela.pending`, 'utf8'), overlay);
    writeFileSync(`${production}/.env`, original);
    const deployed = run('Deploy on the VPS');
    assert.equal(deployed.status, 0, deployed.stderr);
    assert.equal(readFileSync(`${production}/.env.pasarela`, 'utf8'), overlay);
    assert.equal(readFileSync(`${production}/.env`, 'utf8'), original);
    assert.equal(existsSync(`${production}/.env.pasarela.pending`), false);
    if (process.platform !== 'win32') assert.equal(statSync(`${production}/.env.pasarela`).mode & 0o777, 0o600);
    const dockerArgs = readFileSync(environment.MOCK_DOCKER, 'utf8');
    assert.match(dockerArgs, /--env-file\ninfra\/production\/\.env\n--env-file\ninfra\/production\/\.env\.pasarela/);
    assert.doesNotMatch(readFileSync(environment.MOCK_ARGS, 'utf8') + dockerArgs + deployed.stdout + deployed.stderr,
      /fake-transfer-token|fake-transfer-secret/);
    // Missing or unsafe staging cannot replace an already active overlay.
    assert.equal(run('Deploy on the VPS').status, 1);
    assert.equal(readFileSync(`${production}/.env.pasarela`, 'utf8'), overlay);
    await t.test('Linux staging symlink and mode protection', { skip: process.platform === 'win32' }, () => {
      symlinkSync(`${production}/.env`, `${production}/.env.pasarela.pending`);
      try {
        const unsafe = run('Deploy on the VPS');
        assert.equal(unsafe.status, 1);
        assert.match(unsafe.stderr, /not staged safely/);
        assert.equal(readFileSync(`${production}/.env`, 'utf8'), original);
        assert.equal(readFileSync(`${production}/.env.pasarela`, 'utf8'), overlay);
        assert.equal(statSync(`${production}/.env.pasarela`).mode & 0o777, 0o600);
      } finally { rmSync(`${production}/.env.pasarela.pending`); }
    });
    writeFileSync(`${production}/.env.pasarela.pending`, overlay);
    writeFileSync(`${production}/.env.pasarela`, 'old overlay\n');
    const laterFailure = run('Deploy on the VPS', { MOCK_DOCKER_EXIT: '17' });
    assert.equal(laterFailure.status, 17);
    assert.equal(readFileSync(`${production}/.env.pasarela`, 'utf8'), overlay);
    assert.equal(readFileSync(`${production}/.env`, 'utf8'), original);
    const cleaned = run('Remove runner payment configuration');
    assert.equal(cleaned.status, 0, cleaned.stderr);
    assert.equal(existsSync(`${directory}/ferready-pasarela.env`), false);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
