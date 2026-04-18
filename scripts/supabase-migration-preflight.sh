#!/usr/bin/env bash
set -uo pipefail

EXPECTED_PROJECT_REF="jazlpcbhkjtsbxeevesq"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORKDIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
SNAPSHOT_DIR=""

PASS_COUNT=0
WARN_COUNT=0
FAIL_COUNT=0

HAS_CLI=0
IS_LOGGED_IN=0
IS_LINKED=0

MIGRATION_SNAPSHOT_FILE=""
LOCAL_SNAPSHOT_FILE=""

trim() {
  local value="$1"
  value="${value#"${value%%[![:space:]]*}"}"
  value="${value%"${value##*[![:space:]]}"}"
  printf '%s' "$value"
}

pass() {
  PASS_COUNT=$((PASS_COUNT + 1))
  printf '[PASS] %s\n' "$1"
}

warn() {
  WARN_COUNT=$((WARN_COUNT + 1))
  printf '[WARN] %s\n' "$1"
}

fail() {
  FAIL_COUNT=$((FAIL_COUNT + 1))
  printf '[FAIL] %s\n' "$1"
}

usage() {
  cat <<'EOF'
Switchbord Supabase migration preflight (non-destructive)

Usage:
  scripts/supabase-migration-preflight.sh [options]

Options:
  --workdir <path>       Repo root (default: auto-detected from script location)
  --project-ref <ref>    Expected Supabase project ref (default: jazlpcbhkjtsbxeevesq)
  --snapshot-dir <path>  Directory for migration snapshots (default: <workdir>/logs/migration-preflight)
  -h, --help             Show help

What it checks:
  - Env key presence + common parsing pitfalls (whitespace, quoted values, alias mismatch)
  - Supabase CLI availability
  - Supabase login status
  - Linked project status via migration list
  - Migration list snapshot capture (remote + local when available)

This script does not run destructive commands (no db push / no migration repair).
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --workdir)
      WORKDIR="$2"
      shift 2
      ;;
    --project-ref)
      EXPECTED_PROJECT_REF="$2"
      shift 2
      ;;
    --snapshot-dir)
      SNAPSHOT_DIR="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      printf 'Unknown argument: %s\n\n' "$1"
      usage
      exit 1
      ;;
  esac
done

if [[ -z "$SNAPSHOT_DIR" ]]; then
  SNAPSHOT_DIR="${WORKDIR}/logs/migration-preflight"
fi

if [[ ! -d "$WORKDIR" ]]; then
  printf '[FAIL] Workdir not found: %s\n' "$WORKDIR"
  exit 1
fi

MIGRATIONS_DIR="${WORKDIR}/supabase/migrations"

printf 'Switchbord Supabase migration preflight\n'
printf 'Workdir: %s\n' "$WORKDIR"
printf 'Expected project ref: %s\n\n' "$EXPECTED_PROJECT_REF"

if command -v git >/dev/null 2>&1 && git -C "$WORKDIR" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  branch_name="$(git -C "$WORKDIR" rev-parse --abbrev-ref HEAD 2>/dev/null || true)"
  if [[ -n "$branch_name" ]]; then
    pass "Git repository detected (branch: ${branch_name})."
  else
    pass "Git repository detected."
  fi

  if git -C "$WORKDIR" diff --quiet && git -C "$WORKDIR" diff --cached --quiet; then
    pass "Working tree is clean."
  else
    warn "Working tree has uncommitted changes. Snapshot/commit before prod migration work."
  fi
else
  warn "Workdir is not a git repository; skipping branch cleanliness checks."
fi

if [[ -d "$MIGRATIONS_DIR" ]]; then
  migration_count="$(find "$MIGRATIONS_DIR" -maxdepth 1 -type f -name '*.sql' | wc -l | tr -d '[:space:]')"
  pass "Found ${migration_count} SQL migration files in supabase/migrations."
else
  fail "Missing migrations directory: ${MIGRATIONS_DIR}"
fi

