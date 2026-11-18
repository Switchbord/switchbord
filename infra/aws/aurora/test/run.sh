#!/usr/bin/env bash
# BORD-1107 (A2): Aurora restore rehearsal + PostgREST parity harness. LOCAL / CI ONLY.
#
#   bash infra/aws/aurora/test/run.sh
#
# 1. T1 harness (supabase/verification/pg-harness/up.sh): Supabase Postgres image + every migration,
#    plus GoTrue's auth function bodies (test/t1-gotrue-auth-functions.sql) = what production runs.
# 2. pg_dump --schema-only -Fc with the postgres:17 client (the build that made the production dump).
# 3. Aurora simulator: plain postgres:17 whose master `postgres` is NOSUPERUSER CREATEROLE CREATEDB and a
#    member of rds_superuser, like Aurora. The bootstrap superuser `rdsadmin` is used ONLY for the steps
#    marked "superuser-simulated RDS allowance" (BYPASSRLS, event triggers, untrusted extensions); R1 must
#    confirm those on real Aurora.
# 4. RED: restores without 01-auth-shim.sql (custody-era filter, then only the shim missing).
#    GREEN: 00 -> 01 -> filtered pg_restore --no-owner -> 02 -> verify.sql (+ tamper and idempotence runs).
# 5. set-authenticator-password.sh with an injected random secret; login as authenticator proven.
# 6. PostgREST v14.4 with identical settings in front of both databases; test_parity.py compares the
#    request matrix, the grant matrix, per-role timeouts, the DDL watch and the 03 fallback.
#
# Every container, port and URL is local (127.0.0.1); the script refuses a remote Docker daemon.
# Environment (all optional):
#   AURORA_COMPAT_PREFIX      container prefix (default sb-aurora-compat): <p>, <p>-rest, <p>-aurora, <p>-aurora-rest
#   AURORA_COMPAT_T1_PORT / _T1_REST_PORT / _SIM_PORT / _SIM_REST_PORT   (default 55511 / 55512 / 55513 / 55514)
#   AURORA_COMPAT_PG_IMAGE    (default postgres:17)   AURORA_COMPAT_REST_IMAGE (default public.ecr.aws/supabase/postgrest:v14.4)
#   AURORA_COMPAT_WORKDIR     evidence dir (default: new mktemp dir, mode 0700)
#   AURORA_COMPAT_REUSE_T1=1  reuse a running T1 container of the same name (local iteration)
#   AURORA_COMPAT_KEEP=1      leave the containers running at the end
#   PG_HARNESS_IMAGE          Supabase Postgres image for T1 (up.sh default)
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
aurora="$(cd "$here/.." && pwd)"
repo="$(cd "$aurora/../../.." && pwd)"
prefix="${AURORA_COMPAT_PREFIX:-sb-aurora-compat}"
t1="$prefix"
t1_rest="$prefix-rest"
sim="$prefix-aurora"
sim_rest="$prefix-aurora-rest"
t1_port="${AURORA_COMPAT_T1_PORT:-55511}"
t1_rest_port="${AURORA_COMPAT_T1_REST_PORT:-55512}"
sim_port="${AURORA_COMPAT_SIM_PORT:-55513}"
sim_rest_port="${AURORA_COMPAT_SIM_REST_PORT:-55514}"
pg_image="${AURORA_COMPAT_PG_IMAGE:-postgres:17}"
rest_image="${AURORA_COMPAT_REST_IMAGE:-public.ecr.aws/supabase/postgrest:v14.4}"
work="${AURORA_COMPAT_WORKDIR:-$(mktemp -d "${TMPDIR:-/tmp}/aurora-compat.XXXXXX")}"
mkdir -p "$work"
chmod 700 "$work"
summary="$work/summary.txt"
: >"$summary"
started="$(date +%s)"

case "${DOCKER_HOST:-}" in
"" | unix://*) ;;
*)
	echo "refusing: DOCKER_HOST=${DOCKER_HOST} is not a local socket" >&2
	exit 2
	;;
esac
for p in "$t1_port" "$t1_rest_port" "$sim_port" "$sim_rest_port"; do
	[[ "$p" =~ ^[0-9]+$ ]] || {
		echo "refusing: port '$p' is not numeric" >&2
		exit 2
	}
done

