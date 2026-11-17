#!/usr/bin/env bash
# BORD-1087 (T1): real-Postgres test harness. LOCAL / CI ONLY.
#
# Starts a disposable Supabase Postgres container (the production image family, so auth, storage,
# vault, realtime and the anon/authenticated/service_role/authenticator roles exist), replays every
# supabase/migrations/*.sql file in order as the non-superuser `postgres` (like production), records
# them in supabase_migrations.schema_migrations, and starts PostgREST in the same network namespace
# so adapter tests can call the real REST layer through supabase-js.
#
#   bash supabase/verification/pg-harness/up.sh            # writes an env file, prints its path
#   set -a; . "$(bash supabase/verification/pg-harness/up.sh --print-env-file)"; set +a
#   pnpm --filter @repo/database test:pg
#   bash supabase/verification/pg-harness/down.sh
#
# Never points at a remote database: it only talks to the container it starts. The password and
# the JWT secret are random per run and only valid for this throwaway container.
#
# Environment (all optional):
#   PG_HARNESS_NAME        container name prefix       (default sb-pg-harness)
#   PG_HARNESS_IMAGE       Postgres image              (default public.ecr.aws/supabase/postgres:17.6.1.063)
#   PG_HARNESS_REST_IMAGE  PostgREST image             (default public.ecr.aws/supabase/postgrest:v14.5)
#   PG_HARNESS_PORT        host port for Postgres      (default 54339, bound to 127.0.0.1)
#   PG_HARNESS_REST_PORT   host port for PostgREST     (default 54340, bound to 127.0.0.1)
#   PG_HARNESS_ENV_FILE    env file to write           (default $TMPDIR/<name>.env, mode 0600)
#   PG_HARNESS_NO_REST=1   skip PostgREST (schema dump / SQL-only runs)
#   PG_HARNESS_MIGRATIONS  migrations directory        (default <repo>/supabase/migrations)
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
name="${PG_HARNESS_NAME:-sb-pg-harness}"
image="${PG_HARNESS_IMAGE:-public.ecr.aws/supabase/postgres:17.6.1.063}"
rest_image="${PG_HARNESS_REST_IMAGE:-public.ecr.aws/supabase/postgrest:v14.5}"
port="${PG_HARNESS_PORT:-54339}"
rest_port="${PG_HARNESS_REST_PORT:-54340}"
migrations="${PG_HARNESS_MIGRATIONS:-$repo/supabase/migrations}"
env_file="${PG_HARNESS_ENV_FILE:-${TMPDIR:-/tmp}/${name}.env}"

if [ "${1:-}" = "--print-env-file" ]; then
	echo "$env_file"
	exit 0
fi

if docker ps -a --format '{{.Names}}' | grep -qx "$name"; then
	echo "refusing: container ${name} already exists (run down.sh or set PG_HARNESS_NAME)" >&2
	exit 2
fi

password="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
jwt_secret="$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')"
started="$(date +%s)"

echo "== starting ${name} (${image})"
docker run -d --name "$name" \
	-e POSTGRES_PASSWORD="$password" \
	-p "127.0.0.1:${port}:5432" \
	-p "127.0.0.1:${rest_port}:3000" \
	-v "$migrations:/harness/migrations:ro" \
	-v "$repo/supabase/verification:/harness/verification:ro" \
	"$image" postgres -D /etc/postgresql >/dev/null

# Inside the container 127.0.0.1 is trusted by the image's pg_hba (local only).
psql_in() { docker exec -i "$name" psql -X -q -h 127.0.0.1 -v ON_ERROR_STOP=1 -P pager=off "$@"; }

# The image runs its init scripts on a socket-only server, then restarts on TCP: wait for TCP.
for _ in $(seq 1 120); do
	if docker exec "$name" psql -X -h 127.0.0.1 -U supabase_admin -d postgres -Atc 'select 1' >/dev/null 2>&1; then
		break
	fi
	sleep 1
done
psql_in -U supabase_admin -d postgres -Atc 'select 1' >/dev/null
echo "   ready after $(($(date +%s) - started)) s: $(psql_in -U supabase_admin -d postgres -Atc 'show server_version')"

