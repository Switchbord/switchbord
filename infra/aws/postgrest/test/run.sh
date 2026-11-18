#!/usr/bin/env bash
# PostgREST bridge parity + JWT tests (BORD-1108, ADR data section 7, P2). LOCAL / CI ONLY.
#
#   PG_HARNESS_NAME=sb-w3d2 PG_HARNESS_PORT=55521 PG_HARNESS_REST_PORT=55522 \
#   PG_HARNESS_REST_IMAGE=public.ecr.aws/supabase/postgrest:v14.4 \
#   BRIDGE_TEST_PORT=55523 BRIDGE_TEST_RED_PORT=55524 \
#     bash infra/aws/postgrest/test/run.sh [--keep] [--postgrest-base IMAGE@DIGEST]
#
# 1. T1 harness (supabase/verification/pg-harness/up.sh): the Supabase Postgres image with every
#    migration and the stock PostgREST (the Supabase reference). A running harness with the same
#    name is reused. Use PG_HARNESS_REST_IMAGE=...:v14.4 to match production.
# 2. Fixtures (test/fixtures.sql) and a bridge login role that mirrors Supabase's authenticator
#    (LOGIN NOINHERIT, member of anon/authenticated/service_role) WITHOUT safeupdate, as on Aurora.
# 3. Builds Dockerfile and Dockerfile.proxy for the native platform (no push).
# 4. Starts the bridge like the Fargate task: the proxy container owns the network namespace
#    (127.0.0.1:BRIDGE_TEST_PORT -> 8080), PostgREST joins it on 127.0.0.1:3000 with the settings of
#    postgrest.env.example (only PGRST_DB_URI differs: no TLS locally). The RED control (plain
#    prefix strip, test/nginx-plain.conf) joins the same namespace on 8081 (BRIDGE_TEST_RED_PORT).
#    A TLS probe shows the production URI (sslmode=verify-full + the RDS bundle) refuses a
#    server without TLS instead of falling back to plaintext.
# 5. Runs test/bridge_parity.py and writes the evidence JSON.
# 6. Stops the bridge containers (they run with --rm) unless --keep. The harness keeps running;
#    stop it with supabase/verification/pg-harness/down.sh.
#
# Secrets: the harness generates its own; this script generates the bridge JWT secret and the
# login role password per run. Both go to docker through a 0600 env file that is deleted at once.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
bridge_dir="$(cd "$here/.." && pwd)"
repo="$(cd "$bridge_dir/../../.." && pwd)"

keep=0
postgrest_base=""
while [ $# -gt 0 ]; do
	case "$1" in
	--keep) keep=1 ;;
	--postgrest-base)
		postgrest_base="$2"
		shift
		;;
	*)
		echo "usage: $0 [--keep] [--postgrest-base IMAGE@DIGEST]" >&2
		exit 2
		;;
	esac
	shift
done

name="${PG_HARNESS_NAME:-sb-pgrst-bridge}"
rest_port="${PG_HARNESS_REST_PORT:-55542}"
bridge_port="${BRIDGE_TEST_PORT:-55543}"
red_port="${BRIDGE_TEST_RED_PORT:-55544}"
scratch="${TMPDIR:-/tmp}"
evidence="${BRIDGE_TEST_EVIDENCE:-$scratch/${name}-bridge-evidence.json}"
login_role="sb12_bridge_authenticator"
proxy="${name}-bridge-proxy"
pgrst="${name}-bridge-postgrest"
plain="${name}-bridge-plain"
tlsprobe="${name}-bridge-tlsprobe"
tag="local-test"
pgrst_image="sb12-postgrest:${tag}"
proxy_image="sb12-postgrest-proxy:${tag}"
nginx_base="$(sed -n 's/^FROM \(nginx:[^ ]*\)$/\1/p' "$bridge_dir/Dockerfile.proxy")"

log() { printf '== %s\n' "$*"; }

for c in "$proxy" "$pgrst" "$plain" "$tlsprobe"; do
	if docker ps -a --format '{{.Names}}' | grep -qx "$c"; then
		echo "refusing: container $c already exists (docker stop $c)" >&2
		exit 2
	fi
done

