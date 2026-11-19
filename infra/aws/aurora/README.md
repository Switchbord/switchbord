# Aurora auth compat (BORD-1107, A2)

SQL and scripts that make an Aurora PostgreSQL 17 restore of the Supabase dump behave like Supabase for the
PostgREST bridge (BORD-1108): the API roles and their per-role timeouts, `auth.uid()`/`role()`/`jwt()`/`email()`,
Supabase's grants and default privileges, and the PostgREST schema-cache DDL watch. Design:
`impl/adr/data.md` §3.3 (DATA workstream ADR). Nothing here touches a live database by itself; the controller runs
it at R1.

| File | Run as | When | What |
| --- | --- | --- | --- |
| `00-roles.sql` | master `postgres` | before `pg_restore` (cluster-wide) | `anon`/`authenticated`/`service_role` NOLOGIN INHERIT, `authenticator` LOGIN NOINHERIT **without a password**, exactly those three memberships (INHERIT FALSE, SET TRUE), measured role settings, `postgres` search_path, NOLOGIN stubs for the Supabase platform roles the dump names, then `service_role BYPASSRLS` last |
| `01-auth-shim.sql` | master | before `pg_restore`, in the target DB | schema `auth`, the four functions with GoTrue's bodies, EXECUTE for the three API roles |
| `filter_toc.py` | anyone | between `pg_restore -l` and `pg_restore -L` | comments out the entries Aurora cannot or must not restore, each with a reason code |
| `02-post-restore.sql` | master | after `pg_restore` | schema USAGE, Supabase default privileges for objects `postgres` creates later, `pgrst_ddl_watch`/`pgrst_drop_watch` |
| `verify.sql` | master | after 02, and after every later change | read-only; `PASS`/`FAIL`/`INFO` lines; any FAIL makes psql exit non-zero |
| `set-authenticator-password.sh` | operator (master via `PGPASSFILE`) | last | Secrets Manager `sb12/postgrest/db-password` → local SCRAM-SHA-256 verifier → `ALTER ROLE authenticator PASSWORD '<verifier>'` on psql stdin; dry run by default |
| `03-service-role-policies.sql` | master | **only if** Aurora refuses `ALTER ROLE service_role BYPASSRLS` | `sb12_service_role_all` policy (`FOR ALL TO service_role USING (true) WITH CHECK (true)`) on every RLS table; undo with `03-service-role-policies-revert.sql` |
| `aurora-17.11-available-extensions.txt` | — | — | `pg_available_extensions` of sb12-aurora (17.11, read 2026-11-16), the filter's default allow-list |
| `scram_verifier.py` | — | — | stdlib SCRAM-SHA-256 verifier used by the password script |
| `test/` | — | CI / local | restore rehearsal + PostgREST parity harness (below) |

All SQL is idempotent and contains no password. Every file checks that it runs as `postgres`.

## R1 run order (controller)

```bash
cd infra/aws/aurora
export PGHOST=<sb12-aurora writer endpoint> PGPORT=5432 PGUSER=postgres PGSSLMODE=verify-full \
       PGSSLROOTCERT=<eu-south-1-bundle.pem> PGPASSFILE=<0600 file with the master password>
DB=switchbord_r1                                   # a NEW, empty database (01 must run before the restore)
psql -X -d postgres -c "create database $DB"
psql -X -v ON_ERROR_STOP=1 -d postgres -f 00-roles.sql        # roles are cluster-wide
psql -X -v ON_ERROR_STOP=1 -d "$DB"    -f 01-auth-shim.sql
pg_restore -l dump.fc > toc.list                              # pg_restore 17.12 from the postgres:17 image (zstd)
python3 filter_toc.py toc.list toc.filtered --excluded toc.excluded.tsv
pg_restore --no-owner --jobs 4 --verbose -d "$DB" -L toc.filtered dump.fc 2> pg_restore.log
python3 test/restore_log.py pg_restore.log toc.list           # exits 1 unless 0 failed TOC entries
psql -X -v ON_ERROR_STOP=1 -d "$DB" -f 02-post-restore.sql
psql -X -v ON_ERROR_STOP=1 -d "$DB" -v expected_public_policies=<source count> -f verify.sql
PGDATABASE="$DB" ./set-authenticator-password.sh             # dry run: validates the secret, prints the target
PGDATABASE="$DB" ./set-authenticator-password.sh --execute
```

