#!/usr/bin/env bash
set -euo pipefail
umask 077

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if [[ "${1:-}" == "--help" ]]; then
  printf 'Usage: bash scripts/run-commercial-cart-demo.sh [port]\n'
  exit 0
fi
port="${1:-3172}"
if [[ $# -gt 1 || ! "$port" =~ ^[1-9][0-9]{3,4}$ ]] || ((port > 65535)); then
  printf 'Choose a localhost port between 1000 and 65535.\n' >&2
  exit 2
fi
if [[ ! -x "$root/apps/backend/node_modules/.bin/medusa" || ! -x "$root/apps/storefront/node_modules/.bin/next" ]]; then
  printf 'Install dependencies in apps/backend and apps/storefront before starting the demo.\n' >&2
  exit 2
fi
for directory in "$root" "$root/apps/backend" "$root/apps/storefront"; do
  for name in .env .env.local .env.development .env.development.local; do
    if [[ -e "$directory/$name" || -L "$directory/$name" ]]; then
      printf 'Use a clean demo checkout without application .env files.\n' >&2
      exit 2
    fi
  done
done
node - "$port" <<'NODE'
const server = require("node:net").createServer();
server.on("error", () => {
  console.error("The demo port is unavailable on 127.0.0.1.");
  process.exitCode = 1;
});
server.listen(Number(process.argv[2]), "127.0.0.1", () => server.close());
NODE

scratch="$(mktemp -d "${TMPDIR:-/tmp}/ferready-cart-demo.XXXXXXXX")"
backend_pid=""
storefront_pid=""
# Invoked by the EXIT trap after normal exit, a signal, or a setup failure.
# shellcheck disable=SC2329
cleanup() {
  for pid in "$storefront_pid" "$backend_pid"; do
    if [[ -n "$pid" ]]; then
      kill -TERM "$pid" 2>/dev/null || true
      wait "$pid" 2>/dev/null || true
    fi
  done
  rm -rf -- "$scratch"
}
trap 'cleanup' EXIT
trap 'exit 130' INT TERM

env -i HOME="$HOME" PATH="$PATH" TMPDIR="$scratch" \
  bash "$root/scripts/run-order-intake-tests.sh" --commerce-pilot >"$scratch/backend.log" 2>&1 &
backend_pid=$!
config=""
for ((i = 0; i < 90; i++)); do
  config="$(sed -n 's/^COMMERCE_PILOT_CONFIG=//p' "$scratch/backend.log" | tail -1)"
  [[ -n "$config" && -s "$config" ]] && break
  kill -0 "$backend_pid" 2>/dev/null || break
  sleep 1
done
if [[ "$config" != "$scratch"/commerce-pilot.*/commerce-pilot.json || ! -s "$config" ]]; then
  printf 'The disposable backend did not start.\n' >&2
  tail -25 "$scratch/backend.log" >&2
  exit 1
fi

# Only the disposable Store API configuration crosses into Next.js.
# Do not load settings from the invoking shell or an application .env file.
node - "$config" >"$scratch/storefront.env" <<'NODE'
const fs = require("node:fs");
const { frontendEnv: env } = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const backend = new URL(env.MEDUSA_BACKEND_URL);
if (backend.protocol !== "http:" || backend.hostname !== "127.0.0.1" || !backend.port ||
    backend.username || backend.password || backend.pathname !== "/" || backend.search || backend.hash ||
    env.FERREADY_DEMO !== "0" || env.CHECKOUT_TEST_ENABLED !== "0" ||
    env.FERREADY_COMMERCE_QUOTE_ENABLED !== "1" || env.FERREADY_COMMERCE_PILOT_SLUG !== "104412-a12-rot-1") {
  throw new Error("Expected the disposable loopback configuration.");
}
for (const key of ["MEDUSA_BACKEND_URL", "MEDUSA_PUBLISHABLE_KEY", "FERREADY_COMMERCE_REGION_ID",
  "FERREADY_COMMERCE_SALES_CHANNEL_ID", "FERREADY_COMMERCE_PILOT_SLUG", "FERREADY_COMMERCE_QUOTE_ENABLED",
  "FERREADY_DEMO", "CHECKOUT_TEST_ENABLED"]) {
  if (typeof env[key] !== "string" || !env[key] || /[\x00\r\n]/u.test(env[key])) {
    throw new Error(`Missing disposable setting: ${key}`);
  }
  process.stdout.write(`${key}=${env[key]}\0`);
}
NODE
mapfile -d '' -t config_env <"$scratch/storefront.env"
origin="http://127.0.0.1:$port"
(
  cd "$root/apps/storefront"
  exec env -i HOME="$HOME" PATH="$PATH" TMPDIR="$scratch" NEXT_TELEMETRY_DISABLED=1 \
    STOREFRONT_ORIGIN="$origin" "${config_env[@]}" \
    ./node_modules/.bin/next dev --hostname 127.0.0.1 --port "$port"
) >"$scratch/storefront.log" 2>&1 &
storefront_pid=$!
for ((i = 0; i < 60; i++)); do
  kill -0 "$storefront_pid" 2>/dev/null || break
  if curl -fsS --max-time 8 "$origin/p/104412-a12-rot-1" >/dev/null 2>&1; then
    printf 'Demo ready (this computer only): %s/p/104412-a12-rot-1\n' "$origin"
    printf 'Cart: %s/carrito\nPress Ctrl+C to remove the disposable demo.\n' "$origin"
    wait "$storefront_pid"
    exit
  fi
  sleep 1
done
printf 'The loopback storefront did not start.\n' >&2
tail -25 "$scratch/storefront.log" >&2
exit 1
