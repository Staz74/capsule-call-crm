#!/usr/bin/env bash
set -euo pipefail
# CI's isolated PostgreSQL service only.
db_url="${DATABASE_URL:?}"
createdb --maintenance-db="$db_url" task_rls_test
test_url="${db_url%/*}/task_rls_test"
container=""
cleanup() {
  if [[ -n "$container" ]]; then
    if [[ "${1:-0}" != 0 ]]; then docker logs "$container" >&2 || true; fi
    docker rm -f "$container" >/dev/null
  fi
}
trap 'cleanup "$?"' EXIT
psql "$test_url" -v ON_ERROR_STOP=1 -f tests/sql/task-returning-fixture.sql >/dev/null
psql "$test_url" -v ON_ERROR_STOP=1 -f supabase/migrations/20261223100000_task_insert_returning_visibility.sql >/dev/null
export POSTGREST_JWT_SECRET="capsule-isolated-test-only-0123456789abcdef"
container=$(docker run -d --rm --network host \
  -e "PGRST_DB_URI=$test_url" -e PGRST_DB_SCHEMAS=public \
  -e PGRST_DB_ANON_ROLE=anon -e "PGRST_JWT_SECRET=$POSTGREST_JWT_SECRET" \
  -e PGRST_SERVER_PORT=33001 postgrest/postgrest:v12.2.3)
export POSTGREST_URL=http://127.0.0.1:33001
node tests/task-returning-postgrest.mjs
