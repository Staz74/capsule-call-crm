#!/usr/bin/env bash
set -euo pipefail
: "${DATABASE_URL:?DATABASE_URL requis}"
node -e 'const u=new URL(process.env.DATABASE_URL); if(!["localhost","127.0.0.1"].includes(u.hostname)) throw Error("Base locale uniquement")'
db_name="capsule_daily_completion_test_${BASHPID}"
test_url="${DATABASE_URL%/*}/$db_name"
container="capsule-daily-completion-${BASHPID}"
created=0
cleanup() {
  docker rm -f "$container" >/dev/null 2>&1 || true
  if [[ "$created" = 1 ]]; then dropdb --maintenance-db="$DATABASE_URL" "$db_name"; fi
}
trap cleanup EXIT
createdb --maintenance-db="$DATABASE_URL" "$db_name"
created=1
psql "$test_url" -v ON_ERROR_STOP=1 \
  -f tests/fixtures/daily-completion-schema.sql \
  -f tests/fixtures/daily-merge-function.sql \
  -f supabase/migrations/20261224050050_atomic_daily_task_completion.sql \
  -f tests/fixtures/daily-completion-seed.sql \
  -f tests/fixtures/daily-completion-lock.sql >/dev/null
export POSTGREST_URL=http://127.0.0.1:33002
export POSTGREST_JWT_SECRET=capsule-isolated-test-only-0123456789abcdef
docker run -d --name "$container" --network host \
  -e PGRST_DB_URI="$test_url" -e PGRST_DB_SCHEMAS=public -e PGRST_DB_ANON_ROLE=anon \
  -e PGRST_JWT_SECRET="$POSTGREST_JWT_SECRET" -e PGRST_SERVER_PORT=33002 \
  postgrest/postgrest:v12.2.3 >/dev/null
for _ in {1..40}; do
  if curl -fsS "$POSTGREST_URL/" >/dev/null 2>&1; then break; fi
  sleep 0.5
done
curl -fsS "$POSTGREST_URL/" >/dev/null
psql "$test_url" -v ON_ERROR_STOP=1 \
  -f supabase/migrations/20261228144500_preserve_legacy_task_history.sql \
  -f tests/sql/legacy-task-history-guard.sql
node --test tests/daily-completion-postgrest.mjs
