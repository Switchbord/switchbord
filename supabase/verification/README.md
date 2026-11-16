# supabase/verification

SQL that operators run by hand around a migration. Nothing here is applied by the Supabase CLI
(it only reads `supabase/migrations`).

## BORD-1085: secret RPC and ops-table grants (PLT-01, DB-06)

| File | Safe on production | Purpose |
| --- | --- | --- |
| `bord1085_security_grants.sql` | yes (read-only) | PASS/FAIL/INFO rows for every role/object the migration touches, plus the `app_private.*` owners, ACLs, SECURITY DEFINER and search_path |
| `bord1085_rollback.sql` | apply only with owner sign-off | restores the previous grants; reopens the holes |
| `bord1085_local_harness/` | **no, local disposable PostgreSQL only** | replays the migration chain, proves the holes (RED) and the fix (GREEN) with real role switches |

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
5. Smoke test: one outbound send (the worker reads the Meta token through
   `sb_read_workspace_secret` as service_role), the Meta webhook verify GET
   (`sb_resolve_workspace_by_verify_token`), and the inbox loading for an operator.

Statements, in order, inside one transaction (`lock_timeout` 5 s, `statement_timeout` 60 s):

1. `REVOKE EXECUTE ON FUNCTION public.sb_read_workspace_secret(uuid, text) FROM public, anon, authenticated` and
   `ALTER FUNCTION … SET search_path = app_private, vault, public, pg_temp`; the same for
   `public.sb_resolve_workspace_by_verify_token(text)`.
2. The same REVOKE on `app_private.read_workspace_secret(uuid, text)` and
   `app_private.resolve_workspace_by_verify_token(text)`. `service_role`, `postgres` and the
   wrapper owner get an explicit `GRANT EXECUTE` only if they held EXECUTE through PUBLIC.
   Their search_path is pinned only if unpinned, to the path they inherit from the wrapper today.
   If the migration role cannot act for their owner they are left alone with a WARNING (the
   verification shows it); for the public wrappers that case aborts the migration.
3. For `audit_logs, consent_events, messages, outbox_jobs, responder_runs, usage_stats,
   webhook_events`: `REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN … FROM
   public, anon, authenticated`, `REVOKE SELECT … FROM public`, `REVOKE ALL … FROM anon`, and
   `REVOKE SELECT … FROM authenticated` on `outbox_jobs, responder_runs, webhook_events`.
4. `ALTER POLICY … TO service_role` on the four "Service role can …" policies of `audit_logs`,
   `consent_events` and `usage_stats`, only where they still apply to PUBLIC. Production fixed
   them out of band on 2026-11-15, so there this step is a no-op.
5. Postconditions: no client EXECUTE/write privilege left; `service_role`, `postgres` and the
   wrapper owner keep exactly the privileges they had. Any difference raises and rolls back.

Lock impact (measured with `bord1085_local_harness/locks.sql`): REVOKE/GRANT and ALTER FUNCTION
take no lock on the tables or functions; they update catalog rows only, so they neither wait for
nor block traffic. Running statements finish under the old privileges; the next statement in
any session sees the new ones. ALTER POLICY takes ACCESS EXCLUSIVE on its table, but it is
skipped on production. Pause other DDL/GRANTs during the apply ("tuple concurrently updated").
The whole migration runs in milliseconds.

After the apply, PostgREST answers a client call to the RPCs or a client write to the tables with
401/403 (SQLSTATE 42501). The service-role paths are unchanged.

### Rollback

Not needed for the service-role paths. If a browser path turns out to need a grant, re-grant
that single privilege. `bord1085_rollback.sql` restores every previous grant; it reopens
PLT-01/DB-06 and needs owner sign-off.

### Local harness

```
PGHOST=/var/run/postgresql PGUSER=<superuser> bash supabase/verification/bord1085_local_harness/run.sh
```

It needs a disposable cluster without `anon`/`authenticated`/`service_role`, creates them plus two
scratch databases, and drops exactly what it created. It refuses non-local hosts. Expect
`before | 0 failures` (holes open), `after | 0 failures` (holes closed), one verification
summary `PASS`, a clean re-apply, and a clean apply on an empty database (drift).
