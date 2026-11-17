#!/usr/bin/env bash
# BORD-1086 (S4): rebuild the schema from supabase/migrations (Supabase Postgres image, as the
# non-superuser postgres, like production) and diff it against a production schema dump.
#
#   bash supabase/verification/schema-drift/run.sh /path/to/prod-schema.sql [OUT_DIR]
#
# The production dump is an input only: take it read-only with
#   pg_dump --schema-only (pg_dump 17, e.g. the postgres:17 image)
# and never commit it. Reports go to OUT_DIR (default: a fresh 0700 dir under $TMPDIR).
# Local only: everything runs against a throwaway container that is removed on exit.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
prod="${1:?usage: run.sh PROD_SCHEMA_DUMP.sql [OUT_DIR]}"
out="${2:-${TMPDIR:-/tmp}/schema-drift-$(date -u +%Y%m%dT%H%M%SZ)}"
mkdir -p "$out"
chmod 700 "$out"

export PG_HARNESS_NAME="${PG_HARNESS_NAME:-sb-schema-drift}"
export PG_HARNESS_PORT="${PG_HARNESS_PORT:-54341}"
export PG_HARNESS_REST_PORT="${PG_HARNESS_REST_PORT:-54342}"
export PG_HARNESS_NO_REST=1
trap 'bash "$here/../pg-harness/down.sh" >/dev/null 2>&1 || true' EXIT

bash "$here/../pg-harness/up.sh"

# Same pg_dump build as the production dump (17.x from the postgres:17 image), so output format
# differences do not show up as drift.
docker run --rm --network "container:${PG_HARNESS_NAME}" "${PG_DUMP_IMAGE:-postgres:17}" \
	pg_dump -h 127.0.0.1 -U postgres -d postgres --schema-only >"$out/replay-schema.sql"

python3 "$here/schema_diff.py" "$prod" "$out/replay-schema.sql" \
	--json "$out/drift.json" --markdown "$out/drift.md"
echo "reports: $out/drift.md, $out/drift.json"
