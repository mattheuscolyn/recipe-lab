#!/usr/bin/env bash
set -euo pipefail
container=$(docker run --rm -d -e POSTGRES_HOST_AUTH_METHOD=trust postgres:17-alpine)
trap 'docker stop "$container" > /dev/null' EXIT
for attempt in {1..25}; do
  if docker exec "$container" pg_isready -h 127.0.0.1 -U postgres > /dev/null; then break; fi
  sleep 1
done
run_sql() { docker exec -i "$container" psql -U postgres -v ON_ERROR_STOP=1 < "$1"; }
run_sql supabase/tests/auth_stub.sql
for migration in supabase/migrations/*.sql; do run_sql "$migration"; done
run_sql supabase/tests/account_isolation.sql
