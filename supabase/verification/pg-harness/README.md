# Real-Postgres harness (BORD-1087, T1)

A throwaway Supabase Postgres container with every `supabase/migrations/*.sql` replayed in order, plus the
real PostgREST in front of it. The `test:pg` vitest project of `@repo/database` runs SQL-level and
adapter-level suites against it, so the production adapters go through real supabase-js → PostgREST →
Postgres, not through the fake client.

```
bash supabase/verification/pg-harness/up.sh               # ~25 s: start, replay 187 migrations, PostgREST
set -a; . "$(bash supabase/verification/pg-harness/up.sh --print-env-file)"; set +a
pnpm --filter @repo/database test:pg                     # ~10 s
VERIFY_DATABASE_URL="$PG_TEST_DATABASE_URL" bash supabase/verify/run-outbox-fenced-leases.sh
bash supabase/verification/pg-harness/down.sh
```

CI runs the same thing in `.github/workflows/db-real-postgres.yml` on PRs that touch `packages/database/**`
or `supabase/**`, and on main (kill switch: repository variable `DB_REAL_POSTGRES_DISABLED=true`).

| File | Purpose |
| --- | --- |
| `up.sh` / `down.sh` | start / remove the containers. Random password and JWT secret per run, ports bound to 127.0.0.1, env file mode 0600 |
| `compat.sql` | platform objects production has that the image does not create: the CLI ledger table, `realtime.messages` and `realtime.topic()` (Realtime service objects) |
| `pre-hooks/<migration>.sql` | run right before that migration; each one is a documented drift or ordering defect (see `docs/operations/schema-drift-2026-11.md`) |

Rules:
- Migrations are applied as the non-superuser `postgres`, like production; a failing migration fails the run.
- The suites refuse any non-local URL. Fixtures use random ids, a random workspace per test, and reserved
  fictional numbers (+1 555 01xx) only.
- Suites are `packages/database/pg-tests/*.pg-test.ts`; the default `vitest run` never picks them up.

Suites (first set, the ones gating production flags):

| Suite | Covers |
| --- | --- |
| `outbox-leases.pg-test.ts` | W1 `*_leased` RPCs: claim, heartbeat, fenced complete/fail, expiry sweep, SKIP LOCKED with an uncommitted claim, 40 concurrent claimers on 30 jobs, client roles denied |
| `message-status-cas.pg-test.ts` | `MESSAGE_STATUS_CAS`: a deterministic row-lock race (flag on: the stale writer updates 0 rows, `read` stays; flag off: regresses to `delivered`), a same-status race where only the `updated_at` predicate keeps a concurrent payload merge, 25 concurrent delivered/read pairs, SQL-level CAS |
| `outbox-dedupe.pg-test.ts` | `(workspace_id, dedupe_key)` for the journey keys: duplicate error shape, 12 concurrent enqueues → 1 job, per-workspace scope, SQLSTATE 23505 |
| `webhook-effect-ledger.pg-test.ts` | `WEBHOOK_EFFECT_LEDGER`: first attempt + concurrent retry → one ledger row per group, crash-and-retry re-runs only missing groups, concurrent `insertMessageEvent` |
| `grants.pg-test.ts` | BORD-1085 negative grant tests through PostgREST (anon/authenticated denied on ops/secret RPCs and ops tables; service_role control) |
