#!/usr/bin/env bash
# Starts a new loopback-only PostgreSQL container and Medusa; never reuses DATABASE_URL.
set -euo pipefail
umask 077
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
case "${1:-}" in
  "") suite=order-intake; database=order_intake_test; pull=missing; port="${ORDER_TEST_PORT:-}" ;;
  --commerce-quote) suite=commerce-quote; database=commerce_quote_test; pull=never; port="" ;;
  --commerce-pilot|--commerce-pilot-check) suite=commerce-pilot; database=commerce_pilot_test; pull=never; port="" ;;
  *) echo "Usage: $0 [--commerce-quote|--commerce-pilot|--commerce-pilot-check]" >&2; exit 2 ;;
esac
LOGS="$(mktemp -d "${TMPDIR:-/tmp}/$suite.XXXXXXXX")"
DB=""
SERVER_PID=""
cleanup() {
  if [ -n "$SERVER_PID" ]; then
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
  if [ -n "$DB" ]; then
    docker rm -f "$DB" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT
trap 'exit 130' INT TERM
secret() { node -e 'console.log(require("node:crypto").randomBytes(32).toString("hex"))'; }

echo "Test logs: $LOGS"
password="$(secret)"
DB="$(docker run --pull="$pull" --rm -d --name "$suite-test-$(basename "$LOGS" | cut -d. -f2)" -p 127.0.0.1::5432 \
  -e POSTGRES_USER=test -e POSTGRES_PASSWORD="$password" \
  -e POSTGRES_DB="$database" postgres:16-alpine)"
for _ in $(seq 1 30); do
  docker exec "$DB" pg_isready -h 127.0.0.1 -U test -d "$database" >/dev/null 2>&1 && break
  sleep 1
done
db_port="$(docker port "$DB" 5432/tcp | cut -d: -f2)"
port="${port:-$(node -e '
  const server = require("node:net").createServer();
  server.listen(0, "127.0.0.1", () => { console.log(server.address().port); server.close(); });
')}"
export DATABASE_URL="postgres://test:$password@127.0.0.1:$db_port/$database"
export NODE_ENV=development MEDUSA_DISABLE_TELEMETRY=true
unset REDIS_URL
if [ "$suite" = commerce-quote ] || [ "$suite" = commerce-pilot ]; then
  export CHECKOUT_TEST_ENABLED=0 ORDER_INTAKE_INTEGRATIONS=""
fi
export STORE_CORS="http://127.0.0.1:$port" ADMIN_CORS="http://127.0.0.1:$port" AUTH_CORS="http://127.0.0.1:$port"
JWT_SECRET="$(secret)"
COOKIE_SECRET="$(secret)"
export JWT_SECRET COOKIE_SECRET

cd "$ROOT/apps/backend"
medusa=("$PWD/node_modules/.bin/medusa")
run() { local name="$1"; shift; "$@" >"$LOGS/$name.log" 2>&1 || { tail -30 "$LOGS/$name.log"; exit 1; }; }
export ORDER_TEST_URL="http://127.0.0.1:$port"
start_server() {
  "${medusa[@]}" start --host 127.0.0.1 -p "$port" >"$LOGS/server.log" 2>&1 &
  SERVER_PID=$!
  for _ in $(seq 1 60); do
    kill -0 "$SERVER_PID" 2>/dev/null || break
    curl -fsS "$ORDER_TEST_URL/health" >/dev/null 2>&1 && return
    sleep 1
  done
  tail -30 "$LOGS/server.log"
  exit 1
}

run migrate "${medusa[@]}" db:migrate
if [ "$suite" = commerce-quote ] || [ "$suite" = commerce-pilot ]; then
  run fixtures "${medusa[@]}" exec ./src/scripts/commerce-quote-test-fixtures.ts
  COMMERCE_QUOTE_FIXTURES="$(sed -n 's/^COMMERCE_QUOTE_FIXTURES=//p' "$LOGS/fixtures.log" | tail -1)"
  test -n "$COMMERCE_QUOTE_FIXTURES"
  export COMMERCE_QUOTE_FIXTURES
  start_server
  if [ "$suite" = commerce-pilot ]; then
    export COMMERCE_PILOT_BACKEND_URL="$ORDER_TEST_URL"
    config="$LOGS/commerce-pilot.json"
    node -e '
      const fixture = JSON.parse(process.env.COMMERCE_QUOTE_FIXTURES);
      const { key, ...data } = fixture;
      const frontendEnv = {
        MEDUSA_BACKEND_URL: process.env.COMMERCE_PILOT_BACKEND_URL,
        MEDUSA_PUBLISHABLE_KEY: key,
        FERREADY_COMMERCE_QUOTE_ENABLED: "1",
        FERREADY_COMMERCE_PILOT_SLUG: fixture.slug,
        FERREADY_COMMERCE_REGION_ID: fixture.region_id,
        FERREADY_COMMERCE_SALES_CHANNEL_ID: fixture.sales_channel_id,
        FERREADY_DEMO: "0",
        CHECKOUT_TEST_ENABLED: "0",
      };
      console.log(JSON.stringify({ fixture: data, frontendEnv }, null, 2));
    ' >"$config"
    echo "COMMERCE_PILOT_CONFIG=$config"
    if [ "$1" = "--commerce-pilot" ]; then
      wait "$SERVER_PID"
    else
      export COMMERCE_PILOT_CONFIG="$config" COMMERCE_QUOTE_DB_CONTAINER="$DB"
      export COMMERCE_PILOT_RECOVERY_STATE="$LOGS/cart-recovery.json"
      node --test "$ROOT/tests/integration/commerce-pilot.test.mjs"
      kill "$SERVER_PID"
      wait "$SERVER_PID" || true
      SERVER_PID=""
      start_server
      COMMERCE_PILOT_RESTARTED=1 node --test "$ROOT/tests/integration/commerce-pilot.test.mjs"
    fi
    exit
  fi
  COMMERCE_QUOTE_TEST_URL="$ORDER_TEST_URL" COMMERCE_QUOTE_DB_CONTAINER="$DB" \
    node --test "$ROOT/tests/integration/commerce-quote.test.mjs"
  exit
fi

ORDER_TEST_PASSWORD="$(secret)"
ORDER_TEST_SECRET_A="$(secret)"
ORDER_TEST_SECRET_B="$(secret)"
export ORDER_TEST_PASSWORD ORDER_TEST_SECRET_A ORDER_TEST_SECRET_B
export ORDER_INTAKE_PROJECT_ID=ferready-hive
for role in operator reader other ungranted; do
  run "user-$role" "${medusa[@]}" user -e "$role@example.test" -p "$ORDER_TEST_PASSWORD"
done
run fixtures "${medusa[@]}" exec ./src/scripts/order-intake-test-fixtures.ts
ORDER_TEST_FIXTURES="$(sed -n 's/^ORDER_TEST_FIXTURES=//p' "$LOGS/fixtures.log" | tail -1)"
test -n "$ORDER_TEST_FIXTURES"
export ORDER_TEST_FIXTURES
ORDER_INTAKE_INTEGRATIONS="$(node -e '
  const {a,b} = JSON.parse(process.env.ORDER_TEST_FIXTURES);
  console.log(JSON.stringify({
    "fixture-a": {sales_channel_id:a, secret:process.env.ORDER_TEST_SECRET_A},
    "fixture-b": {sales_channel_id:b, secret:process.env.ORDER_TEST_SECRET_B},
  }));
')"
ORDER_INTAKE_ACCESS="$(node -e '
  const {a,b,users} = JSON.parse(process.env.ORDER_TEST_FIXTURES);
  console.log(JSON.stringify({
    [users.operator]:{[a]:"operate"},
    [users.reader]:{[a]:"read"},
    [users.other]:{[b]:"operate"},
  }));
')"
export ORDER_INTAKE_INTEGRATIONS ORDER_INTAKE_ACCESS

# Simulate a database-layer line failure after validation, to prove rollback.
docker exec -i "$DB" psql -X -U test -d order_intake_test -v ON_ERROR_STOP=1 >"$LOGS/rollback-fixture.log" <<'SQL'
DO $$
BEGIN
  IF to_regclass('intake_order_line') IS NOT NULL THEN
    ALTER TABLE intake_order_line ADD CONSTRAINT test_reject_line CHECK (sku <> 'FIXTURE-DB-REJECT');
  END IF;
END;
$$;
SQL

start_server
node --test "$ROOT/tests/integration/order-intake.test.mjs"

# A restart against the same database proves durable idempotency and fail-closed configuration.
kill "$SERVER_PID"
wait "$SERVER_PID" || true
SERVER_PID=""
export ORDER_INTAKE_INTEGRATIONS=""
start_server
ORDER_TEST_DISABLED=1 node --test "$ROOT/tests/integration/order-intake.test.mjs"
