# Switchbord status

Living index of in-flight work, what shipped recently, and what's next.
Updated by every PR that opens or closes a phase-relevant issue. Source of
truth for "where are we?" — beats Linear ticket status because Linear is
edited from design docs, not from the merged code.

Last refreshed: 2026-05-02

## Release train

Current version: **0.15.4** (root + apps/app, kept in lock-step)

The auto-release bot opens chore(release) PRs on its own — **don't bump
the version manually unless you intend to fight a rebase**. If you must
land a CHANGELOG entry, write it under `## vNEXT` and the bot will
substitute the real version on its next pass.

## BORD-508 epic — Inbox local cache, delta sync, virtualized history

Decision locked: **Dexie**, not bare IndexedDB. PR #921 shipped a
hand-rolled adapter that was ripped out in PR #954 (BORD-523).

Both kill switches still default OFF in production:

```
NEXT_PUBLIC_INBOX_LOCAL_CACHE_ENABLED   serve from cache
NEXT_PUBLIC_INBOX_LOCAL_CACHE_METRICS   shadow-mode harness + events
```

Phase status (Linear ticket vs. shipped reality):

| Phase | Ticket | Linear says | Reality | PRs |
|-------|--------|-------------|---------|-----|
| 0  Architecture decision | BORD-509 | Done | ✅ shipped | #917 |
| 1  Cache primitives | BORD-510 | Done | ⚠️ shipped wrong (hand-rolled idb) | #921 |
| 1' Dexie correction | BORD-523 | Done | ✅ replaced idb-store with Dexie | #954 |
| 2  Server delta API | BORD-511 | Done | ✅ shipped (afterCreatedAt+afterId) | #919 |
| 3  Cached-first reads | BORD-512 | Done | ✅ shipped behind kill switch | #968 |
| 4a updatedAfter API | BORD-513 (prereq) | Done | ✅ shipped | #976 |
| 4b Cache reconcile | BORD-513 (client) | Done | ✅ shipped behind kill switch | #984 |
| 4c Realtime wiring | BORD-513 (wire) | Done | ✅ shipped behind kill switch | #985 |
| 5  Virtualization | BORD-514 | In Progress | ⛔ not started; ticket state is stale | — |
| 6  Cached conv list | BORD-515 | Backlog | ⛔ not started | — |
| 7  Observability rollout | BORD-516 | Backlog | ⛔ not started | — |
| 8  Server-side cache reframe | BORD-517 | Backlog | needs renaming to "Meta token-bucket on worker" | — |

## Open blockers / known issues

- **BORD-551** — `[realtime] Channel workspace:<ws>:messages error` in
  production console. The Phase 4 cache bridge needs broadcasts to
  arrive cleanly. Must fix before the cache flag flips to a real
  cohort. Postgres_changes fallback keeps user-visible behaviour
  working today.
- **BORD-512 unit tests** — deferred. The selection-effect modules
  ship as no-ops in production until kill switch flips, but full
  unit coverage of `conversation-sync`, `use-cached-conversation`,
  and `use-conversation-cache-effect` should land before metrics-on
  cohort enrolment.

## Rollout sequence (next 7–14 days)

1. **Land BORD-551** — fix the realtime CHANNEL_ERROR.
2. **Backfill BORD-512 unit tests** in a focused PR.
3. **Enable `NEXT_PUBLIC_INBOX_LOCAL_CACHE_METRICS=true` in staging.**
   Watch `inbox_cache_divergence` events for 7 days. Investigate any
   hits before cohorting.
4. **Flip `NEXT_PUBLIC_INBOX_LOCAL_CACHE_ENABLED=true` to 5 % cohort.**
5. Roll forward weekly: 5 % → 25 % → 100 %.
6. Phase 5 (virtualization, BORD-514) starts only after Phase 4 is at
   100 % and stable.

## Conventions for editing this file

- Update the table when you open or close a phase-relevant PR.
- Use ✅ for shipped + verified, ⚠️ for shipped with issues, ⛔ for
  not started, 🚧 for in-flight.
- Don't trust Linear ticket status as ground truth. The "Reality"
  column is what's in `main`.
- Keep the rollout sequence current — it's the most useful section
  when picking up the work cold.

## See also

- `planning/design/2026-05-02-inbox-offline-first-dexie-roadmap.md` —
  full phase plan and design rationale.
- `planning/design/2026-05-01-inbox-local-cache-architecture.md` —
  Phase 0 architecture decision (BORD-509).
- `planning/design/2026-05-01-inbox-local-cache-dexie-followup.md` —
  BORD-523 spec for the Dexie adapter swap.
- `CHANGELOG.md` — release-train history with detail per `0.x.y`.
