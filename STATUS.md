# Switchbord status

Living index of in-flight work, what shipped recently, and what's next.
Updated by every PR that opens or closes a phase-relevant issue. Source of
truth for "where are we?" — beats Linear ticket status because Linear is
edited from design docs, not from the merged code.

Last refreshed: 2026-05-09 (BORD-647 Response AI truth pass)

## Release train

Current version: **0.15.10** (root) / **0.15.9** (apps/app — auto-release-bot
catches up on the next batch).

The auto-release bot opens chore(release) PRs on its own — **don't bump
the version manually unless you intend to fight a rebase**. If you must
land a CHANGELOG entry, write it under the most recent `## v0.15.x`
section; the bot will roll the next minor when it next runs.

## Agentic responders / Response AI

Current rollout truth (BORD-647): Response AI is not a production
auto-responder surface yet.

| Surface | Reality | Production posture |
|---------|---------|--------------------|
| Generic inbound `agent.run` | Scaffold only. It can enqueue and create operator-reviewed drafts, but the architecture review found it lacks the hard guarantees needed for broad production use. | **Not production-safe**; keep disabled except for constrained engineering validation. |
| Futura campaign responder | Manual draft pilot only. Operators run the pilot script deliberately; rows land in `message_drafts` for human review. | **Pilot-only/manual-only**; no scheduler or global enablement. |
| Production campaign responder automation | Needs a default-off `campaign.responder.draft` bridge before any automated draft creation path is considered production-ready. | **Blocked** until that bridge exists, remains default-off, and has rollout/ops controls. |
| Auto-send | Sending without human review is not part of the current shipped responder path. | **Blocked** pending explicit policy, idempotency, eval gates, and tool-boundary guarantees. |

Do not treat Linear status or historical changelog language as proof that
Response AI is production-ready. The safe shipped posture is draft-only,
human-reviewed, and for the Futura flow manual-pilot only; preserve that
constraint in runbooks and release notes until the default-off automation
bridge and safety gates land.

## BORD-508 epic — Inbox local cache, delta sync, virtualized history

Decision locked: **Dexie**, not bare IndexedDB. PR #921 shipped a
hand-rolled adapter that was ripped out in PR #954 (BORD-523).

Both kill switches **default ON in production** for the full cohort
(flipped in PR #998, v0.15.7). Opt-out via Vercel env:

```
NEXT_PUBLIC_INBOX_LOCAL_CACHE_ENABLED=false   bypass cache reads
NEXT_PUBLIC_INBOX_LOCAL_CACHE_METRICS=false   disable shadow-mode harness
```

Phase status (Linear ticket vs. shipped reality):

| Phase | Ticket | Linear says | Reality | PRs |
|-------|--------|-------------|---------|-----|
| 0  Architecture decision | BORD-509 | Done | ✅ shipped | #917 |
| 1  Cache primitives | BORD-510 | Done | ⚠️ shipped wrong (hand-rolled idb) | #921 |
| 1' Dexie correction | BORD-523 | Done | ✅ replaced idb-store with Dexie | #954 |
| 2  Server delta API | BORD-511 | Done | ✅ shipped (afterCreatedAt+afterId) | #919 |
| 3  Cached-first reads | BORD-512 | Done | ✅ shipped, flag ON | #968 |
| 4a updatedAfter API | BORD-513 (prereq) | Done | ✅ shipped | #976 |
| 4b Cache reconcile | BORD-513 (client) | Done | ✅ shipped, flag ON | #984 |
| 4c Realtime wiring | BORD-513 (wire) | Done | ✅ shipped, flag ON | #985 |
| 4d Flags default ON | BORD-508 (rollout) | n/a | ✅ shipped | #998 |
| 5  Virtualization | BORD-514 | In Progress | ⛔ not started; ticket state is stale | — |
| 6  Cached conv list | BORD-515 | Backlog | ⛔ not started | — |
| 7  Observability rollout | BORD-516 | Backlog | ⛔ not started | — |
| 8  Server-side cache reframe | BORD-517 | Backlog | needs renaming to "Meta token-bucket on worker" | — |

Adjacent inbox work merged this push (not part of BORD-508 but ships on
top of the cache surfaces):

| Topic | PRs | Notes |
|-------|-----|-------|
| Inbox search by phone + saved-contact name (workspace-wide) | #941 | Replaces 250-row client-only filter. Server-side OR query across phone_e164 / display_name / contact_name. |
| Realtime auth fix (BORD-551) | #996 | `setAuth(token)` before private channel subscribe — required for cache bridge to receive Broadcast events. |
| Fingerprint timeout (production) | #1002, #1006 | #1002 widened agent timeout to 10 s + localStorage pseudo-id fallback; #1006 bypasses the library's hardcoded `console.error` by switching `immediate:false` and driving `getData()` ourselves. |
| Mobile-contact i18n key | #1003 | Silenced `MISSING_MESSAGE: inbox.mobile.contact.title` in console. |

## Open blockers / known issues

- **BORD-512 unit tests** — still deferred. The selection-effect modules
  now serve from cache for the full cohort (flags ON since #998), so
  unit coverage of `conversation-sync`, `use-cached-conversation`, and
  `use-conversation-cache-effect` is **elevated priority**, not optional.
- **BORD-518** — `[realtime] Channel workspace:<id>:conversations error`
  warning may resurface; BORD-551 fixed the messages channel only. Watch
  for it as a sibling to BORD-551.
- **React #418 hydration mismatch** — last seen 2026-05-02 morning, not
  reproducible after #1003 i18n key landed. Deferred. File BORD-552 if
  it returns.

## Rollout sequence (next 7–14 days)

1. **Watch PostHog for `inbox_cache_*` events** — cohort is now 100 %.
   Specifically:
   - `inbox_cache_divergence` (any non-zero is a canary)
   - `inbox_cache_write_ms` P95 (sub-100 ms is healthy)
   - `inbox_cache_clear` with `reason=quota` (IDB eviction)
2. **Backfill BORD-512 unit tests** in a focused PR (now the only open
   gap on the merged cache surface).
3. **Start Phase 5 (BORD-514) — react-virtuoso for thread + list.**
   Linear shows In Progress but no PR exists; the ticket state is
   stale. Begin with the thread pane only — the conversation list is
   covered by Phase 6.
4. **Phase 6 (BORD-515) cached conversation list** + per-workspace
   cache controls (clear / disable from settings).
5. **Phase 7 (BORD-516) observability + rollout playbook** — graduates
   the PostHog events into a runbook, codifies the kill-switch playbook,
   and documents the cohort flip we already did.
6. **BORD-517 reframe** — still framed as "server-side hot history cache
   / read replicas". The right reframe is "Meta token-bucket + outbound
   rate-limit on the worker" (per the BORD-483 outbox-scale epic). Decide
   whether to close-as-superseded or rewrite the title.

## Conventions for editing this file

- Update the table when you open or close a phase-relevant PR.
- Use ✅ for shipped + verified, ⚠️ for shipped with issues, ⛔ for
  not started, 🚧 for in-flight.
- Don't trust Linear ticket status as ground truth. The "Reality"
  column is what's in `main`.
- Keep the rollout sequence current — it's the most useful section
  for "what should I look at next?"
