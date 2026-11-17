# Schema drift: production vs the migration chain (2026-11-17)

BORD-1086 (S4), evidence for DB-09. Read-only analysis: nothing was applied to production.

## Inputs and method

- **Production:** `pg_dump --schema-only` taken read-only by the controller at 2026-11-17T02:07:55Z
  (server 17.6, pg_dump 17.12). It includes migrations 20261116120000, 20261116120001 and
  20261116213000. The dump is not committed.
- **Production verification:** read-only catalogue checks by the controller on 2026-11-17 (below). A dump
  does not contain roles, memberships or index validity, so items 3–5 use these checks.
- **Migrations:** all 187 files of `supabase/migrations` replayed in order into
  `public.ecr.aws/supabase/postgres:17.6.1.063`, as the non-superuser `postgres`, like production
  (`supabase/verification/pg-harness/up.sh`). Then `pg_dump --schema-only` with the same pg_dump 17.12.
- **Diff:** `supabase/verification/schema-drift/schema_diff.py` keys every pg_dump TOC entry by
  (type, schema, name). It ignores entry order, column order, ACL statement order, comments,
  `\restrict` lines and whitespace. It also ignores owners, except where the owner decides privileges:
  SECURITY DEFINER functions, views, materialized views, event triggers and schemas. Fixture tests:
  `test_schema_diff.py` next to it. Each remaining difference gets a severity, security first:

  | Severity | Meaning |
  | --- | --- |
  | P1 | security or integrity. In **every** schema (vault, auth and storage included): any grant, default-privilege or policy difference that reaches `anon`, `authenticated` or `PUBLIC`; any grant to a role outside the platform allow-list; an owner change of a definer function, view, event trigger or schema. Elsewhere: RLS flags, policies, grants, SECURITY DEFINER functions, triggers, unique indexes, constraints, enum values, missing columns |
  | P2 | performance or behaviour: plain indexes, plain functions, publications, foreign keys |
  | P3 | cosmetic: comments |
  | info | Supabase platform-managed (auth, storage, realtime, vault, extensions, graphql) and no client or non-platform role involved: GoTrue, storage-api and Realtime run their own migrations; the image alone does not. Every info item of a security kind (grant, default privilege, policy, RLS flag, owner) is listed in the generated `drift.md` and summarised below |

- **Re-run:** `bash supabase/verification/schema-drift/run.sh <prod-schema.sql> [out-dir]` (local
  throwaway container, about 40 s).

## Production verification (controller, read-only, 2026-11-17)

- role switchbord_vault_reader: rolcanlogin=true, rolsuper=false, rolbypassrls=false, rolinherit=true, no valid-until; MEMBER OF service_role; postgres is a member of it.
  - Direct grants: SELECT on vault.decrypted_secrets; INSERT/SELECT/UPDATE on app_private.workspace_secret_bindings; EXECUTE on vault.create_secret, vault.update_secret, app_private.read_workspace_secret and app_private.resolve_workspace_by_verify_token.
  - No current connections. Nothing deployed uses it: app, api and worker all connect as `postgres` via the pooler.
  - Tracked as BORD-1122 (owner decision; recommended NOLOGIN after confirming no external consumer, then codify).
- app_private.read_workspace_secret and resolve_workspace_by_verify_token: SECURITY DEFINER, owner postgres, EXECUTE only for postgres, switchbord_vault_reader and service_role (not anon/authenticated).
- idx_messages_workspace_conversation_updated_at: absent in prod, while migration 20260512000000 (a plain CREATE INDEX IF NOT EXISTS) is in the ledger; there are no invalid indexes. It serves only the per-conversation updatedAfter delta query, already narrowed by messages_workspace_conversation_time_idx (workspace_id, conversation_id, created_at DESC). messages is 2.8 GB with about 900k rows. Severity is low and perf-only; the fix, if ever, is a CREATE INDEX CONCURRENTLY outside a transaction, not a CLI migration.
- message_drafts is NOT in the supabase_realtime publication. Published: ai_thread_messages, app_releases, campaigns, conversations, messages, outbox_jobs, webhook_events.

