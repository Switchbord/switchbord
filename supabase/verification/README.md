# supabase/verification

SQL that operators run by hand around a migration. Nothing here is applied by the Supabase CLI
(it only reads `supabase/migrations`).

## BORD-1085: secret RPC and ops-table grants (PLT-01, DB-06)

| File | Safe on production | Purpose |
| --- | --- | --- |
| `bord1085_security_grants.sql` | yes (read-only) | PASS/FAIL/INFO rows for every role/object the migration touches, a dynamic scan for client-executable SECURITY DEFINER writers of the ops tables, plus the `app_private.*` owners, ACLs, SECURITY DEFINER and search_path |
| `bord1085_rollback.sql` | apply only with owner sign-off | restores the previous grants; reopens the holes |
| `bord1085_local_harness/` | **no, local disposable PostgreSQL only** | replays the migration chain, proves the holes (RED) and the fix (GREEN) with real role switches |

### Pre-flight (production)

1. Run the verification and keep the output (step 2 below). Row 50 must already read
   `{service_role}` for all four policies. Otherwise the migration runs `ALTER POLICY`, which
   takes ACCESS EXCLUSIVE on `audit_logs` (4.4 M rows) and the other two tables, for up to 5 s
   each (`lock_timeout`).
2. List the event triggers: `select evtname, evtevent, evttags from pg_event_trigger;`.
   Production has a prod-only `rls_auto_enable()`, plus Supabase's `pgrst_ddl_watch` and
   `graphql_watch_ddl`. They fire on GRANT/ALTER and cause one PostgREST schema reload.
3. Pause other DDL and GRANTs for the apply window ("tuple concurrently updated").

### Apply plan

1. Verify the S1 backup. Apply to the restored copy first and repeat steps 2–5 there.
2. Record the before-state: `psql -X -v ON_ERROR_STOP=1 "$DB" -f supabase/verification/bord1085_security_grants.sql > before.txt`.
   FAIL rows are expected here (they are the holes). Keep the INFO rows: they are the exact
   previous ACLs for a targeted rollback.
3. Apply in a fresh session as `postgres`, not inside another transaction:
   `psql -X -v ON_ERROR_STOP=1 "$DB" -f supabase/migrations/20261116213000_bord1085_secret_rpc_and_ops_table_grants.sql`,
   then record it in the ledger: `supabase migration repair 20261116213000 --status applied`
   (or `insert into supabase_migrations.schema_migrations (version, name) values ('20261116213000', 'bord1085_secret_rpc_and_ops_table_grants') on conflict do nothing;`).
4. Run the verification again. Pass = summary row `PASS`, zero FAIL rows.
5. Smoke test:
   - one outbound send (the worker claims it with `claim_next_outbox_job` and reads the Meta token
     with `sb_read_workspace_secret`, both as service_role);
   - the Meta webhook verify GET (`sb_resolve_workspace_by_verify_token`);
   - one operator draft accept (`accept_message_draft_for_dispatch`);
   - the inbox loading for an operator.

Statements, in order, inside one transaction (`lock_timeout` 5 s, `statement_timeout` 60 s):

1. `REVOKE EXECUTE ON FUNCTION public.sb_read_workspace_secret(…) FROM public, anon, authenticated`
   and `ALTER FUNCTION … SET search_path = app_private, vault, public, pg_temp`. The same for
   `public.sb_resolve_workspace_by_verify_token(…)`. Every overload of each name is covered.
2. The same REVOKE on `app_private.read_workspace_secret(…)` and
   `app_private.resolve_workspace_by_verify_token(…)`.
   - `service_role`, `postgres` and the wrapper owner get an explicit `GRANT EXECUTE` only if
     they held EXECUTE through PUBLIC.
   - Their search_path is pinned only if unpinned, to the path they inherit from the wrapper today.
   - If the migration role cannot act for their owner, they are left alone with a WARNING (the
     verification shows it). For the public wrappers that case aborts the migration.