log() { echo "== $*"; }
note() { echo "$*" | tee -a "$summary"; }
fail() {
	echo "FAIL: $*" | tee -a "$summary" >&2
	exit 1
}
rand_hex() { od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'; }

cleanup() {
	local rc=$?
	if [ "${AURORA_COMPAT_KEEP:-0}" != "1" ]; then
		docker stop "$t1_rest" "$sim_rest" "$sim" >/dev/null 2>&1 || true
		if [ "${AURORA_COMPAT_REUSE_T1:-0}" != "1" ]; then
			PG_HARNESS_NAME="$t1" PG_HARNESS_ENV_FILE="$work/t1.env" bash "$repo/supabase/verification/pg-harness/down.sh" >/dev/null 2>&1 || true
		fi
	fi
	echo "== evidence: $work (exit $rc, $(($(date +%s) - started)) s)"
}
trap cleanup EXIT

t1_sql() { docker exec -i "$t1" psql -X -q -h 127.0.0.1 -v ON_ERROR_STOP=1 -P pager=off "$@"; }
sim_pg() { docker exec -i "$sim" psql -X -q -h 127.0.0.1 -U postgres -v ON_ERROR_STOP=1 -P pager=off "$@"; }
sim_super() { docker exec -i "$sim" psql -X -q -h 127.0.0.1 -U rdsadmin -v ON_ERROR_STOP=1 -P pager=off "$@"; }
# The statements between "-- >>> rds-allowance" and "-- <<< rds-allowance" in a file.
allowance_block() { awk '/^-- >>> rds-allowance/{on=1; next} /^-- <<< rds-allowance/{on=0} on' "$1"; }

for c in "$t1_rest" "$sim" "$sim_rest"; do
	if docker ps -a --format '{{.Names}}' | grep -qx "$c"; then
		fail "container $c already exists (stop it first)"
	fi
done

# ---------------------------------------------------------------------------------------------- 1. T1
if [ "${AURORA_COMPAT_REUSE_T1:-0}" = "1" ] && docker ps --format '{{.Names}}' | grep -qx "$t1"; then
	log "reusing running T1 container $t1"
else
	log "T1 harness $t1 (migrations replay, no PostgREST yet)"
	PG_HARNESS_NAME="$t1" PG_HARNESS_PORT="$t1_port" PG_HARNESS_REST_PORT="$t1_rest_port" \
		PG_HARNESS_REST_IMAGE="$rest_image" PG_HARNESS_NO_REST=1 PG_HARNESS_ENV_FILE="$work/t1.env" \
		bash "$repo/supabase/verification/pg-harness/up.sh"
fi
# Make T1 look like production: GoTrue's auth function bodies (owner supabase_auth_admin, as GoTrue), and no
# pg_graphql (production's extension list has none; dropping it leaves Supabase's graphql_public placeholder).
t1_sql -U supabase_admin -d postgres -c 'set role supabase_auth_admin' -f - <"$here/t1-gotrue-auth-functions.sql"
t1_sql -U supabase_admin -d postgres -c 'drop extension if exists pg_graphql'
# Leftovers of a previous run must not reach the dump.
t1_sql -U postgres -d postgres -c 'drop function if exists public.sb12_test_whoami(), public.sb12_test_has_access(uuid), public.sb12_test_sleep(double precision); drop table if exists public.sb12_test_safeupdate, public.sb12_test_ddl_watch_on, public.sb12_test_ddl_watch_off'
t1_policies="$(t1_sql -U postgres -d postgres -At -c "select count(*) from pg_policies where schemaname = 'public'")"
t1_auth_policies="$(t1_sql -U postgres -d postgres -At -c "select count(distinct d.objid) from pg_depend d where d.classid = 'pg_policy'::regclass and d.refclassid = 'pg_proc'::regclass and d.refobjid in (select oid from pg_proc where pronamespace = 'auth'::regnamespace)")"
note "T1 replay: public policies=${t1_policies}, policies depending on auth.* functions=${t1_auth_policies}"

# ------------------------------------------------------------------------------------- 2. schema dump
log "pg_dump --schema-only -Fc ($pg_image client)"
docker run --rm --network "container:$t1" -v "$work:/w" "$pg_image" \
	pg_dump -h 127.0.0.1 -U postgres -d postgres --schema-only -Fc -f /w/t1-schema.dump
docker run --rm -v "$work:/w" "$pg_image" pg_restore -l /w/t1-schema.dump >"$work/toc-full.list"
note "dump: $(docker run --rm "$pg_image" pg_dump --version), TOC entries=$(grep -cE '^[0-9]+;' "$work/toc-full.list")"

# --------------------------------------------------------------------------------- 3. Aurora simulator
log "Aurora simulator $sim ($pg_image)"
sim_super_pw="$(rand_hex 16)"
master_pw="$(rand_hex 16)"
POSTGRES_PASSWORD="$sim_super_pw" docker run -d --rm --name "$sim" \
	-p "127.0.0.1:${sim_port}:5432" -p "127.0.0.1:${sim_rest_port}:3000" \
	-e POSTGRES_USER=rdsadmin -e POSTGRES_PASSWORD "$pg_image" >/dev/null
for _ in $(seq 1 60); do
	docker exec "$sim" psql -X -h 127.0.0.1 -U rdsadmin -d postgres -Atc 'select 1' >/dev/null 2>&1 && break
	sleep 1
done
# Aurora-like master: not a superuser, CREATEROLE CREATEDB, member of rds_superuser. Password via stdin.
printf "create role rds_superuser nologin;\ngrant pg_monitor, pg_signal_backend to rds_superuser;\ncreate role postgres login nosuperuser inherit createdb createrole password '%s';\ngrant rds_superuser to postgres;\n" "$master_pw" |
	sim_super -d postgres -f -
umask 077
printf '127.0.0.1:%s:*:postgres:%s\n' "$sim_port" "$master_pw" >"$work/master.pgpass"
umask 022
# superuser-simulated RDS allowance: the master may CREATE EXTENSION for extensions on the RDS allow-list
# even when they are not marked trusted (pg_stat_statements). Mark those trusted in the simulator only.
dump_exts="$(grep -oE '^[0-9]+; [0-9]+ [0-9]+ EXTENSION - [^ ]+' "$work/toc-full.list" | awk '{print $NF}' | tr -d '"' | sort -u)"
for ext in $dump_exts; do
	grep -qx "$ext" "$aurora/aurora-17.11-available-extensions.txt" || continue
	trusted="$(sim_super -d postgres -At -c "select bool_or(trusted) from pg_available_extension_versions where name = '$ext'")"
	if [ "$trusted" = "f" ]; then
		docker exec -u root "$sim" sh -c "echo 'trusted = true' >> \"\$(pg_config --sharedir)/extension/${ext}.control\""
		note "superuser-simulated RDS allowance: extension ${ext} marked trusted in the simulator"
	fi
done
for db in switchbord red_custody red_noshim; do
	sim_pg -d postgres -c "create database $db"
done

# ------------------------------------------------------------------------------------ 4. 00-roles.sql
log "00-roles.sql as the master"
set +e
out="$(sim_pg -d postgres -f - <"$aurora/00-roles.sql" 2>&1)"
rc=$?
set -e
echo "$out" >"$work/00-roles.first.log"
if [ "$rc" -eq 0 ] || ! grep -q 'ALTER ROLE service_role BYPASSRLS was refused' <<<"$out"; then
	fail "00-roles.sql on a non-superuser master should stop at the BYPASSRLS allowance (rc=$rc)"
fi
note "00-roles.sql as master: stopped at the BYPASSRLS allowance as designed (rc=$rc): $(grep -o 'ALTER ROLE service_role BYPASSRLS was refused[^)]*)' <<<"$out" | head -1)"
allowance_block "$aurora/00-roles.sql" | sim_super -d postgres -f -
note "superuser-simulated RDS allowance: 00-roles.sql BYPASSRLS block run as rdsadmin"
sim_pg -d postgres -f - <"$aurora/00-roles.sql"
note "00-roles.sql re-run as master: exit 0 (idempotent)"

# ------------------------------------------------------------------------------------- 5. RED restores
restore() { # db toc-list log [user]
	set +e
	docker run --rm --network "container:$sim" -v "$work:/w" "$pg_image" \
		pg_restore -h 127.0.0.1 -U "${4:-postgres}" -d "$1" --no-owner --verbose \
		--jobs "${AURORA_COMPAT_RESTORE_JOBS:-1}" -L "/w/$2" /w/t1-schema.dump 2>"$work/$3"
	local r=$?
	set -e
	# restore_log.py exits 1 on any failed TOC entry (the R1 runbook's gate); the RED runs fail on purpose, so the
	# harness asserts the counts from the JSON itself.
	python3 "$here/restore_log.py" "$work/$3" "$work/toc-full.list" --json "$work/$3.json" | tee -a "$summary" || true
	return $r
}
json_get() { python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(eval(sys.argv[2], {}, {"d": d}))' "$1" "$2"; }

log "RED 1: custody-era filter, no shim (reproduces the 2026-11-16 failure classes)"
python3 "$aurora/filter_toc.py" "$work/toc-full.list" "$work/toc-red-custody.list" --excluded "$work/toc-red-custody.excluded.tsv" \
	--keep-reason auth_schema_precreated_by_shim --keep-reason default_acl_of_platform_role \
	--keep-reason vault_object_acl --keep-reason pg_catalog_acl | tee -a "$summary"
restore red_custody toc-red-custody.list restore-red-custody.log || true
red1="$work/restore-red-custody.log.json"
red1_policy="$(json_get "$red1" 'd["by_type"].get("POLICY", 0)')"
red1_bord1107="$(json_get "$red1" 'sum(v for k, v in d["by_class"].items() if k in ("auth_function_missing", "default_privileges_denied", "vault_object_missing", "pg_catalog_grant_denied"))')"
red1_other="$(json_get "$red1" 'sum(v for k, v in d["by_class"].items() if k not in ("auth_function_missing", "default_privileges_denied", "vault_object_missing", "pg_catalog_grant_denied", "extension_object_grant_denied"))')"
note "RED 1 result: ${red1_bord1107} failed TOC entries of the four 2026-11-16 classes ($(json_get "$red1" 'd["by_class"]')); other classes: ${red1_other}"
[ "$red1_other" = "0" ] || fail "RED 1: unexpected failure classes"

log "RED 2: default filter, 01-auth-shim.sql NOT applied"
python3 "$aurora/filter_toc.py" "$work/toc-full.list" "$work/toc-red-noshim.list" --excluded "$work/toc-red-noshim.excluded.tsv" \
	--keep-reason auth_schema_precreated_by_shim | tee -a "$summary"
restore red_noshim toc-red-noshim.list restore-red-noshim.log || true
red2_failed="$(json_get "$work/restore-red-noshim.log.json" 'd["failed_toc_entries"]')"
red2_auth="$(json_get "$work/restore-red-noshim.log.json" 'd["by_class"].get("auth_function_missing", 0)')"
red2_sim_only="$(json_get "$work/restore-red-noshim.log.json" 'd["by_class"].get("extension_object_grant_denied", 0)')"
red2_policies="$(sim_pg -d red_noshim -At -c "select count(*) from pg_policies where schemaname = 'public'")"
note "RED 2 result: ${red2_failed} failed TOC entries (${red2_auth} POLICY on missing auth.uid()); public policies restored ${red2_policies}/${t1_policies}"
[ "$red2_failed" = "$((red2_auth + red2_sim_only))" ] || fail "RED 2: unexpected failure classes besides the missing auth functions"
[ "$red2_auth" = "$t1_auth_policies" ] || fail "RED 2: ${red2_auth} policy failures, expected ${t1_auth_policies} (policies using auth.*)"
[ "$red1_policy" = "$t1_auth_policies" ] || fail "RED 1: ${red1_policy} policy failures, expected ${t1_auth_policies}"

# ----------------------------------------------------------------------------------- 6. GREEN restore
log "GREEN: 01-auth-shim.sql, filtered pg_restore --no-owner, 02-post-restore.sql"
sim_pg -d switchbord -f - <"$aurora/01-auth-shim.sql"
python3 "$aurora/filter_toc.py" "$work/toc-full.list" "$work/toc-green.list" --excluded "$work/toc-green.excluded.tsv" \
	--summary-json "$work/toc-green.summary.json" | tee -a "$summary"
restore switchbord toc-green.list restore-green.log || true
green="$work/restore-green.log.json"
green_failed="$(json_get "$green" 'd["failed_toc_entries"]')"
green_sim_only="$(json_get "$green" 'd["by_class"].get("extension_object_grant_denied", 0)')"
[ "$green_failed" = "$green_sim_only" ] || fail "GREEN restore: $((green_failed - green_sim_only)) failed TOC entries (see $work/restore-green.log)"
if [ "$green_sim_only" != "0" ]; then
	# superuser-simulated RDS allowance: GRANTs on objects of an extension the simulator created through the trusted
	# flag (owned by its bootstrap superuser there). Same TOC entries, re-run as rdsadmin.
	json_get "$green" '"\n".join(e["toc_id"] for e in d["entries"] if e["class"] == "extension_object_grant_denied")' >"$work/green-allowance.ids"
	grep -E "^($(paste -sd'|' "$work/green-allowance.ids"));" "$work/toc-green.list" >"$work/toc-green-allowance.list"
	restore switchbord toc-green-allowance.list restore-green-allowance.log rdsadmin || fail "allowance re-run of the extension ACL entries failed"
	note "superuser-simulated RDS allowance: ${green_sim_only} ACL entries on trusted-extension objects re-run as rdsadmin (simulator-only; none failed on Aurora on 2026-11-16)"
fi

set +e
out="$(sim_pg -d switchbord -f - <"$aurora/02-post-restore.sql" 2>&1)"
rc=$?
set -e
echo "$out" >"$work/02-post-restore.first.log"
if [ "$rc" -eq 0 ] || ! grep -q 'creating the PostgREST DDL-watch event triggers was refused' <<<"$out"; then
	fail "02-post-restore.sql on a non-superuser master should stop at the event-trigger allowance (rc=$rc)"
fi
note "02-post-restore.sql as master: stopped at the event-trigger allowance as designed (rc=$rc)"
allowance_block "$aurora/02-post-restore.sql" | sim_super -d switchbord -f -
note "superuser-simulated RDS allowance: 02-post-restore.sql event-trigger block run as rdsadmin"
sim_pg -d switchbord -f - <"$aurora/02-post-restore.sql"
green_policies="$(sim_pg -d switchbord -At -c "select count(*) from pg_policies where schemaname = 'public'")"
note "GREEN result: 0 failed TOC entries; public policies ${green_policies}/${t1_policies}"
[ "$green_policies" = "$t1_policies" ] || fail "GREEN: policy count ${green_policies} != replay ${t1_policies}"

verify() { # db [extra psql args...]
	local db="$1"
	shift
	sim_pg -d "$db" -v expected_public_policies="$t1_policies" "$@" -f - <"$aurora/verify.sql"
}
log "verify.sql"
verify switchbord | tee "$work/verify-green.txt"
note "verify.sql (GREEN): $(grep 'verify.sql summary' "$work/verify-green.txt")"

# verify.sql must catch tampering (each tamper is reverted right after).
tamper() { # label tamper-sql revert-sql expected-fail-check
	sim_super -d switchbord -c "$2"
	set +e
	local o
	o="$(verify switchbord 2>&1)"
	local r=$?
	set -e
	sim_super -d switchbord -c "$3"
	if [ "$r" -eq 0 ] || ! grep -q "^FAIL $4" <<<"$o"; then
		fail "verify.sql did not catch tamper '$1' (rc=$r)"
	fi
	note "verify.sql tamper '$1': exit $r, $(grep "^FAIL $4" <<<"$o" | head -1)"
}
tamper "service_role member of pg_read_all_data" "grant pg_read_all_data to service_role" "revoke pg_read_all_data from service_role" "api_roles_member_of_nothing"
tamper "authenticated statement_timeout 0" "alter role authenticated set statement_timeout = 0" "alter role authenticated set statement_timeout = '8s'" "role_settings_as_measured"
tamper "authenticator member of rds_superuser" "grant rds_superuser to authenticator" "revoke rds_superuser from authenticator" "authenticator_member_of_exactly_api_roles"
tamper "auth.uid() body changed" "create or replace function auth.uid() returns uuid language sql stable as \$\$ select null::uuid \$\$" "$(sed -n '/^CREATE OR REPLACE FUNCTION auth.uid()/,/\$\$;/p' "$aurora/01-auth-shim.sql")" "auth_function_bodies_match_gotrue"
# A policy counts as the 03 fallback only by its exact shape (PERMISSIVE FOR ALL TO service_role USING (true)
# WITH CHECK (true)), never by its name; in bypassrls mode no fallback policy may be left at all.
tamper "policy named sb12_service_role_all for anon" \
	"create policy sb12_service_role_all on public.contacts for all to anon using (true) with check (true)" \
	"drop policy sb12_service_role_all on public.contacts" "fallback_policies_exact_shape_bypassrls"
tamper "stale exact-shape fallback policy while service_role has BYPASSRLS" \
	"create policy sb12_service_role_all on public.contacts for all to service_role using (true) with check (true)" \
	"drop policy sb12_service_role_all on public.contacts" "fallback_policies_exact_shape_bypassrls"

# RT change capture (BORD-1102; ADR rt.md section 11): public realtime_* objects are server-only. The probes are
# created and dropped again; RT's own objects (present when the dump has RT's migration) are touched only by a
# GRANT/REVOKE pair that restores their ACL, and a stand-in is created (and dropped) only when they are absent.
tamper "public.realtime_probe table through postgres's default privileges" \
	"set role postgres; create table public.realtime_probe (id int)" \
	"drop table public.realtime_probe" "no_client_privileges_on_realtime_relations"
tamper "column SELECT on public.realtime_probe for authenticated" \
	"create table public.realtime_probe (id int, note text); grant select (note) on public.realtime_probe to authenticated" \
	"drop table public.realtime_probe" "no_client_privileges_on_realtime_relations"
tamper "EXECUTE on public.realtime_probe_fn() for anon" \
	"create function public.realtime_probe_fn() returns int language sql as 'select 1'; revoke all on function public.realtime_probe_fn() from public; grant execute on function public.realtime_probe_fn() to anon" \
	"drop function public.realtime_probe_fn()" "no_client_execute_on_realtime_functions"
rt_tbl=public.realtime_capture_settings
rt_fn='public.realtime_release_publish(uuid, text)'
rt_standin='sb12 verify tamper stand-in'
tamper "service_role gains UPDATE on $rt_tbl" \
	"do \$\$ begin if to_regclass('$rt_tbl') is null then create table $rt_tbl (id boolean primary key); comment on table $rt_tbl is '$rt_standin'; grant select on $rt_tbl to service_role; end if; end \$\$; grant update on $rt_tbl to service_role" \
	"revoke update on $rt_tbl from service_role; do \$\$ begin if obj_description('$rt_tbl'::regclass, 'pg_class') = '$rt_standin' then drop table $rt_tbl; end if; end \$\$" \
	"realtime_service_role_privileges_as_migration"
tamper "service_role loses EXECUTE on $rt_fn" \
	"do \$\$ begin if to_regprocedure('$rt_fn') is null then create function $rt_fn returns void language plpgsql as \$f\$ begin end \$f\$; comment on function $rt_fn is '$rt_standin'; end if; end \$\$; revoke all on function $rt_fn from public, service_role" \
	"do \$\$ begin if obj_description('$rt_fn'::regprocedure, 'pg_proc') = '$rt_standin' then drop function $rt_fn; else grant execute on function $rt_fn to service_role; end if; end \$\$" \
	"realtime_service_role_privileges_as_migration"
# authenticator holds no direct privilege (a role=authenticator token gets them), and postgres's default ACLs are
# exactly Supabase's in both directions.
tamper "direct SELECT grant to authenticator" "grant select on public.workspaces to authenticator" \
	"revoke select on public.workspaces from authenticator" "authenticator_holds_no_direct_privileges"
tamper "extra default ACL of postgres in app_private for anon/authenticated" \
	"alter default privileges for role postgres in schema app_private grant all on tables to anon, authenticated" \
	"alter default privileges for role postgres in schema app_private revoke all on tables from anon, authenticated" \
	"default_privileges_of_postgres_as_supabase"

log "idempotence: 00, 01, 02 again, then verify.sql"
sim_pg -d postgres -f - <"$aurora/00-roles.sql"
sim_pg -d switchbord -f - <"$aurora/01-auth-shim.sql"
sim_pg -d switchbord -f - <"$aurora/02-post-restore.sql"
verify switchbord >"$work/verify-rerun.txt"
note "verify.sql after re-running 00/01/02: $(grep 'verify.sql summary' "$work/verify-rerun.txt")"

# ------------------------------------------------------------------------ 7. authenticator password
log "set-authenticator-password.sh with an injected secret"
authn_pw="$(rand_hex 24)"
pw_env=(env PGHOST=127.0.0.1 PGPORT="$sim_port" PGDATABASE=switchbord PGUSER=postgres PGPASSFILE="$work/master.pgpass")
printf '%s' "$authn_pw" | "${pw_env[@]}" bash "$aurora/set-authenticator-password.sh" --secret-stdin | tee -a "$summary"
if PGPASSWORD="$authn_pw" psql -X -h 127.0.0.1 -p "$sim_port" -U authenticator -d switchbord -Atc 'select 1' >/dev/null 2>&1; then
	fail "the dry run must not set the password"
fi
printf '%s' "$authn_pw" | "${pw_env[@]}" bash "$aurora/set-authenticator-password.sh" --secret-stdin --execute | tee -a "$summary"
whoami="$(PGPASSWORD="$authn_pw" psql -X -h 127.0.0.1 -p "$sim_port" -U authenticator -d switchbord -Atc 'select current_user')"
[ "$whoami" = "authenticator" ] || fail "authenticator cannot log in with the injected secret"
if PGPASSWORD="wrong-$authn_pw" psql -X -h 127.0.0.1 -p "$sim_port" -U authenticator -d switchbord -Atc 'select 1' >/dev/null 2>&1; then
	fail "a wrong password must be rejected"
fi
stored="$(sim_super -d postgres -At -c "select left(rolpassword, 14) from pg_authid where rolname = 'authenticator'")"
[ "$stored" = 'SCRAM-SHA-256$' ] || fail "authenticator's stored password is not a SCRAM verifier"
note "authenticator login over TCP with the injected secret: ok (stored as SCRAM-SHA-256 verifier); wrong password rejected"

# ------------------------------------------------------------------------------------ 8. PostgREST x2
log "test-only objects and synthetic fixtures (both databases)"
t1_sql -U postgres -d postgres -f - <"$here/test-only.sql"
t1_sql -U postgres -d postgres -f - <"$here/fixtures.sql"
sim_pg -d switchbord -f - <"$here/test-only.sql"
sim_pg -d switchbord -f - <"$here/fixtures.sql"

jwt_secret="$(rand_hex 32)"
sim_ip="$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$sim")"
rest_env=(-e PGRST_DB_SCHEMAS=public,storage,graphql_public -e PGRST_DB_EXTRA_SEARCH_PATH=public,extensions
	-e PGRST_DB_MAX_ROWS=1000 -e PGRST_JWT_AUD=sb12-bridge -e PGRST_JWT_SECRET -e PGRST_DB_CHANNEL_ENABLED=true
	-e PGRST_OPENAPI_MODE=disabled -e PGRST_DB_PLAN_ENABLED=false -e PGRST_DB_POOL=10 -e PGRST_LOG_LEVEL=error
	-e PGRST_SERVER_PORT=3000)
log "PostgREST $rest_image: $t1_rest (T1) and $sim_rest (simulator), identical settings, anon role unset"
PGRST_JWT_SECRET="$jwt_secret" docker run -d --rm --name "$t1_rest" --network "container:$t1" "${rest_env[@]}" \
	-e PGRST_DB_URI="postgres://authenticator@127.0.0.1:5432/postgres" "$rest_image" >/dev/null
# The simulator side logs in over TCP with the password set above (scram-sha-256 in pg_hba).
PGRST_JWT_SECRET="$jwt_secret" PGPASSWORD="$authn_pw" docker run -d --rm --name "$sim_rest" --network "container:$sim" \
	"${rest_env[@]}" -e PGPASSWORD -e PGRST_DB_URI="postgres://authenticator@${sim_ip}:5432/switchbord" "$rest_image" >/dev/null

umask 077
printf '%s' "$jwt_secret" >"$work/jwt-secret"
umask 022
log "test_parity.py"
python3 "$here/test_parity.py" \
	--t1-url "http://127.0.0.1:${t1_rest_port}" --sim-url "http://127.0.0.1:${sim_rest_port}" \
	--jwt-secret-file "$work/jwt-secret" --t1-container "$t1" --sim-container "$sim" \
	--aurora-dir "$aurora" --expected-policies "$t1_policies" --report "$work/parity-report.json" | tee "$work/parity.txt"
grep -E '^(SUMMARY|RESULT)' "$work/parity.txt" >>"$summary" || true
rm -f "$work/jwt-secret" "$work/master.pgpass"
note "total $(($(date +%s) - started)) s"
log "ALL GREEN"
cat "$summary"