The replay publishes the same 7 tables, so the publication has no drift.

## Result

Objects: production 2,106 TOC entries, replay 1,684. Differences: 473.

| Severity | Only in prod | Only in migrations | Differs | Total |
| --- | --- | --- | --- | --- |
| P1 | 33 | 0 | 10 | **43** (application drift 18, items 1–4; platform-service client grants 25, item 6) |
| P2 | 0 | 1 | 0 | **1** |
| P3 | 0 | 1 | 0 | **1** |
| info | 353 | 4 | 71 | 428 (auth 230, storage 92, extensions 57, realtime 43, cluster 4, other 2) |

Changes from the first run of this report (PR #1615 at `b2d85994`, same dump, same replay):
- 25 ACL entries in `realtime` and `storage` moved from info to P1 (item 6). The first classifier
  rated every platform-schema difference info unless a `switchbord_*` role appeared, and listed no
  info item. It would also have filed a tampered `GRANT SELECT ON vault.decrypted_secrets TO anon` as
  info. The fixture tests now pin that case and the other review cases.
- Owners are now compared for SECURITY DEFINER functions, views, materialized views, event triggers
  and schemas. Production and the replay agree on every one of them: 0 owner differences.
- A dropped column was rated P2 instead of P1, because the column check never saw the columns. That
  is fixed too. No current item is affected: no `public` table differs.
- No other count changed. The 18 application P1 are the same objects as before.

The application schemas otherwise match exactly:

| | Production | Replay |
| --- | --- | --- |
| public tables | 92 | 92 |
| public policies | 133 | 133 |
| public triggers | 52 | 52 |
| public functions | 37 | 36 (`rls_auto_enable`, item 1) |
| public indexes | 290 | 291 (item 5) |
| public tables with RLS on | 92 | 87 (item 2) |

The 45 non-info differences fall into 6 items. Class: (a) fold into migrations, (b) apply to
production, (c) drop, (d) accept as a platform baseline.

| # | Sev | Where | Objects | Finding | Class / action |
| --- | --- | --- | --- | --- | --- |
| 3 | P1 | only in prod / differs (8) | role `switchbord_vault_reader`: USAGE on schemas `app_private` and `vault`; EXECUTE on `app_private.read_workspace_secret`, `app_private.resolve_workspace_by_verify_token`, `vault.create_secret`, `vault.update_secret`; SELECT on `vault.decrypted_secrets`; SELECT/INSERT/UPDATE on `app_private.workspace_secret_bindings` | **The #1 finding.** Verified: LOGIN, no valid-until, a member of `service_role` with INHERIT. LOGIN plus inheriting `service_role` makes it effectively a **second service-role credential**: it holds every `service_role` table and function privilege (all tenant data) plus read/write on the vault secrets. It is a password credential outside the migration chain and outside service-key rotation. No migration creates it or grants to it. Nothing deployed uses it, and it has no current connections; a session count shows present use only, not history. Whether the membership also allows `SET ROLE service_role` (the PG16+ SET option, which would give BYPASSRLS) is not verified | Owner decision, **BORD-1122**. Recommended sequence: (1) identify consumers (`pg_stat_activity.usename` over time, pooler and Postgres logs, any external integration holding the password); (2) `ALTER ROLE … NOLOGIN`, or rotate the password if a consumer exists; (3) `REVOKE service_role FROM switchbord_vault_reader` (it needs only its direct grants); (4) then codify the role and grants in a migration (a), or drop the role once nothing uses it (c). Dropping is not an option before step 1 |
| 2 | P1 | only in prod (5) | RLS on `analytics_daily_agent_usage`, `analytics_daily_message_volume`, `analytics_daily_token_spend`, `assignment_rules`, `broadcast_outbox` | The 5 tables of DB-09. Explained by item 1. These tables have **0 policies** on both sides. On both sides `anon` and `authenticated` hold `GRANT ALL` (full write and TRUNCATE) on all 5, from Supabase default privileges. So **on a migrations-built database** (this harness, any Supabase branch, the sb12 Aurora build) RLS is off and the anon key can read, write and truncate all 5 tables. Production is protected only by the out-of-band RLS flag: RLS on with 0 policies denies every client row. TRUNCATE is not subject to RLS, but PostgREST does not expose it | (a) proposed: `supabase/verification/schema-drift/proposed/fold_prod_only_rls_flags.sql`. Guarded, so on production it runs no DDL and takes no lock. Verified on the replay (first run): applied twice, and the 5 RLS only-in-prod differences disappeared. Also: revoke the client-role grants on these 5 tables (defence in depth), and add an "every public table has RLS" pg-test once the fold lands |
| 4 | P1 | differs (2) | functions `app_private.read_workspace_secret(uuid, text)`, `app_private.resolve_workspace_by_verify_token(text)` | Verified: SECURITY DEFINER, owner `postgres`, EXECUTE only for `postgres`, `switchbord_vault_reader` and `service_role` (not anon/authenticated). So this is drift to codify, not a hole. No migration creates them, but `20260421000001_vault_rpc_wrappers.sql` wraps them. Production pins `search_path = app_private, vault, public` and schema-qualifies every name. The replay needs a stand-in (pre-hook). The stand-in reaches the same ACL minus `switchbord_vault_reader`, and its search_path is pinned with `pg_temp` | (a) fold the exact production definitions and ACL into a migration (`create or replace`, same text; owner review because it is the secret path). Leave the `switchbord_vault_reader` grants out until BORD-1122 is decided |
| 1 | P1 | only in prod (3) | event trigger `ensure_rls`; function `public.rls_auto_enable()` and its ACL | Supabase's "auto-enable RLS on new tables" event trigger, created out of band (owner postgres). It enables RLS on every new `public` table at `CREATE TABLE` time, so a replay, CI or an Aurora build behaves differently from production. Its ACL grants EXECUTE to anon/authenticated (default privileges), but the function returns `event_trigger`, so it cannot be called directly | (a) for the effect (item 2). Keep the trigger as a platform setting on Supabase; do not carry it to Aurora; every table states its RLS explicitly instead |
| 6 | P1 | only in prod / differs (25) | ACLs of Realtime and storage-api objects: `realtime` 14, `storage` 11 (listed below) | Grants to client roles on objects that the hosted platform services create; the image-only replay does not run those services. Production state from the dump: storage tables have RLS on (all 10) and 0 storage policies, so no client can read or write a row. No client role has TRUNCATE there. `realtime.subscription` (owner `supabase_realtime_admin`) is SELECT-able by anon/authenticated with RLS off. Two replay stubs (`compat.sql`) differ from production: `realtime.messages` has no client grants in the stub (production: SELECT/INSERT/UPDATE, RLS on, the app's one policy), and `realtime.topic()` grants EXECUTE explicitly where production relies on the PUBLIC default. The effective access is the same | (d) confirm that these equal a fresh hosted project's defaults, and that `realtime`/`storage` are not in the API's exposed schemas. Then record them as an accepted baseline, before the CI drift gate. No migration change |
| 5 | P2 (+P3 comment) | only in migrations (2) | index `idx_messages_workspace_conversation_updated_at` and its comment | `20260512000000_messages_updated_at_keyset_index.sql:13` (a plain `CREATE INDEX IF NOT EXISTS`) is in the ledger, but the index is absent in production (DB-09). There are **no invalid indexes**, so this is not a failed `CONCURRENTLY` build: a ledger row exists without its object. It serves only the per-conversation `updatedAfter` delta query, which `messages_workspace_conversation_time_idx (workspace_id, conversation_id, created_at DESC)` already narrows. `messages` is 2.8 GB with about 900k rows. Low severity, performance only | Decision. If ever (b): a standalone `CREATE INDEX CONCURRENTLY` outside a transaction, as an out-of-band operation and not a CLI migration. The CLI runs each migration in a transaction, where `CONCURRENTLY` is not allowed. Measure the delta query with pg_stat_statements first; `idx_scan = 0` after a restart proves nothing. Or (c) drop it from the chain |

Top by impact: items 3, 2, 1, 4, 6, 5.

Item 6, all 25 entries (production side):
- `storage`, anon/authenticated SELECT/INSERT/UPDATE/DELETE: tables `buckets`, `buckets_analytics`, `objects`.
- `storage`, anon/authenticated SELECT: tables `buckets_vectors`, `s3_multipart_uploads`,
  `s3_multipart_uploads_parts`, `vector_indexes`.
- `storage`, `REVOKE ALL … FROM PUBLIC` (protective): functions `delete_lifecycle_objects`,
  `protect_active_lifecycle_states`, `reconcile_lifecycle_state`, `wake_lifecycle_state`.
- `realtime`, anon/authenticated EXECUTE: functions `cast`, `apply_rls`,
  `build_prepared_statement_sql`, `check_equality_op` (2 overloads), `filters_hash`,
  `is_visible_through_filters`, `quote_wal2json`, `subscription_check_filters`, `to_regrole`.
- `realtime`, anon/authenticated: USAGE on sequence `subscription_id_seq`, SELECT on table `subscription`.
- `realtime`, differs from the stub: table `messages` and function `topic()` (see the item).

### Info differences of a security kind (all 120, from the generated `drift.md`)

None of them reaches `anon`, `authenticated`, `PUBLIC` or a role outside the platform allow-list. The
"prod" and "migrations" columns give the grants found only on that side.

| Schema | Type | Where | Count | prod | migrations | Objects |
| --- | --- | --- | --- | --- | --- | --- |
| extensions | ACL | differs | 46 | `REVOKE ALL FROM postgres` | - | pgcrypto and uuid-ossp functions: `armor`, `crypt`, `dearmor`, `decrypt`, `decrypt_iv`, `digest`, `encrypt`, `encrypt_iv`, `gen_random_bytes`, `gen_random_uuid`, `gen_salt`, `hmac`, `pgp_armor_headers`, `pgp_key_id`, `pgp_pub_decrypt`, `pgp_pub_decrypt_bytea`, `pgp_pub_encrypt`, `pgp_pub_encrypt_bytea`, `pgp_sym_decrypt`, `pgp_sym_decrypt_bytea`, `pgp_sym_encrypt`, `pgp_sym_encrypt_bytea`, `uuid_generate_v1`, `uuid_generate_v1mc`, `uuid_generate_v3`, `uuid_generate_v4`, `uuid_generate_v5`, `uuid_nil`, `uuid_ns_dns`, `uuid_ns_oid`, `uuid_ns_url`, `uuid_ns_x500` (all overloads) |
| extensions | ACL | differs | 5 | `GRANT ALL TO dashboard_user`; `REVOKE ALL FROM postgres` | - | `pg_stat_statements` (view and function), `pg_stat_statements_info` (view and function), `pg_stat_statements_reset()` |
| auth | ACL | differs | 4 | postgres: all privileges except SELECT; SELECT WITH GRANT OPTION | `GRANT ALL TO postgres` | `audit_log_entries`, `instances`, `refresh_tokens`, `users` |
| auth | ACL | only in prod | 24 | `dashboard_user` and `postgres` only | - | 23 GoTrue tables the image lacks, plus `jwt()` |
| auth | ROW SECURITY | only in prod | 16 | RLS on | - | `audit_log_entries`, `flow_state`, `identities`, `instances`, `mfa_amr_claims`, `mfa_challenges`, `mfa_factors`, `one_time_tokens`, `refresh_tokens`, `saml_providers`, `saml_relay_states`, `schema_migrations`, `sessions`, `sso_domains`, `sso_providers`, `users` |
| storage | ROW SECURITY | only in prod | 10 | RLS on | - | all 10 storage tables |
| storage | ACL | only in prod | 2 | `service_role` ALL, `postgres` SELECT | - | `bucket_lifecycle_states`, `lifecycle_abandoned_artifacts` |
| storage | FUNCTION (definer owner) | only in prod | 3 | owner `supabase_storage_admin` | - | `protect_active_lifecycle_states`, `reconcile_lifecycle_state`, `wake_lifecycle_state` |
| realtime | ACL | only in prod | 8 | `dashboard_user` and `postgres` only | - | `authorize`, `broadcast_changes`, `list_changes`, `list_changes_sync`, `send`, `send_binary`, `settled_changes`, `wal2json_escape_identifier` |
| realtime | DEFAULT ACL | differs | 1 | postgres: SELECT, INSERT WITH GRANT OPTION, the rest without | `GRANT ALL ON TABLES TO postgres` | `FOR ROLE supabase_admin IN SCHEMA realtime` |
| (cluster) | ACL | differs | 1 | `GRANT ALL TO supabase_realtime_admin`; postgres USAGE WITH GRANT OPTION | postgres USAGE | `SCHEMA realtime` |

The other 308 info items are platform tables, indexes, constraints, functions, types and comments
that GoTrue, storage-api and Realtime create. The generated `drift.md` counts them by schema and type.

### Replay defects (not production drift, but they block a clean replay)

| Migration | Defect | Harness workaround |
| --- | --- | --- |
| `20260421000001_vault_rpc_wrappers.sql` | wraps the production-only functions of item 4 | `pg-harness/pre-hooks/20260421000001_vault_rpc_wrappers.sql` (BORD-1085 stand-in) |
| `20260429120000_user_settings_and_inbox_assignment_archive.sql:84` | backfills from `conversations.closed_at`, which only `20260501000000_conversation_actions.sql:18` adds. Production applied them out of order | `pg-harness/pre-hooks/20260429120000_…sql` adds the column first, as 20260501000000 does |
| `20260511000000_realtime_broadcast_workspace_rls.sql` | needs `realtime.messages` / `realtime.topic()`, which the Realtime service creates (DB-08 coupling) | `pg-harness/compat.sql` stub with the production shape (grants differ, item 6) |

The BORD-1085 harness (`supabase/verification/bord1085_local_harness/run.sh`) still skips
20260429120000 for the same reason.

## DB-09 coverage

- **Recorded index missing live:** confirmed (item 5). The index is absent while its ledger row exists,
  and production has no invalid indexes.
- **RLS on 5 tables that no migration enables:** confirmed (item 2). Root cause: `ensure_rls` (item 1).
- **Policy/trigger counts differ (133/52 vs 130/50):** not reproduced on the replay side. A real replay
  has 133 policies and 52 non-internal triggers (live catalogue and `pg_dump` TOC agree). The production
  dump has the same 133/52, with identical definitions. Before that part of DB-09 is retracted, confirm
  the production side with one read-only count. The origin of "130/50" is unclear: a naive grep of
  `supabase/migrations` gives 139 `create policy` (and 37 `drop policy`) and 52 `create trigger`.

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

- A committed baseline from the production dump, and the "0 differences" re-run. Both need the
  decisions on items 3–6 first. Item 6 becomes an explicit allow-list in that baseline.
- A CI drift gate: `schema_diff.py --fail-on-diff` against that baseline once it exists.
- Replay stand-ins can mask drift (review N2). If a pre-hook ever copied production's bodies, item 4
  would vanish while no migration creates the functions. A follow-up should make `run.sh` record the
  objects that `compat.sql` and the hooks create, and report them as "prod-only (replay stand-in)".
