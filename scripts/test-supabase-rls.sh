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
run_sql supabase/migrations/20261201024637_recipe_lab_accounts.sql
run_sql supabase/migrations/20261201024704_restrict_public_rls_helper.sql
run_sql supabase/tests/account_isolation.sql
for migration in supabase/migrations/*_private_recipe_library.sql; do run_sql "$migration"; done
run_sql supabase/tests/private_library.sql
run_sql supabase/migrations/20261201035652_multi_account_enrollment.sql
run_sql supabase/tests/multi_account_enrollment.sql
for migration in supabase/migrations/*_shared_recipe_feedback.sql; do run_sql "$migration"; done
run_sql supabase/tests/shared_recipe_feedback.sql
for migration in supabase/migrations/*_shared_recipe_catalog.sql; do run_sql "$migration"; done
run_sql supabase/tests/shared_recipe_catalog.sql
for migration in supabase/migrations/*_pantry_product_metadata.sql; do run_sql "$migration"; done
run_sql supabase/tests/pantry_product_metadata.sql
for migration in supabase/migrations/*_shared_household_workspace.sql; do run_sql "$migration"; done
run_sql supabase/migrations/20261205235959_guard_pantry_package_size.sql
run_sql supabase/migrations/20261206000000_household_lookup_budget.sql
run_sql supabase/tests/shared_household_workspace.sql
run_sql supabase/migrations/20261207000000_pantry_offer_links.sql
run_sql supabase/tests/pantry_offer_links.sql
run_sql supabase/migrations/20261208000000_household_cooking_guides.sql
run_sql supabase/tests/household_cooking_guides.sql