- `expected_public_policies`: the source inventory's public policy count (133 on 2026-11-16, the default).
- AUTH's `<ts>_sb12_auth_identity_rpcs.sql` (BORD-1112) is a normal migration: if the dump predates it, apply it
  after `02-post-restore.sql`, then re-run `verify.sql`.
- Two statements need an **RDS allowance** and are each the last block of their file (marked
  `-- >>> rds-allowance`), so a refusal stops the file with a clear error after everything else is applied:
  1. `ALTER ROLE service_role BYPASSRLS` (00). Unverified on Aurora 17: a third-party report says RDS 16.13 lets the
     master do it. If refused: apply `03-service-role-policies.sql` after 02 and run verify with
     `-v service_role_rls=policies`. Re-run 03 after every migration that creates an RLS table (verify.sql names
     the tables that miss the policy).
  2. `CREATE EVENT TRIGGER pgrst_ddl_watch/pgrst_drop_watch` (02). The 2026-11-16 restore created the app's own
     `ensure_rls` event trigger as the master, so this is expected to work. If refused: `NOTIFY pgrst, 'reload
     schema'` after every migration.
- Record at R1: the BYPASSRLS result, the restore log summary, the verify output.

## What differs from Supabase, on purpose

| Item | Supabase | Aurora | Why |
| --- | --- | --- | --- |
| `authenticator` `session_preload_libraries=safeupdate` | yes | no | safeupdate is not available on Aurora; the bridge proxy rejects unfiltered DELETE/PATCH (BORD-1108) |
| Owner of `auth.*` functions, `auth` schema, restored objects | `supabase_auth_admin`, `supabase_admin`, … | `postgres` | `--no-owner`; the auth functions are SECURITY INVOKER and only read settings |
| EXECUTE on `auth.*` | via PUBLIC | via PUBLIC **and** explicit grants to the three API roles | same effective privileges |
| Platform roles (`supabase_admin`, `dashboard_user`, `switchbord_vault_reader`, …) | login roles, some with memberships | NOLOGIN stubs, no memberships | they only exist so the dump's GRANT/ACL entries restore |
| `supabase_vault`, `pg_graphql`, platform event triggers, Supabase-role default ACLs, vault/pg_catalog ACLs | present | left out (`filter_toc.py` reason codes) | not available on Aurora, or Supabase-platform only |

`postgres`'s search_path is copied byte for byte from the measurement: `search_path="\$user", public, extensions`
(Supabase's value carries the backslash, so `$user` never expands; the effective path is `public, extensions`).

`auth.uid()` and friends are GoTrue's final definitions (migrations `20220224000811_update_auth_functions` and
`20220531120530_add_auth_jwt_function`, from `public.ecr.aws/supabase/gotrue:v2.188.1`): the legacy
`request.jwt.claim.<name>` setting first, then the `request.jwt.claims` JSON. PostgREST v14 sets only the JSON
(measured by the harness: the legacy setting is empty inside a request). The Supabase Postgres image alone still has
GoTrue's older `00_init` bodies (legacy setting only, no `auth.jwt()`), which would make `auth.uid()` NULL under
PostgREST v14; production runs GoTrue, so it has the newer bodies (its dump lists `FUNCTION auth jwt()`).

## Test harness (`test/`)

```bash
bash infra/aws/aurora/test/run.sh                 # ~65 s locally incl. the T1 replay; evidence dir printed at the end
python3 -B -m unittest discover -s infra/aws/aurora/test -p 'test_offline.py' -v   # no database: filter_toc,
#   scram_verifier, restore_log, the grant-matrix classifier and roles, the workflow's postgres:17 digest pin
```

`run.sh` uses only local containers and 127.0.0.1 ports and refuses a remote Docker daemon:

1. **T1** (`supabase/verification/pg-harness/up.sh`, Supabase Postgres 17.6 image, every migration), made to look
   like production: GoTrue's auth function bodies (`t1-gotrue-auth-functions.sql`, verbatim) and no `pg_graphql`.
