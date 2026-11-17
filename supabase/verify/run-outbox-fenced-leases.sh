#!/usr/bin/env bash
# BORD-1089: verify the fenced-lease outbox migrations against a THROWAWAY
# local Postgres (never a shared or production database).
#
#   docker run -d --rm --name outbox-verify -e POSTGRES_PASSWORD=verify \
#     -p 127.0.0.1:55439:5432 postgres:17
#   VERIFY_DATABASE_URL=postgres://postgres:verify@127.0.0.1:55439/postgres \
#     supabase/verify/run-outbox-fenced-leases.sh
#
# Creates a scratch database, loads a minimal fixture, applies the legacy
# outbox migrations it builds on, then the BORD-1089 migrations, then runs the
# assertions in outbox_fenced_leases.test.sql. Exits non-zero on any failure.
set -euo pipefail

url="${VERIFY_DATABASE_URL:?set VERIFY_DATABASE_URL to a throwaway local database}"
case "$url" in
	*@127.0.0.1:* | *@localhost:* | *@127.0.0.1/* | *@localhost/*) ;;
	*)
		echo "refusing: VERIFY_DATABASE_URL must point at 127.0.0.1 or localhost" >&2
		exit 2
		;;
esac

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
migrations="$here/../migrations"
db="outbox_lease_verify_$$"
admin_url="$url"
scratch_url="${url%/*}/$db"

psql_run() {
	psql -X -q -v ON_ERROR_STOP=1 "$@"
}

psql_run "$admin_url" -c "create database $db"
trap 'psql_run "$admin_url" -c "drop database if exists $db" >/dev/null 2>&1 || true' EXIT

psql_run "$scratch_url" -f "$here/outbox_fenced_leases.fixture.sql"
for legacy in \
	20260515000000_release_stuck_outbox_jobs.sql \
	20260708170000_claim_outbox_job_slow_lane.sql \
	20260721000000_outbox_realtime_lane_campaign_guard.sql; do
	psql_run "$scratch_url" -f "$migrations/$legacy"
done
# The fixture must reproduce the production exposure before the fix.
psql_run "$scratch_url" -c "do \$\$ begin if not has_function_privilege('anon', 'public.release_stuck_outbox_jobs(interval)', 'execute') then raise exception 'fixture does not reproduce the legacy anon EXECUTE grant'; end if; end \$\$;"
psql_run "$scratch_url" -f "$migrations/20261116120000_outbox_dead_letter_status.sql"
psql_run "$scratch_url" -f "$migrations/20261116120001_outbox_fenced_leases.sql"
# Idempotence: the additive migrations can be re-applied.
psql_run "$scratch_url" -f "$migrations/20261116120000_outbox_dead_letter_status.sql"
psql_run "$scratch_url" -f "$migrations/20261116120001_outbox_fenced_leases.sql"
psql_run "$scratch_url" -f "$here/outbox_fenced_leases.test.sql"

# Migration B without migration A must refuse cleanly and leave nothing behind.
noenum_db="${db}_noenum"
noenum_url="${url%/*}/$noenum_db"
psql_run "$admin_url" -c "create database $noenum_db"
trap 'psql_run "$admin_url" -c "drop database if exists $db" >/dev/null 2>&1 || true; psql_run "$admin_url" -c "drop database if exists $noenum_db" >/dev/null 2>&1 || true' EXIT
psql_run "$noenum_url" -f "$here/outbox_fenced_leases.fixture.sql"
for legacy in \
	20260515000000_release_stuck_outbox_jobs.sql \
	20260708170000_claim_outbox_job_slow_lane.sql \
	20260721000000_outbox_realtime_lane_campaign_guard.sql; do
	psql_run "$noenum_url" -f "$migrations/$legacy"
done
if b_output="$(psql_run "$noenum_url" -f "$migrations/20261116120001_outbox_fenced_leases.sql" 2>&1)"; then
	echo "expected 20261116120001 to refuse without the dead_letter enum value" >&2
	exit 1
fi
if ! grep -q "apply 20261116120000_outbox_dead_letter_status.sql first" <<<"$b_output"; then
	echo "unexpected failure applying 20261116120001 without 20261116120000:" >&2
	echo "$b_output" >&2
	exit 1
fi
leftover="$(psql -X -tA "$noenum_url" -c "select count(*) from information_schema.columns where table_name = 'outbox_jobs' and column_name = 'lease_token'")"
if [ "$leftover" != "0" ]; then
	echo "20261116120001 left columns behind after refusing" >&2
	exit 1
fi
echo "outbox fenced-lease verification: OK"
