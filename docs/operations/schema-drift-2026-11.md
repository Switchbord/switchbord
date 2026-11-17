# Schema drift: production vs the migration chain (2026-11-17)

BORD-1086 (S4), evidence for DB-09. Read-only analysis: nothing was applied to production.

## Inputs and method

- **Production:** `pg_dump --schema-only` taken read-only by the controller at 2026-11-17T02:07:55Z
  (server 17.6, pg_dump 17.12). It includes migrations 20261116120000, 20261116120001 and
  20261116213000. The dump is not committed.
- **Migrations:** all 187 files of `supabase/migrations` replayed in order into
  `public.ecr.aws/supabase/postgres:17.6.1.063`, as the non-superuser `postgres`, like production
  (`supabase/verification/pg-harness/up.sh`). Then `pg_dump --schema-only` with the same pg_dump 17.12.
- **Diff:** `supabase/verification/schema-drift/schema_diff.py` keys every pg_dump TOC entry by
  (type, schema, name). It ignores entry order, column order, ACL statement order, comments,
  `\restrict` lines, owners and whitespace. Each remaining difference gets a severity:

  | Severity | Meaning |
  | --- | --- |
  | P1 | security or integrity: RLS flags, policies, grants, SECURITY DEFINER functions, triggers, unique indexes, constraints, enum values, missing columns |
  | P2 | performance or behaviour: plain indexes, plain functions, publications, foreign keys |
  | P3 | cosmetic: comments |
  | info | Supabase platform-managed (auth, storage, realtime, vault, extensions, graphql): GoTrue, storage-api and Realtime run their own migrations; the image alone does not |

- **Re-run:** `bash supabase/verification/schema-drift/run.sh <prod-schema.sql> [out-dir]` (local
  throwaway container, about 40 s).

## Result

Objects: production 2,106 TOC entries, replay 1,684. Differences: 473.

| Severity | Only in prod | Only in migrations | Differs | Total |
| --- | --- | --- | --- | --- |
| P1 | 10 | 0 | 8 | **18** |
| P2 | 0 | 1 | 0 | **1** |
| P3 | 0 | 1 | 0 | **1** |
| info | 376 | 4 | 73 | 453 (auth 230, storage 103, extensions 57, realtime 57, cluster 4, other 2) |

The application schemas otherwise match exactly:

| | Production | Replay |
| --- | --- | --- |
| public tables | 92 | 92 |
| public policies | 133 | 133 |
| public triggers | 52 | 52 |
| public functions | 37 | 36 (`rls_auto_enable`, item 1) |
| public indexes | 290 | 291 (item 5) |
| public tables with RLS on | 92 | 87 (item 2) |

The 20 non-info differences fall into 5 items. Class: (a) fold into migrations, (b) apply to
production, (c) drop.