2. `pg_dump --schema-only -Fc` with the `postgres:17` client (17.12, the build of the production dump).
3. **Aurora simulator**: plain `postgres:17` whose master `postgres` is NOSUPERUSER CREATEROLE CREATEDB and a member
   of `rds_superuser`. The bootstrap superuser `rdsadmin` runs only the steps labelled *superuser-simulated RDS
   allowance*: the two allowance blocks above (extracted from the files by their markers), marking
   `pg_stat_statements` trusted so the master can create it, and re-running the dump's GRANT on that extension's
   functions (the simulator's trusted-extension objects belong to its bootstrap superuser; the real Aurora restore
   had no such failure). R1 must confirm the allowances on Aurora.
4. **RED**: restore without `01-auth-shim.sql`. With the custody-era filter it reproduces all 79 failed TOC entries
   of 2026-11-16 (55 POLICY on `auth.uid()`, 18 DEFAULT ACL, 5 vault ACL, 1 `pg_reload_conf` ACL); with the new
   filter but no shim, exactly the 55 policies fail (78/133 restored).
   **GREEN**: 00 → 01 → filtered `pg_restore --no-owner` → 02: 0 failed entries, 133/133 policies, `verify.sql`
   0 FAIL. 28 tamper runs must each FAIL their check. The 17 that drop or rename objects, or grant inside RT's
   objects or a platform schema, run in one transaction with `verify.sql` and are rolled back:
   - role membership, timeout, `authenticator` in `rds_superuser`, `auth.uid()` body;
   - a policy named `sb12_service_role_all` that is not the exact 03 shape (for anon), and a stale exact-shape one
     under BYPASSRLS;
   - a `public.realtime_*` table reached through postgres's default privileges, a column grant on one, EXECUTE on a
     `public.realtime_*` function for anon;
   - a direct grant to `authenticator` in `public`, `storage` (table and schema), `graphql_public` and `auth`
     (check 147 covers every non-system schema); an extra default ACL of postgres;
   - RT's 16 objects (BORD-1102): service_role's privileges widened or narrowed (table, column, RPC, an
     `app.realtime_*` capture function), one RPC or table dropped, one renamed inside the prefix, one renamed out of
     it with SELECT for anon, a table replaced by a same-named view, an unknown `realtime_*` table or function.
     Check 188 is all-or-nothing: none or all 16 present, and nothing else named `realtime_*` in `public`/`app`.
     When the replay lacks RT's migration, `test/rt-standin.sql` creates the 16 objects with RT's exact grants
     before these tampers and drops them after.
   Then 00/01/02 re-run cleanly (idempotence; `verify.sql` passes again with RT's objects absent).
5. `set-authenticator-password.sh --secret-stdin` with a random injected secret: the dry run changes nothing;
   `--execute` stores a SCRAM verifier; `authenticator` logs in over TCP; a wrong password is rejected.
6. PostgREST v14.4 (the bridge image) with the bridge settings (anon role unset, `aud=sb12-bridge`, schemas
   `public,storage,graphql_public`, extra search path `public,extensions`, max rows 1000) in front of both
   databases; the simulator side logs in as `authenticator` with the password from step 5. `test_parity.py`:
   request matrix (service_role reads/writes, authenticated member vs non-member, RPCs on `auth.uid()`, JWT and
   role-escalation negatives) must match on status, body and Content-Range; grant matrix (tables, sequences,
   functions, schemas, RLS flags, policies, default ACLs of postgres) with every difference justified; anon 3 s and
   authenticated 8 s timeouts give SQLSTATE 57014; DDL watch (RED with the trigger disabled, GREEN without a
   restart); fallback 03 (RED with `NOBYPASSRLS`, GREEN with the policies).

Justified differences (the only ones allowed): `rds_superuser` exists only on Aurora (both sides reject the
escalation, with different errors); unfiltered DELETE (safeupdate, P2's proxy); members of `supabase_vault` and the
empty `graphql` schema (extensions Aurora does not have).

Test-only objects (`sb12_test_*`, fixtures with fictional names and +1 555 01xx numbers) are created only in the
throwaway databases.
