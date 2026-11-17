#!/usr/bin/env bash
# BORD-1085 local harness: replay the repo's migration chain on a DISPOSABLE LOCAL PostgreSQL,
# add the production-only app_private secret functions, then prove the grant holes before the
# BORD-1085 migration (RED) and their closure after it (GREEN). It also lists every public
# SECURITY DEFINER function that writes an ops table, runs the read-only verification script,
# re-applies the migration (idempotency), applies it to an empty database (drift tolerance)
# and lists the locks each statement type takes.
#
# LOCAL ONLY: it refuses non-local PGHOST values, reads no real data and holds no credentials.
#
# Modes (BORD1085_MODE):
#   plain     (default) PostgreSQL 15+ as a superuser on a cluster WITHOUT anon /
#             authenticated / service_role / supabase_auth_admin. It creates those NOLOGIN roles
#             and two scratch databases, and drops exactly what it created on exit.
#   supabase  The Supabase Postgres image (public.ecr.aws/supabase/postgres:17.6.x), connected
#             as the NON-superuser `postgres`, exactly like the production apply. It uses the
#             image's own roles (never creates or drops roles) and two scratch databases owned
#             by postgres, which it drops on exit.
#
#   PGHOST=127.0.0.1 PGPORT=5432 PGUSER=postgres bash supabase/verification/bord1085_local_harness/run.sh
#   BORD1085_MODE=supabase PGHOST=127.0.0.1 PGPORT=<port> PGUSER=postgres PGPASSWORD=<local> bash .../run.sh
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
migration="20261116213000_bord1085_secret_rpc_and_ops_table_grants.sql"
verify="$repo/supabase/verification/bord1085_security_grants.sql"
mode="${BORD1085_MODE:-plain}"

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

q() { "${psql_cmd[@]}" -d postgres -Atc "$1"; }

echo "== target: $(q "select version()")"
echo "   as $(q "select current_user || ' (superuser=' || rolsuper || ')' from pg_roles where rolname = current_user"), mode=${mode}"

case "$mode" in
plain)
	if [ "$(q "select rolsuper from pg_roles where rolname = current_user")" != "t" ]; then
		echo "refusing: plain mode needs a superuser" >&2
		exit 2
	fi
	for role in anon authenticated service_role supabase_auth_admin; do
		if [ "$(q "select count(*) from pg_roles where rolname = '${role}'")" != "0" ]; then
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
	;;
supabase)
	if [ "$(q "select count(*) from pg_roles where rolname in ('anon', 'authenticated', 'service_role', 'supabase_admin')")" != "4" ]; then
		echo "refusing: supabase mode needs the Supabase image roles" >&2
		exit 3
	fi
	if [ "$(q "select rolsuper from pg_roles where rolname = current_user")" = "t" ]; then
		echo "refusing: supabase mode applies as the non-superuser postgres, like production" >&2
		exit 2
	fi
	echo "   image roles: $(q "select string_agg(rolname || '(inherit=' || rolinherit || ',bypassrls=' || rolbypassrls || ',' || current_user || '_member=' || pg_has_role(current_user, oid, 'MEMBER') || ')', ' ' order by rolname) from pg_roles where rolname in ('anon', 'authenticated', 'service_role')")"
	;;
*)
	echo "unknown BORD1085_MODE=${mode}" >&2
	exit 2
	;;
esac

"${psql_cmd[@]}" -d postgres -c "create database ${db}"
"${psql_cmd[@]}" -d "$db" -f "$here/prelude.sql" >>"$log" 2>&1 || {
	echo "prelude failed:" >&2
	tail -15 "$log" >&2
	exit 5
}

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
		"${psql_cmd[@]}" -d "$db" -c "insert into public.workspaces (id, slug, name) values ('${id}', 'replay-${id:0:8}', 'replay placeholder') on conflict do nothing" >>"$log" 2>&1 || true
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

"${psql_cmd[@]}" -d "$db" -f "$here/fixture.sql" >>"$log" 2>&1 || {
	echo "fixture failed:" >&2
	tail -15 "$log" >&2
	exit 5
}

echo "== public SECURITY DEFINER functions that write ops tables, BEFORE"
"${psql_cmd[@]}" -d "$db" -f "$here/enumerate_secdef.sql"

echo "== verification BEFORE (expected: FAIL rows = the holes)"
"${psql_cmd[@]}" -d "$db" -f "$verify" | grep -E "SUMMARY" || true

echo "== probes BEFORE ${migration} (expected: holes open)"
"${psql_cmd[@]}" -d "$db" -v phase=before -f "$here/probes.sql"

echo "== applying ${migration}"
"${psql_cmd[@]}" -d "$db" -f "$repo/supabase/migrations/$migration"

echo "== probes AFTER (expected: holes closed, service_role unchanged)"
"${psql_cmd[@]}" -d "$db" -v phase=after -f "$here/probes.sql"

echo "== public SECURITY DEFINER functions that write ops tables, AFTER"
"${psql_cmd[@]}" -d "$db" -f "$here/enumerate_secdef.sql"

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
