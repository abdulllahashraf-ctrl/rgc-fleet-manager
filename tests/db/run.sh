#!/usr/bin/env bash
# Runs every schema file in order on an empty Postgres database, twice (they must be safe to re-run), then the rule tests.
# Needs PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE pointing at a throwaway database.
set -euo pipefail
cd "$(dirname "$0")/../.."
P="psql -v ON_ERROR_STOP=1 -q -X"
$P -c "drop schema if exists public cascade; create schema public; grant all on schema public to public;" >/dev/null
$P -f tests/db/stub.sql >/dev/null
for pass in 1 2; do
  for f in supabase/0*.sql supabase/1*.sql supabase/2*.sql; do
    case "$f" in *02_vehicles.sql|*07_repairs_import.sql|*10_targets_october_import.sql) continue;; esac
    $P -f "$f" >/dev/null 2>&1 || { echo "Failed: $f (pass $pass)"; $P -f "$f"; exit 1; }
  done
done
$P -f tests/db/rules.sql