ENV_FILES=(
  "${WORKDIR}/.env"
  "${WORKDIR}/.env.local"
  "${WORKDIR}/apps/app/.env.local"
  "${WORKDIR}/apps/api/.env.local"
  "${WORKDIR}/apps/web/.env.local"
)

ENV_VALUE_SOURCE=""

lookup_env_value() {
  local key="$1"
  local file=""
  local line=""

  if [[ -n "${!key-}" ]]; then
    ENV_VALUE_SOURCE="process env"
    printf '%s' "${!key}"
    return 0
  fi

  for file in "${ENV_FILES[@]}"; do
    [[ -f "$file" ]] || continue
    line="$(grep -E "^[[:space:]]*${key}=" "$file" | tail -n 1 || true)"
    if [[ -n "$line" ]]; then
      ENV_VALUE_SOURCE="$file"
      printf '%s' "${line#*=}"
      return 0
    fi
  done

  ENV_VALUE_SOURCE=""
  return 1
}

inspect_env_value() {
  local key="$1"
  local value="$2"
  local source="$3"
  local trimmed=""

  trimmed="$(trim "$value")"

  if [[ "$value" != "$trimmed" ]]; then
    warn "${key} in ${source} has leading/trailing whitespace. Remove it to avoid auth failures."
  fi

  if [[ "$trimmed" =~ ^".*"$ || "$trimmed" =~ ^\'.*\'$ ]]; then
    warn "${key} in ${source} is wrapped in quotes. Ensure your runtime parser handles quoted values consistently."
  fi

  if [[ "$value" == *$'\r'* ]]; then
    warn "${key} in ${source} contains CRLF characters. Normalize to LF."
  fi
}

printf '\nEnv checks\n'

required_or_alias_check() {
  local primary="$1"
  local alias="$2"
  local label="$3"

  local primary_value=""
  local alias_value=""
  local primary_source=""
  local alias_source=""

  if primary_value="$(lookup_env_value "$primary")"; then
    primary_source="$ENV_VALUE_SOURCE"
    pass "${primary} found (${primary_source})."
    inspect_env_value "$primary" "$primary_value" "$primary_source"
  fi

  if alias_value="$(lookup_env_value "$alias")"; then
    alias_source="$ENV_VALUE_SOURCE"
    pass "${alias} found (${alias_source})."
    inspect_env_value "$alias" "$alias_value" "$alias_source"
  fi

  if [[ -z "$primary_value" && -z "$alias_value" ]]; then
    warn "${label}: neither ${primary} nor ${alias} is set in process env or common .env.local files."
    return
  fi

  if [[ -n "$primary_value" && -n "$alias_value" ]]; then
    if [[ "$(trim "$primary_value")" != "$(trim "$alias_value")" ]]; then
      warn "${label}: ${primary} and ${alias} both exist but differ. Standardize to one canonical value."
    fi
  fi
}

required_or_alias_check "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY" "NEXT_PUBLIC_SUPABASE_ANON_KEY" "Public key"
required_or_alias_check "SUPABASE_SECRET_KEY" "SUPABASE_SERVICE_ROLE_KEY" "Server key"

if url_value="$(lookup_env_value "NEXT_PUBLIC_SUPABASE_URL")"; then
  source="$ENV_VALUE_SOURCE"
  pass "NEXT_PUBLIC_SUPABASE_URL found (${source})."
  inspect_env_value "NEXT_PUBLIC_SUPABASE_URL" "$url_value" "$source"
else
  warn "NEXT_PUBLIC_SUPABASE_URL not found in process env or common .env.local files."
fi

if db_url_value="$(lookup_env_value "SUPABASE_DB_URL")"; then
  source="$ENV_VALUE_SOURCE"
  pass "SUPABASE_DB_URL found (${source})."
  inspect_env_value "SUPABASE_DB_URL" "$db_url_value" "$source"
else
  warn "SUPABASE_DB_URL not found. Required for direct Postgres/Vault operations."
fi

printf '\nSupabase CLI checks\n'

if command -v supabase >/dev/null 2>&1; then
  HAS_CLI=1
  cli_version="$(supabase --version 2>/dev/null || true)"
  pass "Supabase CLI detected (${cli_version:-version unknown})."
else
  fail "Supabase CLI not found in PATH. Install: https://supabase.com/docs/guides/cli"
fi

if [[ "$HAS_CLI" -eq 1 ]]; then
  login_output="$(supabase projects list --output json 2>&1)"
  login_exit=$?

  if [[ $login_exit -eq 0 ]]; then
    IS_LOGGED_IN=1
    pass "Supabase CLI is authenticated (projects list succeeded)."
  else
    first_line="${login_output%%$'\n'*}"
    fail "Supabase CLI is not authenticated (or token expired): ${first_line}"
  fi

  mkdir -p "$SNAPSHOT_DIR"
  timestamp="$(date -u +%Y%m%dT%H%M%SZ)"

  linked_output="$(supabase migration list --linked --workdir "$WORKDIR" 2>&1)"
  linked_exit=$?

  if [[ $linked_exit -eq 0 ]]; then
    IS_LINKED=1
    MIGRATION_SNAPSHOT_FILE="${SNAPSHOT_DIR}/${timestamp}-migration-list-linked.txt"
    printf '%s\n' "$linked_output" > "$MIGRATION_SNAPSHOT_FILE"
    pass "Linked migration list captured: ${MIGRATION_SNAPSHOT_FILE}"
  else
    first_line="${linked_output%%$'\n'*}"
    if [[ "$linked_output" == *"Cannot find project ref. Have you run supabase link?"* ]]; then
      fail "Supabase project is not linked in this workdir."
    else
      fail "Could not read linked migration list: ${first_line}"
    fi
  fi

  local_output="$(supabase migration list --local --workdir "$WORKDIR" 2>&1)"
  local_exit=$?

  if [[ $local_exit -eq 0 ]]; then
    LOCAL_SNAPSHOT_FILE="${SNAPSHOT_DIR}/${timestamp}-migration-list-local.txt"
    printf '%s\n' "$local_output" > "$LOCAL_SNAPSHOT_FILE"
    pass "Local migration list captured: ${LOCAL_SNAPSHOT_FILE}"
  else
    first_line="${local_output%%$'\n'*}"
    warn "Could not read local migration list (local Supabase may be stopped): ${first_line}"
  fi
fi

printf '\nSummary\n'
printf '  Pass: %s\n' "$PASS_COUNT"
printf '  Warn: %s\n' "$WARN_COUNT"
printf '  Fail: %s\n' "$FAIL_COUNT"

printf '\nActionable next steps\n'

if [[ "$HAS_CLI" -eq 0 ]]; then
  printf '  1) Install Supabase CLI: https://supabase.com/docs/guides/cli\n'
fi

if [[ "$HAS_CLI" -eq 1 && "$IS_LOGGED_IN" -eq 0 ]]; then
  printf '  - Run: supabase login\n'
fi

if [[ "$HAS_CLI" -eq 1 && "$IS_LINKED" -eq 0 ]]; then
  printf '  - Link prod project: supabase link --project-ref %s --workdir %s\n' "$EXPECTED_PROJECT_REF" "$WORKDIR"
  printf '  - Re-run: %s --workdir %s\n' "$0" "$WORKDIR"
fi

if [[ "$HAS_CLI" -eq 1 && "$IS_LOGGED_IN" -eq 1 && "$IS_LINKED" -eq 1 ]]; then
  printf '  - Review snapshot: %s\n' "$MIGRATION_SNAPSHOT_FILE"
  printf '  - Inspect drift: supabase db diff --linked --schema public --workdir %s\n' "$WORKDIR"
  printf '  - Dry-run apply: supabase db push --linked --dry-run --workdir %s\n' "$WORKDIR"
  printf '  - Apply when approved: supabase db push --linked --workdir %s\n' "$WORKDIR"
fi

if [[ "$FAIL_COUNT" -gt 0 ]]; then
  exit 1
fi

exit 0