# 1. Harness
export PG_HARNESS_NAME="$name"
export PG_HARNESS_ENV_FILE="${PG_HARNESS_ENV_FILE:-$scratch/${name}-harness.vars}"
if ! docker ps --format '{{.Names}}' | grep -qx "$name"; then
	log "starting the T1 harness ${name}"
	bash "$repo/supabase/verification/pg-harness/up.sh"
fi
[ -f "$PG_HARNESS_ENV_FILE" ] || {
	echo "harness env file $PG_HARNESS_ENV_FILE is missing" >&2
	exit 2
}
harness_rest="$(docker inspect "${name}-rest" --format '{{.Config.Image}}')"
log "harness ${name}: stock PostgREST ${harness_rest} on 127.0.0.1:${rest_port}"

psql_admin() { docker exec -i "$name" psql -X -q -h 127.0.0.1 -U supabase_admin -d postgres -v ON_ERROR_STOP=1 "$@"; }
psql_pg() { docker exec -i "$name" psql -X -q -h 127.0.0.1 -U postgres -d postgres -v ON_ERROR_STOP=1 "$@"; }

# 2. Fixtures and the login role (password via stdin, never argv)
log "loading fixtures"
psql_pg <"$here/fixtures.sql" >/dev/null
psql_pg <"$here/reset.sql" >/dev/null
role_password="$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')"
jwt_secret="$(od -An -N64 -tx1 /dev/urandom | tr -d ' \n')"
psql_admin >/dev/null <<SQL
do \$\$ begin
  if not exists (select 1 from pg_roles where rolname = '${login_role}') then
    create role ${login_role} login noinherit;
  end if;
end \$\$;
alter role ${login_role} with login noinherit password '${role_password}';
alter role ${login_role} set statement_timeout = '8s';
alter role ${login_role} set lock_timeout = '8s';
grant anon, authenticated, service_role to ${login_role};
SQL
psql_admin -Atc "select rolname, coalesce(array_to_string(rolconfig, ','), '') from pg_roles where rolname in ('authenticator', '${login_role}') order by 1"

# 3. Images
build_args=()
[ -n "$postgrest_base" ] && build_args+=(--build-arg "POSTGREST_BASE=${postgrest_base}")
log "building ${pgrst_image} ${postgrest_base:+(base ${postgrest_base})} and ${proxy_image}"
docker buildx build -q --load --provenance=false --sbom=false "${build_args[@]}" -t "$pgrst_image" \
	-f "$bridge_dir/Dockerfile" "$bridge_dir" >/dev/null
docker buildx build -q --load --provenance=false --sbom=false -t "$proxy_image" \
	-f "$bridge_dir/Dockerfile.proxy" "$bridge_dir" >/dev/null

# CA bundle inside the image: pinned bytes, world-readable (PostgREST runs as uid 1000).
cid="$(docker create "$pgrst_image")"
docker cp "$cid:/etc/ssl/rds/eu-south-1-bundle.pem" "$scratch/${name}-bundle.pem" >/dev/null
docker rm "$cid" >/dev/null
want_sha="$(sed -n 's/.*--checksum=sha256:\([0-9a-f]\{64\}\).*/\1/p' "$bridge_dir/Dockerfile")"
got_sha="$(sha256sum "$scratch/${name}-bundle.pem" | cut -d' ' -f1)"
[ "$want_sha" = "$got_sha" ] || {
	echo "CA bundle sha256 ${got_sha} != pinned ${want_sha}" >&2
	exit 1
}
log "CA bundle in image: sha256 ${got_sha} ($(grep -c 'BEGIN CERTIFICATE' "$scratch/${name}-bundle.pem") certificates)"

# 4. Bridge containers
db_ip="$(docker inspect "$name" --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}')"
env_file="$(mktemp "$scratch/${name}-bridge.XXXXXX")"
chmod 600 "$env_file"
{
	grep -E '^PGRST_[A-Z_]+=' "$bridge_dir/postgrest.env.example" | grep -v '^PGRST_DB_URI='
	echo "PGRST_DB_URI=postgres://${login_role}@${db_ip}:5432/postgres?application_name=sb12-postgrest"
	echo "PGPASSWORD=${role_password}"
	echo "PGRST_JWT_SECRET=${jwt_secret}"
} >"$env_file"
cleanup() {
	rm -f "$env_file"
	if [ "$keep" -eq 0 ]; then
		docker stop "$tlsprobe" "$plain" "$pgrst" "$proxy" >/dev/null 2>&1 || true
	fi
}
trap cleanup EXIT