3. `REVOKE EXECUTE … FROM public, anon, authenticated` and `GRANT EXECUTE … TO service_role` on
   every overload of the public SECURITY DEFINER functions that write the ops tables.
   - **Was open:** `claim_next_outbox_job`, `release_stuck_outbox_jobs` and `increment_usage_stat`.
     Through `/rpc` with only the anon key they let a caller claim any workspace's job, reset
     running jobs, or write any workspace's usage counters.
   - **Already revoked by their own migrations (re-asserted):** `claim_next_realtime_outbox_job`,
     `accept_message_draft_for_dispatch`, `apply_consent_override`, and the trigger functions
     `cancel_inactive_campaign_dispatches`, `sync_responder_run_outbox_from_job` and
     `sync_responder_run_review_from_draft`.
   - The list comes from `bord1085_local_harness/enumerate_secdef.sql` on the replayed chain. It
     was cross-checked against the 2026-11-14 production catalogue: the only prod-only public
     SECURITY DEFINER function is the event-trigger function `rls_auto_enable()`, which
     `/rpc` cannot call.
4. For `audit_logs, consent_events, messages, outbox_jobs, responder_runs, usage_stats,
   webhook_events`:
   - `REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN … FROM public, anon, authenticated`;
   - `REVOKE SELECT … FROM public` and `REVOKE ALL … FROM anon`;
   - `REVOKE SELECT … FROM authenticated` on `outbox_jobs, responder_runs, webhook_events`.
5. `ALTER POLICY … TO service_role` on the four "Service role can …" policies of `audit_logs`,
   `consent_events` and `usage_stats`, only where they still apply to PUBLIC. Production fixed
   them out of band on 2026-11-15, so there this step is a no-op.
6. Postconditions: no client EXECUTE/write privilege left. `service_role`, `postgres` and the
   wrapper owner keep exactly the EXECUTE they had on the secret functions. Any difference raises
   and rolls back.

Lock impact (measured with `bord1085_local_harness/locks.sql` on PG 16.11, PG 17.12 and the
Supabase 17.6 image):
- REVOKE/GRANT and ALTER FUNCTION take no lock on the tables or functions. They update catalog
  rows only, so they neither wait for nor block traffic.
- Running statements finish under the old privileges; the next statement in any session sees
  the new ones.
- ALTER POLICY takes ACCESS EXCLUSIVE on its table, but it is skipped on production.
- The whole migration runs in milliseconds.

After the apply, PostgREST answers a client call to these RPCs, or a client write to the tables,
with 401/403 (SQLSTATE 42501). The service-role paths are unchanged.

### Rollback

- Not needed for the service-role paths. If a browser path turns out to need a grant, re-grant
  that single privilege.
- `bord1085_rollback.sql` restores every previous grant. It reopens PLT-01/DB-06 and needs owner
  sign-off.
- It is not drift-safe: it fails if one of the functions it names is absent. That is fine on
  production, where all of them exist.
- After a rollback, mark the ledger: `supabase migration repair 20261116213000 --status reverted`.

### Local harness

```
# plain PostgreSQL 15+ (superuser, cluster without anon/authenticated/service_role)
PGHOST=127.0.0.1 PGPORT=<port> PGUSER=postgres bash supabase/verification/bord1085_local_harness/run.sh
# Supabase Postgres image, applying as the non-superuser postgres like production
BORD1085_MODE=supabase PGHOST=127.0.0.1 PGPORT=<port> PGUSER=postgres PGPASSWORD=<local> \
  bash supabase/verification/bord1085_local_harness/run.sh
```

- **Plain mode** creates `anon`/`authenticated`/`service_role`/`supabase_auth_admin` and two
  scratch databases, and drops exactly what it created.
- **Supabase mode** uses the image's own roles and only drops its scratch databases.
- Both refuse non-local hosts.

Expect:
- `before | 0 failures | 45` (all holes open);
- `after | 0 failures | 45` (holes closed, service_role paths unchanged);
- the verification summary `PASS` (0 FAIL);
- an identical result after re-applying;
- NOTICEs only on an empty database (drift).

Run it on PostgreSQL 17 (production is 17.6) as well as 16.
