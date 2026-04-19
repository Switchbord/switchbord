# Supabase Production Migrations Runbook

## Overview

This runbook covers how to apply pending Supabase migrations to the production database for the Switchbord project (`jazlpcbhkjtsbxeevesq`).

## Quick Reference

```bash
# Dry run (default — safe, no changes):
node scripts/migrate-prod.mjs

# Apply for real:
node scripts/migrate-prod.mjs --apply
```

## Full Migration Push Procedure

### 1. Check which migrations are pending

Run the script in dry-run mode first:

```bash
node scripts/migrate-prod.mjs
```

This will:
- Query the production database for already-applied migrations
- Compare against local `supabase/migrations/` files
- Show which migrations are pending
- Run `supabase db push --linked --include-all --dry-run` to confirm with Supabase

### 2. Review pending migration SQL

Before applying, always review the SQL content of pending migrations:

```bash
# Example: review a specific migration
cat supabase/migrations/20260418000001_member_role_billing.sql
```

Watch for:
- **Destructive operations**: `DROP TABLE`, `DROP COLUMN`, `ALTER TYPE ... DROP VALUE`
- **Data mutations**: `UPDATE`, `DELETE` — verify WHERE clauses are correct
- **Enum additions**: `ALTER TYPE ... ADD VALUE` — these cannot run inside a transaction with DDL that references the new value

### 3. Apply migrations

Once you've reviewed and are confident:

```bash
node scripts/migrate-prod.mjs --apply
```

The script will:
1. Run the preflight check again
2. Execute `supabase db push --linked --include-all`
3. Verify all migrations were applied by re-querying the database

### 4. Verify manually (optional but recommended)

Connect to the production database and verify:

```bash
# Read DB URL from env file (avoid sourcing the file!)
python3 -c "
with open('apps/api/.env.prod.local','r') as f:
  for line in f:
    if line.startswith('SUPABASE_DB_URL='):
      url = line.split('=',1)[1].strip().strip('\"')
      url = url.replace('sslmode=no-verify','sslmode=require')
      print(url)
" > /tmp/.db_url

psql "$(cat /tmp/.db_url)" -c "SELECT version FROM supabase_migrations.schema_migrations ORDER BY version;"
```

## Common Pitfalls

### 1. Sourcing `.env.local` causes shell parse errors

**Problem**: Running `source .env.local` or `set -a && . .env.local` in a shell script fails with:

```
unexpected character '|' in variable name
```

This happens because `.env.local` / `.env.prod.local` files may contain values with characters that bash interprets as special (e.g., JWT tokens with `|`, base64 padding, etc.).

**Solution**: The `migrate-prod.mjs` script parses env files with a custom parser that does NOT source them through the shell. The `supabase db push --linked` command authenticates via the Supabase CLI project link and does NOT need the DB URL in the environment.

### 2. Migration filenames must be purely numeric timestamps

**Problem**: Supabase CLI requires migration filenames to match the pattern `<timestamp>_name.sql` where `<timestamp>` is a **purely numeric** string. A file like `20260417000002b_outbox_status_enum.sql` (with a letter suffix) will be silently **skipped** during `db push`.

**Solution**: Always use numeric timestamps. If you need a migration to sort after another, increment the timestamp. For example, rename `20260417000002b_` to `20260417000004_`.

### 3. `ALTER TYPE ADD VALUE` cannot share a transaction with DDL referencing the new value

**Problem**: PostgreSQL does not allow `ALTER TYPE ... ADD VALUE` in the same transaction as DDL that uses the new enum value.

**Solution**: Split into separate migration files. The enum addition goes in one file, and any DDL referencing it goes in the next.

### 4. Migrations inserted before the last applied migration require `--include-all`

**Problem**: If a new local migration has a timestamp earlier than the last applied migration on the remote database, `supabase db push` will refuse to apply it by default.

**Solution**: Use the `--include-all` flag. The `migrate-prod.mjs` script includes this automatically.

### 5. `sslmode=no-verify` in the DB URL

**Problem**: The `SUPABASE_DB_URL` in `.env.prod.local` may include `sslmode=no-verify`, which some PostgreSQL clients reject.

**Solution**: When connecting via `psql`, replace `sslmode=no-verify` with `sslmode=require`. The script handles this automatically.

## The `migrate-prod.mjs` Script

Located at `scripts/migrate-prod.mjs`.

### How it works

1. **Reads `SUPABASE_DB_URL`** from env or `.env.prod.local` using a safe parser (no shell sourcing)
2. **Preflight check**: Compares local migration files against `supabase_migrations.schema_migrations` in production
3. **Pushes migrations** using `supabase db push --linked --include-all` (dry-run by default)
4. **Verifies** all migrations are applied after push (when `--apply` is used)

### Flags

| Flag | Description |
|------|-------------|
| (none) | Dry run — shows what would be pushed, makes no changes |
| `--apply` | Actually pushes migrations to production |

### Environment

- The script does NOT read `.env.local` or `.env.prod.local` through shell sourcing
- It uses a custom `.env` parser to extract `SUPABASE_DB_URL` for the preflight check only
- The actual migration push authenticates via Supabase CLI project linking (`supabase db push --linked`)
- Optional: Set `SUPABASE_DB_URL` in `.env.migration` or as an environment variable

## Migration File Naming Convention

```
supabase/migrations/<YYYYMMDDHHMMSS>_<descriptive_name>.sql
```

- Timestamp must be **purely numeric** (no letters)
- Must be unique across all migration files
- Sort order determines application order
