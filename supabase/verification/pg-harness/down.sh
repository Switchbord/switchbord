#!/usr/bin/env bash
# BORD-1087 (T1): remove the throwaway harness containers started by up.sh (and their env file).
set -euo pipefail
name="${PG_HARNESS_NAME:-sb-pg-harness}"
env_file="${PG_HARNESS_ENV_FILE:-${TMPDIR:-/tmp}/${name}.env}"
docker rm -f "${name}-rest" "${name}" >/dev/null 2>&1 || true
rm -f "$env_file"
echo "removed ${name}, ${name}-rest and ${env_file}"
