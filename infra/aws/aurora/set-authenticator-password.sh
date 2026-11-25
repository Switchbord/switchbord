#!/usr/bin/env bash
# BORD-1107 (A2): set the Aurora `authenticator` password from Secrets Manager, without the plaintext
# ever leaving this process tree.
#
#   set-authenticator-password.sh [--execute] [--secret-id sb12/postgrest/db-password] [--region eu-south-1]
#   set-authenticator-password.sh --secret-stdin [--execute]     # LOCAL hosts only (tests)
#
# Default is a dry run: it reads and validates the secret, prints the target, and changes nothing.
# With --execute it pipes
#   aws secretsmanager get-secret-value  ->  scram_verifier.py (SCRAM-SHA-256 verifier, local)  ->  psql stdin
# so the secret is held only in pipes (never in a variable, file, argv or the environment), and the server
# only receives `ALTER ROLE authenticator PASSWORD 'SCRAM-SHA-256$4096:...'`. Nothing secret is printed.
#
# The database target comes from libpq variables only: PGHOST, PGPORT, PGDATABASE, PGUSER (the master) and
# its password via PGPASSFILE/.pgpass. A non-local PGHOST requires PGSSLMODE=verify-full (or verify-ca).
# The secret is the plain password or a JSON object with a "password" key; the bridge reads the same secret.
# Note: with log_statement=ddl|all the server log would contain the verifier (never the plaintext);
# Aurora's default is log_statement=none.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
execute=0
from_stdin=0
secret_id="sb12/postgrest/db-password"
region="eu-south-1"

die() {
	echo "set-authenticator-password: $*" >&2
	exit 2
}

while [ $# -gt 0 ]; do
	case "$1" in
	--execute) execute=1 ;;
	--dry-run) execute=0 ;;
	--secret-stdin) from_stdin=1 ;;
	--secret-id)
		[ $# -ge 2 ] || die "--secret-id needs a value"
		secret_id="$2"
		shift
		;;
	--region)
		[ $# -ge 2 ] || die "--region needs a value"
		region="$2"
		shift
		;;
	-h | --help)
		sed -n '2,20p' "${BASH_SOURCE[0]}"
		exit 0
		;;
	*) die "unknown argument: $1" ;;
	esac
	shift
done

[ -n "${PGHOST:-}" ] || die "set PGHOST (and PGPORT, PGDATABASE, PGUSER) for the target cluster"
[ -z "${PGPASSWORD:-}" ] || die "do not pass the master password in PGPASSWORD; use PGPASSFILE"
case "$PGHOST" in
localhost | 127.0.0.1 | ::1) local_host=1 ;;
*) local_host=0 ;;
esac
if [ "$local_host" = 0 ]; then
	case "${PGSSLMODE:-}" in
	verify-full | verify-ca) ;;
	*) die "PGHOST ${PGHOST} is not local: set PGSSLMODE=verify-full (and PGSSLROOTCERT)" ;;
	esac
	[ "$from_stdin" = 0 ] || die "--secret-stdin is only allowed against a local host (tests)"
fi
command -v python3 >/dev/null || die "python3 is required"
command -v psql >/dev/null || die "psql is required"
if [ "$from_stdin" = 0 ]; then
	command -v aws >/dev/null || die "the aws CLI is required"
fi

fetch_secret() {
	if [ "$from_stdin" = 1 ]; then
		cat
	else
		aws secretsmanager get-secret-value --region "$region" --secret-id "$secret_id" \
			--query SecretString --output text
	fi
}

source_label="Secrets Manager ${secret_id} (${region})"
[ "$from_stdin" = 0 ] || source_label="stdin"
target="${PGUSER:-<libpq default user>}@${PGHOST}:${PGPORT:-5432}/${PGDATABASE:-<libpq default db>}"

if [ "$execute" = 0 ]; then
	fetch_secret | python3 "$here/scram_verifier.py" --check >/dev/null
	echo "dry run: secret from ${source_label} is valid; would set a SCRAM-SHA-256 verifier for role authenticator on ${target}"
	echo "dry run: nothing changed; re-run with --execute"
	exit 0
fi

fetch_secret | python3 "$here/scram_verifier.py" --emit-sql authenticator |
	psql -X -q --no-psqlrc -v ON_ERROR_STOP=1 -f - >/dev/null
can_login="$(psql -X -q -At -v ON_ERROR_STOP=1 -c "select rolcanlogin from pg_roles where rolname = 'authenticator'")"
[ "$can_login" = "t" ] || die "authenticator is missing or NOLOGIN after the update (run 00-roles.sql)"
echo "authenticator password set from ${source_label} on ${target} (SCRAM-SHA-256 verifier; plaintext not sent)"