# Platform pieces production has and the migrations assume (see compat.sql).
psql_in -U supabase_admin -d postgres -f /harness/verification/pg-harness/compat.sql
psql_in -U supabase_admin -d postgres -c "alter role authenticator with login password '${password}'" >/dev/null

echo "== replaying migrations from ${migrations}"
count=0
hooks=0
failed=()
log="$(mktemp -t "${name}-replay.XXXXXX")"
for file in "$migrations"/*.sql; do
	base="$(basename "$file")"
	version="${base%%_*}"
	label="${base#*_}"
	label="${label%.sql}"
	args=()
	# Data migrations that hard-code a production workspace id need a placeholder row (synthetic).
	for id in $(grep -oE "'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'" "$file" | tr -d "'" | sort -u); do
		args+=(-c "do \$\$ begin if to_regclass('public.workspaces') is not null then insert into public.workspaces (id, slug, name) values ('${id}', 'replay-${id:0:8}', 'replay placeholder') on conflict do nothing; end if; end \$\$")
	done
	# Known drift / ordering defects that block a clean replay (each documented in its file).
	if [ -f "$here/pre-hooks/${base}" ]; then
		args+=(-f "/harness/verification/pg-harness/pre-hooks/${base}")
		hooks=$((hooks + 1))
	fi
	args+=(-f "/harness/migrations/${base}")
	args+=(-c "insert into supabase_migrations.schema_migrations (version, name) values ('${version}', '${label}') on conflict (version) do nothing")
	# One psql per file, as postgres (not a superuser, like production). ON_ERROR_STOP skips the
	# ledger row when the migration fails.
	if out="$(psql_in -U postgres -d postgres "${args[@]}" 2>&1)"; then
		printf '%s\n' "$out" >>"$log"
		count=$((count + 1))
	else
		printf '%s\n' "$out" >>"$log"
		failed+=("$base")
		echo "   FAILED: ${base}" >&2
		grep -E "ERROR|FATAL" <<<"$out" | tail -3 >&2 || true
	fi
done
echo "   applied ${count} migrations (${hooks} pre-hooks) in $(($(date +%s) - started)) s; failed: ${#failed[@]} ${failed[*]:-}"
if [ "${#failed[@]}" -gt 0 ] && [ "${PG_HARNESS_ALLOW_FAILED_MIGRATIONS:-0}" != "1" ]; then
	echo "replay log: ${log}" >&2
	exit 1
fi

# Remove the synthetic placeholder workspaces again (data only; schema is untouched).
psql_in -U postgres -d postgres -c "delete from public.workspaces where name = 'replay placeholder'" >/dev/null 2>&1 || true

if [ "${PG_HARNESS_NO_REST:-0}" != "1" ]; then
	echo "== starting ${name}-rest (${rest_image})"
	docker run -d --name "${name}-rest" --network "container:${name}" \
		-e PGRST_DB_URI="postgres://authenticator:${password}@127.0.0.1:5432/postgres" \
		-e PGRST_DB_SCHEMAS=public \
		-e PGRST_DB_ANON_ROLE=anon \
		-e PGRST_DB_USE_LEGACY_GUCS=false \
		-e PGRST_JWT_SECRET="$jwt_secret" \
		-e PGRST_SERVER_PORT=3000 \
		"$rest_image" >/dev/null
	code=000
	for _ in $(seq 1 60); do
		code="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${rest_port}/" || true)"
		[ "$code" = "200" ] && break
		sleep 1
	done
	if [ "$code" != "200" ]; then
		echo "PostgREST did not become ready (last HTTP ${code})" >&2
		docker logs --tail 30 "${name}-rest" >&2 || true
		exit 1
	fi
	echo "   PostgREST ready"
fi

umask 077
cat >"$env_file" <<EOF
PG_TEST_DATABASE_URL=postgres://postgres:${password}@127.0.0.1:${port}/postgres
PG_TEST_ADMIN_DATABASE_URL=postgres://supabase_admin:${password}@127.0.0.1:${port}/postgres
PG_TEST_REST_URL=http://127.0.0.1:${rest_port}
PG_TEST_JWT_SECRET=${jwt_secret}
PG_TEST_HARNESS_CONTAINER=${name}
EOF
echo "== harness up in $(($(date +%s) - started)) s; env: ${env_file}"
