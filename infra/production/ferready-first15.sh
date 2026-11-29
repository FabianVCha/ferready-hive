#!/usr/bin/env bash
set -euo pipefail

fail() { printf 'Catalog aborted: %s\n' "$1" >&2; exit 1; }

release="${1:-}"
mode="${2:-}"
reviewed="${3:-}"
[[ "$release" =~ ^[a-f0-9]{40}$ ]] || fail 'invalid release SHA'
case "$mode" in
  preview) [[ -z "$reviewed" ]] || fail 'preview does not accept a reviewed hash' ;;
  apply) [[ "$reviewed" =~ ^[a-f0-9]{64}$ ]] || fail 'apply requires the reviewed plan hash' ;;
  *) fail 'invalid catalog mode' ;;
esac

cd /opt/ferready/repo
if [[ "$(git rev-parse HEAD)" != "$release" ]] || ! git diff --quiet HEAD --; then
  fail 'the deployed checkout does not match the requested main release'
fi
[[ -f infra/production/.env ]] || fail 'production Compose environment is missing'
compose=(docker compose --env-file infra/production/.env -f infra/production/docker-compose.yml)
backend="$("${compose[@]}" ps -q backend)"
db="$("${compose[@]}" ps -q db)"
[[ -n "$backend" && -n "$db" ]] || fail 'backend or database container is missing'
for container in "$backend" "$db"; do
  [[ "$(docker inspect --format '{{.State.Health.Status}}' "$container")" == healthy ]] ||
    fail 'backend and database must both be healthy'
done
image="$(docker inspect --format '{{.Image}}' "$backend")"
[[ "$image" == "$(docker image inspect --format '{{.Id}}' ferready-backend)" ]] ||
  fail 'the running backend is not the current production image'

# The deploy does not label images with their Git SHA. Verify the actual
# runtime source, dependency lock and approved input against the pinned checkout.
mapfile -t runtime_files < <(git ls-files apps/backend packages/catalog-schema data/project/first15-truper.json |
  grep -vE '\.md$')
[[ "${#runtime_files[@]}" -gt 0 ]] || fail 'runtime source list is empty'
expected="$(sha256sum -- "${runtime_files[@]}")"
actual="$("${compose[@]}" exec -T -w /app backend sha256sum -- "${runtime_files[@]}")"
[[ "$actual" == "$expected" ]] || fail 'backend files differ from the pinned release; wait for deployment'

# Only assert the identity of the configured URL. Never print credentials.
"${compose[@]}" exec -T -w /app/apps/backend backend node -e '
  try {
    const db = new URL(process.env.DATABASE_URL);
    if (process.env.NODE_ENV !== "production" || db.protocol !== "postgres:" ||
        db.hostname !== "db" || db.port !== "5432" || db.pathname !== "/ferready" ||
        db.username !== "ferready" || db.search || db.hash ||
        require("@medusajs/medusa/package.json").version !== "2.22.6") process.exit(1);
  } catch { process.exit(1); }
' || fail 'unexpected backend database identity or Medusa version'

database_size="$("${compose[@]}" exec -T db psql -X -v ON_ERROR_STOP=1 -U ferready -d ferready -Atc \
  "SELECT pg_database_size(current_database()) WHERE current_database() = 'ferready' AND current_user = 'ferready'")"
[[ "$database_size" =~ ^[1-9][0-9]*$ ]] || fail 'production database identity check failed'

run_catalog() {
  local catalog_mode="$1" pg_options='-c default_transaction_read_only=on'
  if [[ "$catalog_mode" == apply ]]; then pg_options=''; fi
  printf 'Catalog: starting Medusa %s.\n' "$catalog_mode" >&2
  "${compose[@]}" exec -T -w /app/apps/backend/.medusa/server \
    -e "PGOPTIONS=$pg_options" \
    -e "FERREADY_CATALOG_MODE=$catalog_mode" \
    -e "FERREADY_CATALOG_RELEASE=$release" \
    -e "FERREADY_CATALOG_IMAGE=$image" \
    -e "FERREADY_CATALOG_REVIEWED=$reviewed" \
    backend ../../node_modules/.bin/medusa exec ./src/scripts/ferready-first15.js </dev/null
}

if [[ "$mode" == preview ]]; then
  run_catalog preview
  exit
fi

# Reject stale confirmation before doing I/O. The apply validates it again
# after the backup, before any catalog write.
checked="$(run_catalog check)"
grep -Fxq "Catalog review verified: $reviewed" <<< "$checked" ||
  fail 'Medusa did not confirm the reviewed plan; no backup or apply attempted'
umask 077
backup_dir=/opt/ferready/catalog-backups
[[ ! -L "$backup_dir" ]] || fail 'backup directory must not be a symlink'
install -d -m 700 "$backup_dir"
[[ -O "$backup_dir" && "$(stat -c %a "$backup_dir")" == 700 ]] ||
  fail 'backup directory must be private and owned by the operator'
free_bytes="$(df -P -B1 "$backup_dir" | awk 'NR == 2 {print $4}')"
if [[ ! "$free_bytes" =~ ^[0-9]+$ ]] || (( free_bytes <= 2 * database_size )); then
  fail 'insufficient free space for database backup'
fi
pending="$(mktemp "$backup_dir/.first15-$(date -u +%Y%m%dT%H%M%SZ)-XXXXXXXX")"
trap 'rm -f -- "$pending"' EXIT
"${compose[@]}" exec -T db pg_dump -U ferready -d ferready -w | gzip > "$pending"
if [[ ! -s "$pending" ]] || ! gzip -t "$pending"; then
  fail 'database backup verification failed'
fi
backup="$backup_dir/${pending##*/.}.sql.gz"
mv -T -- "$pending" "$backup"
trap - EXIT
printf 'Verified compressed pre-apply database backup: %s\n' "$backup"

[[ "$("${compose[@]}" ps -q backend)" == "$backend" && "$("${compose[@]}" ps -q db)" == "$db" ]] ||
  fail 'production services changed during backup'
run_catalog apply
