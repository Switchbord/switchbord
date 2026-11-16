#!/usr/bin/env bash
# BORD-1085 local harness: replay the repo's migration chain on a DISPOSABLE LOCAL PostgreSQL
# (15+), add the production-only app_private secret functions, then prove the grant holes
# before the BORD-1085 migration (RED) and their closure after it (GREEN). It also runs the
# read-only verification script, re-applies the migration (idempotency), applies it to an
# empty database (drift tolerance) and lists the locks each statement type takes.
#
# LOCAL ONLY. It refuses non-local PGHOST values. It needs a superuser (PGUSER) on a cluster
# that does NOT already have anon / authenticated / service_role / supabase_auth_admin: it
# creates those NOLOGIN roles and two scratch databases, and drops exactly what it created on
# exit. It reads no real data and contains no credentials.
#
#   PGHOST=/var/run/postgresql PGUSER=<superuser> bash supabase/verification/bord1085_local_harness/run.sh
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
migration="20261116213000_bord1085_secret_rpc_and_ops_table_grants.sql"
verify="$repo/supabase/verification/bord1085_security_grants.sql"

case "${PGHOST:-/var/run/postgresql}" in
	localhost | 127.0.0.1 | ::1 | /*) ;;
	*)
		echo "refusing: PGHOST=${PGHOST} is not local" >&2
		exit 2
		;;
esac

stamp="$(date +%s)"
db="bord1085_harness_${stamp}"
drift_db="bord1085_drift_${stamp}"
log="$(mktemp -t bord1085-harness.XXXXXX)"
psql_cmd=(psql -X -q -v ON_ERROR_STOP=1 -P pager=off)
created_roles=()

cleanup() {
	"${psql_cmd[@]}" -d postgres -c "drop database if exists ${db}" >/dev/null 2>&1 || true
	"${psql_cmd[@]}" -d postgres -c "drop database if exists ${drift_db}" >/dev/null 2>&1 || true
	for role in "${created_roles[@]}"; do
		"${psql_cmd[@]}" -d postgres -c "drop role if exists ${role}" >/dev/null 2>&1 || true
	done
	echo "cleanup: dropped ${db}, ${drift_db} and roles: ${created_roles[*]:-none}"
}
trap cleanup EXIT

is_super="$("${psql_cmd[@]}" -d postgres -Atc "select rolsuper from pg_roles where rolname = current_user")"
if [ "$is_super" != "t" ]; then
	echo "refusing: $(whoami)/${PGUSER:-} is not a superuser on this cluster" >&2
	exit 2
fi

for role in anon authenticated service_role supabase_auth_admin; do
	exists="$("${psql_cmd[@]}" -d postgres -Atc "select count(*) from pg_roles where rolname = '${role}'")"
	if [ "$exists" != "0" ]; then
		echo "refusing: role ${role} already exists on this cluster; use a disposable cluster" >&2
		exit 3
	fi
done
for role in anon authenticated service_role supabase_auth_admin; do
	attrs="nologin noinherit"
	[ "$role" = "service_role" ] && attrs="nologin noinherit bypassrls"
	"${psql_cmd[@]}" -d postgres -c "create role ${role} ${attrs}"
	created_roles+=("$role")
done

"${psql_cmd[@]}" -d postgres -c "create database ${db}"
"${psql_cmd[@]}" -d "$db" -f "$here/prelude.sql" >>"$log" 2>&1

echo "== replaying migration chain (excluding ${migration})"
count=0
failed=()
for file in "$repo"/supabase/migrations/*.sql; do
	[ "$(basename "$file")" = "$migration" ] && continue
	if [ "$(basename "$file")" = "20260421000001_vault_rpc_wrappers.sql" ]; then
		"${psql_cmd[@]}" -d "$db" -f "$here/prod_only_functions.sql" >>"$log" 2>&1
	fi
	# Data migrations that hard-code a production workspace id need a placeholder row.
	for id in $(grep -oE "'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'" "$file" | tr -d "'" | sort -u); do
		"${psql_cmd[@]}" -d "$db" -c "insert into public.workspaces (id, slug, name) values ('${id}', 'replay-${id:0:8}', 'replay placeholder') on conflict do nothing" >>"$log" 2>&1
	done
	if ! "${psql_cmd[@]}" -d "$db" -f "$file" >>"$log" 2>&1; then
		# The chain does not replay cleanly (DB-09: production drifted, e.g. columns added
		# out of band). Record and continue; the probes below fail loudly if an object the
		# BORD-1085 checks need is missing.
		failed+=("$(basename "$file")")
		continue
	fi
	count=$((count + 1))
done
echo "replayed ${count} migrations; ${#failed[@]} did not apply cleanly (skipped): ${failed[*]:-none}"

"${psql_cmd[@]}" -d "$db" -f "$here/fixture.sql" >>"$log" 2>&1 || { echo "fixture failed:" >&2; tail -15 "$log" >&2; exit 5; }

echo "== probes BEFORE ${migration} (expected: holes open)"
"${psql_cmd[@]}" -d "$db" -v phase=before -f "$here/probes.sql"

echo "== applying ${migration}"
"${psql_cmd[@]}" -d "$db" -f "$repo/supabase/migrations/$migration"

echo "== probes AFTER (expected: holes closed, service_role unchanged)"
"${psql_cmd[@]}" -d "$db" -v phase=after -f "$here/probes.sql"

echo "== read-only verification"
"${psql_cmd[@]}" -d "$db" -f "$verify"

echo "== re-applying ${migration} (idempotency)"
"${psql_cmd[@]}" -d "$db" -f "$repo/supabase/migrations/$migration"
"${psql_cmd[@]}" -d "$db" -v phase=after -f "$here/probes.sql" | tail -4
"${psql_cmd[@]}" -d "$db" -f "$verify" | grep -E "FAIL|SUMMARY" || true

echo "== drift: ${migration} on a database without any of the objects"
"${psql_cmd[@]}" -d postgres -c "create database ${drift_db}"
"${psql_cmd[@]}" -d "$drift_db" -f "$repo/supabase/migrations/$migration"

echo "== locks held by each statement type (inside a rolled-back transaction)"
"${psql_cmd[@]}" -d "$db" -f "$here/locks.sql"