log "starting ${proxy} (127.0.0.1:${bridge_port}) + ${pgrst} + RED ${plain} (127.0.0.1:${red_port})"
docker run -d --rm --name "$proxy" -p "127.0.0.1:${bridge_port}:8080" -p "127.0.0.1:${red_port}:8081" \
	"$proxy_image" >/dev/null
docker run -d --rm --name "$pgrst" --network "container:${proxy}" --env-file "$env_file" "$pgrst_image" >/dev/null
docker run -d --rm --name "$plain" --network "container:${proxy}" \
	-v "$here/nginx-plain.conf:/etc/nginx/nginx.conf:ro" "$nginx_base" >/dev/null

ready=0
for _ in $(seq 1 60); do
	# The exact ECS container health check of the proxy container.
	if docker exec "$proxy" wget -q -O /dev/null http://127.0.0.1:3001/ready 2>/dev/null; then
		ready=1
		break
	fi
	sleep 1
done
if [ "$ready" -ne 1 ]; then
	echo "bridge PostgREST did not become ready" >&2
	docker logs --tail 20 "$pgrst" >&2 || true
	exit 1
fi
log "bridge ready: $(docker exec "$proxy" wget -q -O - http://127.0.0.1:8080/healthz)"

# TLS probe: the production URI shape against a server without TLS must not connect.
{
	grep -E '^PGRST_[A-Z_]+=' "$bridge_dir/postgrest.env.example" |
		grep -v -E '^PGRST_(DB_URI|SERVER_PORT|ADMIN_SERVER_PORT)='
	echo "PGRST_DB_URI=postgres://${login_role}@${db_ip}:5432/postgres?sslmode=verify-full&sslrootcert=/etc/ssl/rds/eu-south-1-bundle.pem&application_name=sb12-postgrest"
	echo "PGRST_SERVER_PORT=3100"
	echo "PGRST_ADMIN_SERVER_PORT=3101"
	echo "PGPASSWORD=${role_password}"
	echo "PGRST_JWT_SECRET=${jwt_secret}"
} >"$env_file"
docker run -d --rm --name "$tlsprobe" --network "container:${proxy}" --env-file "$env_file" "$pgrst_image" >/dev/null
: >"$env_file"
sleep 6
tls_ready="$(docker exec "$proxy" wget -q -S -O /dev/null http://127.0.0.1:3101/ready 2>&1 | sed -n 's/^ *HTTP\/1.1 \([0-9]*\).*/\1/p' | head -1 || true)"
tls_log="$(docker logs "$tlsprobe" 2>&1 | grep -o -i -m1 'server does not support SSL[^"]*' || true)"
docker stop "$tlsprobe" >/dev/null 2>&1 || true
log "TLS probe: /ready ${tls_ready:-no answer}; log: ${tls_log:-<none>}"
if [ "${tls_ready:-}" = "200" ] || [ -z "$tls_log" ]; then
	echo "TLS probe: expected a refused connection (sslmode=verify-full against a server without TLS)" >&2
	exit 1
fi

# 5. Suite
set -a
# shellcheck disable=SC1090
. "$PG_HARNESS_ENV_FILE"
set +a
log "running bridge_parity.py (evidence: ${evidence})"
BRIDGE_TEST_STOCK_URL="http://127.0.0.1:${rest_port}" \
	BRIDGE_TEST_BRIDGE_URL="http://127.0.0.1:${bridge_port}" \
	BRIDGE_TEST_RED_URL="http://127.0.0.1:${red_port}" \
	BRIDGE_TEST_JWT_SECRET="$jwt_secret" \
	BRIDGE_TEST_LOGIN_ROLE="$login_role" \
	BRIDGE_TEST_DB_CONTAINER="$name" \
	BRIDGE_TEST_PROXY_CONTAINER="$proxy" \
	BRIDGE_TEST_EVIDENCE="$evidence" \
	python3 "$here/bridge_parity.py"