| # | Sev | Where | Objects | Finding | Class / action |
| --- | --- | --- | --- | --- | --- |
| 1 | P1 | only in prod (3) | event trigger `ensure_rls`; function `public.rls_auto_enable()` and its ACL | Supabase's "auto-enable RLS on new tables" event trigger, created out of band (owner postgres). It enables RLS on every new `public` table at `CREATE TABLE` time, so a replay, CI or an Aurora build behaves differently from production. | (a) for the effect (item 2). Keep the trigger as a platform setting on Supabase; do not carry it to Aurora; every table states its RLS explicitly instead |
| 2 | P1 | only in prod (5) | RLS on `analytics_daily_agent_usage`, `analytics_daily_message_volume`, `analytics_daily_token_spend`, `assignment_rules`, `broadcast_outbox` | The 5 tables of DB-09. Explained by item 1. Their policies are identical on both sides | (a) proposed: `supabase/verification/schema-drift/proposed/fold_prod_only_rls_flags.sql`. Guarded, so on production it runs no DDL and takes no lock. Verified on the replay: applied twice, and P1 only-in-prod went from 10 to 5 |
| 3 | P1 | only in prod / differs (8) | role `switchbord_vault_reader`: USAGE on schemas `app_private` and `vault`; EXECUTE on `app_private.read_workspace_secret`, `app_private.resolve_workspace_by_verify_token`, `vault.create_secret`, `vault.update_secret`; SELECT on `vault.decrypted_secrets`; SELECT/INSERT/UPDATE on `app_private.workspace_secret_bindings` | An application role that can read and write workspace secrets. No migration creates it or grants to it. pg_dump does not dump roles, so LOGIN and membership are unknown | Owner decision. First run a read-only probe: `pg_roles` / `pg_auth_members` for the role, plus `pg_stat_activity.usename` for who connects as it. Then (a) fold the role and grants into a migration if it is used, or (c) drop it |
| 4 | P1 | differs (2) | functions `app_private.read_workspace_secret(uuid, text)`, `app_private.resolve_workspace_by_verify_token(text)` | Exist only in production; no migration creates them, but `20260421000001_vault_rpc_wrappers.sql` wraps them. Production pins `search_path = app_private, vault, public` and schema-qualifies every name. The replay needs a stand-in (pre-hook) | (a) fold the exact production definitions into a migration (`create or replace`, same text; owner review because it is the secret path) |
| 5 | P2 (+P3 comment) | only in migrations (2) | index `idx_messages_workspace_conversation_updated_at` and its comment | `20260512000000_messages_updated_at_keyset_index.sql:13` is recorded as applied, but the index is not live (DB-09) | Decision. (b) build it `CONCURRENTLY` on production if the keyset path needs it, or (c) drop it from the chain. Measure first with pg_stat_statements for the keyset query; `idx_scan = 0` after a restart proves nothing |

Top 5 by impact: items 3, 4, 2, 1, 5.

### Replay defects (not production drift, but they block a clean replay)

| Migration | Defect | Harness workaround |
| --- | --- | --- |
| `20260421000001_vault_rpc_wrappers.sql` | wraps the production-only functions of item 4 | `pg-harness/pre-hooks/20260421000001_vault_rpc_wrappers.sql` (BORD-1085 stand-in) |
| `20260429120000_user_settings_and_inbox_assignment_archive.sql:84` | backfills from `conversations.closed_at`, which only `20260501000000_conversation_actions.sql:18` adds. Production applied them out of order | `pg-harness/pre-hooks/20260429120000_…sql` adds the column first, as 20260501000000 does |
| `20260511000000_realtime_broadcast_workspace_rls.sql` | needs `realtime.messages` / `realtime.topic()`, which the Realtime service creates (DB-08 coupling) | `pg-harness/compat.sql` stub with the production shape |

The BORD-1085 harness (`supabase/verification/bord1085_local_harness/run.sh`) still skips
20260429120000 for the same reason.

## DB-09 coverage

- **Recorded index missing live:** confirmed (item 5).
- **RLS on 5 tables that no migration enables:** confirmed (item 2). Root cause: `ensure_rls` (item 1).
- **Policy/trigger counts differ (133/52 vs 130/50):** not reproduced. A real replay has 133 policies
  and 52 triggers, the same as production, with identical definitions. The 130/50 figure came from a
  static count of the migration files. Retract that part of DB-09.

## Migration ledger (BORD-711)

- The 2026-11-14 catalogue's `supabase_migrations.schema_migrations` had 184 rows, matching the 184
  files of that date exactly: no missing rows, no orphans. The Travio context migrations are included,
  so BORD-711 is superseded.
- The three later files' objects are live (they match the dump). Their ledger rows cannot be seen in a
  schema-only dump. Read-only check:
  `select version from supabase_migrations.schema_migrations where version >= '20261116';`.
- Production's ledger table has the newer CLI shape (`created_by`, `idempotency_key`, `rollback`).
  The harness mirrors it.

## Not done yet

- A committed baseline from the production dump, and the "0 differences" re-run. Both need the item
  3–5 decisions first.
- A CI drift gate: `schema_diff.py --fail-on-diff` against that baseline once it exists.
