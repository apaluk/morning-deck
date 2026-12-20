#!/bin/sh
# Runs the files of db/migrations/ in the order of their names, each one once, each in one transaction.
# The connection comes from the PG* variables. The folder is the first argument (default: next to this script).
set -eu
dir="${1:-$(dirname "$0")/migrations}"
psql -q -v ON_ERROR_STOP=1 <<'SQL'
CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());
SQL
for f in "$dir"/*.sql; do
  [ -f "$f" ] || continue
  name=$(basename "$f")
  done=$(echo "SELECT 1 FROM schema_migrations WHERE name = :'name'" | psql -q -t -A -v ON_ERROR_STOP=1 -v name="$name")
  [ "$done" = 1 ] && continue
  { cat "$f"; printf "\n;\nINSERT INTO schema_migrations (name) VALUES (:'name');\n"; } | psql -q -1 -v ON_ERROR_STOP=1 -v name="$name"
done
