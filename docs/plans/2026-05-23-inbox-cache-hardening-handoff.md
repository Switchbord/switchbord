# Inbox Dexie Cache Hardening — Handoff (post P0 + P1 + P2-B + P2-C-1 + P2-B-followup + P2-D + P2-E)

**Date:** 2026-05-24 (third pass — autonomous PRs landed)
**Baseline:** v0.16.39
**Author:** Hermes Agent / Max Lenarciak
**Status:** Most of the inbox-cache hardening epic is now in main. Only P2-A (liveQuery), P2-C-2 (bridge dispose), and P2-C-3 (broadcast envelope) remain in the backlog. Linear epic [BORD-775](https://linear.app/gbvai/issue/BORD-775) tracks the remaining work.

---

## 1. What shipped

| PR | Commit | Phase | Scope |
|---|---|---|---|
| #1335 | `a266dc41` | P0 | Indexed watermark; transactional `sync_state`; bridge throttle; Dexie index prune |
| #1336 | `35c69a3c` | P1 | Single Dexie-owned version; singleton store; selection-effect freshness gate; focus/online forced reconcile; recovery race + sticky-promise fixes |
| #1337 | `ad62f57c` | docs | Original handoff doc |
| #1338 | `49d78dcf` | P2-C-1 | Bridge wire-up behind kill switch (default OFF); LRU on `lastDispatchAt` (cap 512) with `lru_evict` metric; static `process.env.NEXT_PUBLIC_*` access; queue-drop + dispatch PostHog events |
| #1340 | `f28ef037` | P2-B | Cache lifecycle hook (`useInboxCacheLifecycle`); clear on signed_out, user_switch, workspace_switch, INITIAL_SESSION with null user (cross-tab); module-scope generation counter consumed by `useConversationCacheEffect` to fence async work against in-flight clears |
| #1346 | `59709358` | P2-B-followup | Always-mount `InboxCacheLifecycle` (defense-in-depth); pinned attach-once invariant + symmetric null-tuple-window race test |
| #1348 | `d0995d0c` | P2-E | Integration test for the lifecycle generation race in `useConversationCacheEffect` (positive + negative control + CI-flake hardening) |
| #1350 | `24976c9e` | P2-D | `pruneForeignOwners` cross-owner cleanup + periodic re-prune for long-running tabs. Split into Effect 3 + 3b + 4 + 4b so workspace switches don't re-fire the foreign-owner scan |

(PR #1339 was closed without merging — replaced by #1340 after force-push policy block.)

All five PRs went through adversarial review by an independent subagent before merge. P1, P2-B, P2-C-1, P2-B-followup, P2-E, and P2-D reviews each surfaced HIGH bugs that were patched in follow-up commits before final landing.

§4 below lists the filed Linear epic with current status. Three backlog children remain: BORD-780 (P2-A liveQuery), BORD-781 (P2-C-2 bridge dispose), BORD-782 (P2-C-3 broadcast envelope).

---

## 2. Current architecture (post-P1)

### 2.1 Cache topology

```
apps/app/lib/inbox-cache/
├─ types.ts                       INBOX_CACHE_VERSION = 3 (single canonical version)
├─ create-store.ts                getInboxCacheStore() singleton + getInboxCacheStoreMode()
├─ dexie-store.ts                 DexieInboxCacheStore w/ recordAccess (no clear-on-bump)
├─ memory-store.ts                MemoryInboxCacheStore fallback
├─ messages.ts                    upsertMessages, getConversationMessagesFromCache,
│                                 getLatestMessageWatermark, getLatestUpdatedWatermark,
│                                 setLatestUpdatedWatermark
├─ conversations.ts               upsertConversations
├─ conversation-sync.ts           syncConversationMessages (delta + status-reconcile)
├─ operators.ts                   replaceCachedOperators, etc.
├─ prune.ts                       clearWorkspaceCache, pruneWorkspaceCache
├─ flags.ts                       NEXT_PUBLIC_INBOX_REALTIME_MODE resolution
├─ posthog.ts                     captureCacheEvent / captureCacheClearEvent
├─ serialization.ts               toJsonValue
├─ keys.ts                        scopeKey / conversationKey / messageKey
└─ use-cached-conversation.ts     React hook: per-selection cache read

apps/app/components/inbox/
├─ use-conversation-cache-effect.ts   Selection-time orchestrator (delta + reconcile +
│                                     freshness gate + focus/online forced reconcile)
├─ realtime-cache-bridge.ts           Broadcast → cache sync bridge with global throttle
└─ operator-cache-context.tsx         Per-mount operator cache provider (uses singleton)
```

### 2.2 Store interface (current)

```ts
interface InboxCacheStore {
  // Writes
  upsertConversations(...)
  upsertMessages(...)              // dedupes by clientMessageId within rw tx
  replaceOperators(scope, ...)
  upsertOperators(...)
  upsertSyncState(record)
  upsertMetadata(record)

  // Reads
  getConversationMessages(scope)   // P0: direct compound-index scan, no page-arithmetic
  getMessages(scope)
  getConversations(scope)
  getOperators(scope)
  getMessagesPage(input)
  getLatestMessageWatermark(scope) // P0: indexed reverse range scan
  getSyncStateByConversation(scope)// P0: primary-key get, not snapshot scan
  mergeSyncState(scope, partial)   // P0: transactional rw on sync_state
  getSnapshot()                    // Debug/test only — DO NOT call in hot paths

  // Lifecycle
  deleteMessages(keys) / deleteConversations(keys) / deleteSyncStates(keys)
  clearWorkspace(scope)
}
```

### 2.3 Single version constant

`INBOX_CACHE_VERSION = 3` is now the only version that matters. It's used:
- As the Dexie `version()` chain top
- As the `cache_metadata.schemaVersion` write value (pure observability)
- As the `next_schema_version` in `version_error` clear events

The old `INBOX_CACHE_DB_VERSION` and `INBOX_CACHE_SCHEMA_VERSION` constants are gone.

### 2.4 When workspace data is cleared

Pre-P1, `cache_metadata.schemaVersion !== store.schemaVersion` triggered a workspace wipe in `ensureReady`. That comparator is retired. The only paths that now clear data are:

1. **Real Dexie open failure** → `recoverFromOpenFailure` runs `db.delete()` + recreate, fires `onClearEvent` with `clear_reason: "version_error"` and optional `error_name`.
2. **Explicit `clearWorkspaceCache`** call from `prune.ts` (callers: prune scheduling, not yet wired to auth/workspace lifecycle).
3. **Explicit `pruneWorkspaceCache`** call (TTL/overflow eviction).

The recovery path has:
- A single in-flight recovery promise (`this.recoveryPromise`) that is cleared in `finally` so a later open failure triggers fresh recovery (not the sticky-promise no-op the adversarial review caught).
- `ensureReady` waits for in-flight recovery before touching `this.db`, and recovery clears all `readyGates` so stale per-scope gates can't race the new db reference.

### 2.5 Selection-time hot path (post-P1)

In `use-conversation-cache-effect.ts`, when an operator selects a conversation:

```
1. refreshConversations([id])             // envelope refresh (always)
2. getConversationMessagesFromCache       // cache read (if flags.enabled or metrics)
3. applyOptimisticMessages(cached)        // render cache hit immediately

4. getSyncStateByConversation(scope)      // probe freshness
   ├─ has lastSyncedAt AND latestMessageUpdatedAt within 5s?
   │    → captureCacheEvent("inbox_cache_selection_fresh_skip")
   │    → SKIP both sync passes
   └─ stale or partial → run sync:
        a. syncConversationMessages('delta')          → /messages?afterCreatedAt=
        b. syncConversationMessages('status-reconcile') → /messages?updatedAfter=
        c. re-read cache + applyOptimisticMessages(merged)
        d. fallback: apply network result directly if IDB re-read empty (PR #1263)

5. Shadow mode: when metrics:true but enabled:false, hash divergence check
```

Window `focus` and `online` events force a `status-reconcile` pass (single fetch) regardless of freshness, with a pre-await cancellation guard so events during a conversation switch don't issue wasted fetches for the previous conversation.

### 2.6 Realtime bridge throttle

`bridgeRealtimeBroadcastsToCache` accepts:
- `debounceMs` (default 250) — per-conversation dedupe within a window
- `maxConcurrent` (default 4) — global cap on in-flight syncs
- `maxQueue` (default 64) — FIFO queue depth; events past this are silently dropped (re-acquired on the next broadcast via watermark-driven recovery)
- `syncImpl` — test seam

The bridge is implemented and exported. **It is NOT yet wired into `inbox-workspace.tsx`** — that wiring is part of P2.

---

## 3. P2 — outstanding work

P2-B and P2-C-1 are shipped. P2-A (Dexie liveQuery) is deferred — too large/risky for autonomous execution; needs a written plan first.

### 3.1 P2-A: Dexie liveQuery in the thread pane (NOT STARTED)

**Why it matters:** Today `localConversations` in `inbox-workspace.tsx` holds the full message list per conversation in React state. The cache is canonical for storage but advisory for the renderer, which is why every cache write goes through a re-read + `applyOptimisticMessages` dance. PR #1263 patched around the symptom (silent IDB re-read failure leaving threads at 1 SSR preview bubble). The root cause is the duplicated state.

**Goal:** thread pane subscribes to Dexie `liveQuery` for the selected conversation's messages. `localConversations` shrinks to envelope-only (id, last message preview, unread, assignee, tags, lastMessageAt). React re-renders only when Dexie's mutation observer fires for the active conversation. Sidebar list re-renders only when the envelope projection mutates.

**Files in scope:**
- `apps/app/lib/inbox-cache/use-cached-conversation.ts` — switch from one-shot `getConversationMessages` to `liveQuery(() => store.getConversationMessages(scope))`. Memory-store implementation needs a `subscribe` API or a polyfill.
- `apps/app/components/inbox/use-conversation-cache-effect.ts` — drop the re-read-after-write dance; the renderer subscribes to Dexie directly.
- `apps/app/components/inbox-workspace.tsx` — shrink `localConversations` to envelope shape; remove `applyOptimisticMessages` (or limit it to optimistic-send-only).
- `apps/app/lib/inbox-cache/memory-store.ts` — add a `subscribe(scope, callback)` interface so non-Dexie tests work.

**Risk areas:**
- Optimistic sends: today the optimistic message lands in React state instantly. With liveQuery, it has to land in Dexie first (sub-ms) before the renderer sees it. Need to confirm Dexie write latency on a 200-message thread isn't visibly slower than React state updates. If it is, keep a thin optimistic-send projection in state and merge.
- The shadow-mode divergence harness assumes cache and React state are separate snapshots. With liveQuery they're the same; divergence checks become trivially equal and the metric becomes useless. Either retire the harness or have it compare cache against the network (which is what divergence actually measures today, just via a clumsy path).
- The thread pane scroll position restoration is tied to React render boundaries. Need to verify scroll restoration works when re-renders are driven by Dexie subscriptions instead of React state changes.

**Effort:** 1-2 weeks careful refactor + visual QA in `dogfood`.

**Acceptance criteria:**
1. `useCachedConversation` uses `liveQuery` (or equivalent observer pattern) for messages.
2. `localConversations.messages` is dropped or reduced to envelope-only.
3. `applyOptimisticMessages` is removed or scoped to optimistic-send only.
4. Heap reduction measurable in DevTools (workspace with 100+ threads).
5. Thread pane re-renders only when its own conversation's messages mutate (verified via React Profiler).
6. Sidebar re-renders only when envelope state changes.
7. Tests: thread pane re-renders on synthetic Dexie mutation; envelope-only state stays in sync via realtime broadcasts.

---

### 3.2 P2-B: Cache lifecycle hook on auth / workspace change (SHIPPED in #1340)

Cleared the data-sovereignty hole where signing in as a different user on the same browser tab inherited the previous operator's threads under their `cacheOwnerId`.

**What landed:**
- `apps/app/lib/inbox-cache/use-cache-lifecycle.ts` — hook subscribed to Supabase `onAuthStateChange`, tracks resolved `(userId, workspaceId)` tuple.
- `apps/app/components/inbox-cache-lifecycle.tsx` — client mount in `AppShell` next to `UserIdentify`.
- Transition matrix: `SIGNED_OUT` and any null-user event → clear with `reason: signed_out`; `SIGNED_IN` with new userId → clear previous with `reason: user_switch`; workspace prop change within same user → clear previous workspace with `reason: workspace_switch`; same-user refresh → no-op.
- Module-scope `moduleGeneration` counter (`getInboxCacheLifecycleGeneration()`) bumped on every clear and consumed by `useConversationCacheEffect.isCurrent()` so in-flight async work bails before writing post-clear state.
- `clearWorkspaceCache` now emits `inbox_cache_clear` with the propagated `clear_reason`.
- Cold-mount best-effort prune (30-day TTL / 250 conversations / 500 messages per conversation).

**Why it matters:** `clearWorkspaceCache` exists but no code calls it on auth state change. Sign in as a different operator on the same browser → previous operator's cached threads remain in IDB under their `cacheOwnerId`. This is a data-sovereignty story (part of the Switchbord pitch).

**Files in scope:**
- New `apps/app/lib/inbox-cache/use-cache-lifecycle.ts` hook.
- Wire into the operator app shell layout (likely `apps/app/app/(app)/layout.tsx` or wherever the auth context is rooted).
- Maybe add a `prune` pass on app start using `pruneWorkspaceCache` with default TTLs.

**Implementation:**
1. Subscribe to Supabase auth state changes (`onAuthStateChange`).
2. On `SIGNED_OUT`: call `clearWorkspaceCache({ workspaceId, cacheOwnerId })` for the previous identity.
3. On `SIGNED_IN` for a different user: clear previous, leave new untouched (workspace clear only fires for the OLD scope).
4. On `workspace_change` event (this exists already in inbox-workspace.tsx): clear previous workspace's cache for current operator, leave new untouched.
5. On app mount (cold): optionally call `pruneWorkspaceCache` with `maxAgeMs: 30 days`, `maxConversations: 250`, `maxMessagesPerConversation: 500`.

**Risk areas:**
- Calling clear during an active selection effect could race the freshness probe. Use a lifecycle generation counter so in-flight selection callbacks know they were invalidated.
- A user with stable identity who simply refreshes the page must NOT trigger a clear — only identity transitions do.

**Effort:** 2-3 days.

**Acceptance criteria:**
1. `useInboxCacheLifecycle` (or equivalent) wired at the operator-app shell level.
2. On logout: full clear for the previous `(workspaceId, cacheOwnerId)`.
3. On user switch: clear previous; prime new on next selection.
4. On workspace switch within same user: clear previous workspace; new workspace fresh.
5. Tests: simulate auth state changes; assert `clearWorkspaceCache` was called with the right scope and ONLY then; assert refresh-only (no identity change) does NOT call clear.

---

### 3.3 P2-C-1: Bridge wire-up + LRU + observability (SHIPPED in #1338)

Wired `bridgeRealtimeBroadcastsToCache` into `inbox-workspace.tsx` behind a default-OFF kill switch.

**What landed:**
- `NEXT_PUBLIC_INBOX_BRIDGE_ENABLED` env var (defaults OFF). All `process.env.NEXT_PUBLIC_*` reads switched to static literal access so Next.js inlines them at build time.
- LRU cap of 512 on `lastDispatchAt` with delete-then-insert recency semantics.
- Three PostHog metric kinds via `onMetric`: `queue_drop` (with `queueDepth`, `inFlight`), `dispatch` (with `latencyMs`), `lru_evict` (with `mapSize`). Host-side capture via typed helpers in `posthog.ts`.

### 3.4 P2-C-2: Bridge teardown + payload-direct apply (NOT STARTED — follow-up)

Deferred findings from the P2-C-1 adversarial review:

**3.4.1 Bridge dispose path.** `realtimeCacheBridgeRef.current = null` on cleanup does NOT drain in-flight syncs. On workspace switch or operator change, the OLD bridge's in-flight `syncImpl` calls continue and may write under stale `(workspaceId, cacheOwnerId)` to the singleton store. Fix: expose `dispose()` (or `AbortSignal`) that drains pending and threads abort into `fetchImpl`.

**3.4.2 Bridge/channel effect coupling.** The bridge effect (`[workspaceId, currentOperator?.id]`) and the channel-subscription effect re-run independently. On rapid workspace switching there's a window where the bridge ref is null while the channel still fires events → first event after switch is silently dropped. Fix: memoize the bridge as a `useMemo` keyed on `(workspaceId, operatorId)` so it's stable at render time before the subscribing effect runs.

**3.4.3 Dispatch metric measures sync time, not e2e.** `latencyMs` is captured inside `start()`, which only runs after the semaphore admits. Events queued in `pending` show 0ms queue wait. Fix: capture `enqueuedAt` at the top of the bridge invocation; include `queueWaitMs` + `syncMs` (or combined `e2eMs`) in the dispatch metric.

**3.4.4 No outcome field on dispatch.** Success and error paths emit structurally identical dispatch metrics. Failure rate is invisible in PostHog. Fix: add `outcome: "ok" | "error"` to the dispatch metric kind.

### 3.5 P2-C-3: Broadcast envelope ships affected rows (NOT STARTED — Stage 2)

The original Stage 2 of P2-C: change the broadcast envelope shape to ship `{ conversationId, messageId?, message?: MessageRecord, conversation?: ConversationRecord }` and have the bridge apply payloads directly via `upsertMessage` / `upsertConversation` instead of triggering a fetch.

**Files in scope:**
- `apps/app/components/inbox/realtime-cache-bridge.ts` — change `runSync` to accept and apply broadcast payloads directly. Keep `syncConversationMessages` as fallback when payload missing.
- Server-side broadcast producer (in `@repo/realtime` or wherever consumers fire from) — agree on envelope schema before this PR locks it in.
- `payload_present: boolean` field on the dispatch metric (already hinted in `posthog.ts`).

**Risk:** the LRU + queue throttle is currently the only debounce. Payload-direct apply changes write timing; revisit `dispatchToCacheBridge` ordering against the selection effect's delta sync (transactional `upsertMessages` handles dedupe, but the renderer order matters once P2-A's liveQuery is in place).

**Effort:** 1-2 weeks once envelope schema is agreed.

**Why it matters:** The bridge is plumbed but not wired. When wired with the current design, every broadcast triggers `syncConversationMessages('both')` — two HTTP requests per event. Worse: the P0 throttle drops events past `maxQueue` silently; under sustained load this can leave conversations stale until a manual reconcile.

**Files in scope:**
- `apps/app/components/inbox/realtime-cache-bridge.ts` — change `runSync` to accept a broadcast envelope payload and apply it directly via `upsertMessage` / `upsertConversation`. Keep `syncConversationMessages` as a fallback for events that arrive without a full payload.
- `apps/app/lib/inbox-cache/posthog.ts` — add events for `inbox_cache_bridge_queue_drop` (with `queue_depth`, `in_flight`) and `inbox_cache_bridge_dispatch` (with `latency_ms`, `payload_present`).
- LRU on `lastDispatchAt`: cap to ~512 conversations, evict oldest. Use a simple `Map` insertion-order trick or a tiny LRU helper.
- Server side: agree on a broadcast envelope shape. Today broadcasts ship `{ conversationId, messageId? }`. Future shape: `{ conversationId, messageId?, message?: MessageRecord, conversation?: ConversationRecord }`. The producer is in `@repo/realtime` or wherever `bridgeRealtimeBroadcastsToCache` consumers fire from — track it down before changing the schema.
- Wire `bridgeRealtimeBroadcastsToCache` into `inbox-workspace.tsx` behind the existing `NEXT_PUBLIC_INBOX_REALTIME_MODE` flag. Wiring point exists at the same place where realtime channels are set up.

**Risk areas:**
- Two-stage rollout: ship the bridge wire-up FIRST with the current "refetch-on-event" behavior (no payload). Confirm telemetry shows reasonable concurrency + no queue-drop spam. THEN flip to payload-direct apply in a follow-up PR. Don't combine the two changes — debugging will be hell.
- LRU cap on `lastDispatchAt` is unobservable today. Add a PostHog counter for evictions so we know if 512 is the right cap.
- Race between "broadcast payload arrives" and "operator opens that conversation": payload-direct upsert + selection effect's delta sync are both writing. The transactional `upsertMessages` handles dedupe, but order matters for the renderer if we land on P2-A's liveQuery (the live observer fires once for each write). Confirm visual smoothness.

**Effort:** 1 week for wire-up + observability; another 1-2 weeks for payload-direct apply + server-side envelope schema change.

**Acceptance criteria:**
1. Bridge wired into `inbox-workspace.tsx` behind a kill switch.
2. PostHog events for queue-drop + dispatch, with payload presence indicator.
3. LRU on `lastDispatchAt` (cap configurable, default 512).
4. (Follow-up PR) Broadcast envelope ships affected rows; bridge applies directly without an extra fetch.
5. Tests: broadcast envelope applied without extra fetch; queue-drop emits PostHog event with correct shape; LRU eviction emits counter.

### 3.6 P2-B-followup: Always-mount InboxCacheLifecycle (SHIPPED in #1346)

Defense-in-depth: dropped the `authState.userId ?` conditional around `<InboxCacheLifecycle>` in `AppShell`. The hook now mounts unconditionally so the Supabase auth listener is attached for the full AppShell lifetime. The hook tolerates a null tuple — prop-driven effects bail before doing anything; Effect 2 attaches the listener as intended. Hardens against future `signOut()` ordering refactors that could leave the listener detached when SIGNED_OUT fires.

**Tests:** pinned "attach exactly once at mount" invariant via the `listeners` array; added symmetric null-tuple-window race test confirming SIGNED_OUT before any truthy tuple is a no-op.

### 3.7 P2-E: Integration test for the lifecycle generation race (SHIPPED in #1348)

Closed the test-coverage gap surfaced by the P2-B adversarial review. Two integration tests in `use-conversation-cache-effect.test.ts`:

- **Positive case:** slow network sync mid-flight → generation bump → post-await `applyOptimisticMessages` is NOT called with the stale-scope result.
- **Negative control:** stable generation → post-sync apply DOES fire.

Mutation-verified by the adversarial review (removing the fence makes the positive case fail; disabling the post-sync apply makes the negative control fail).

**Boundary documented in test comments:** the test only covers the renderer fence (`applyOptimisticMessages`). The deeper race where `syncConversationMessages` writes to the store BEFORE the post-await `isCurrent()` check fires is separate — covered indirectly by P2-D's cross-owner cleanup and P2-C-2's bridge dispose work.

### 3.8 P2-D: Cross-owner residue cleanup + long-session re-prune (SHIPPED in #1350)

Two prune-coverage gaps closed:

- **Gap A (data-sovereignty):** new store method `pruneForeignOwners({ keepCacheOwnerId })` transactionally deletes every row across all 5 tables whose `cacheOwnerId` differs from the active operator. Used by the lifecycle hook on cold mount.
- **Gap B (long sessions):** new Effect 4 + 4b schedule periodic re-prune every `periodicPruneIntervalMs` (default 1 hour). The own-scope and foreign-owner intervals are independent — workspace switches no longer redundantly re-fire the O(N) foreign-owner scan (adversarial review HIGH-3 fix).

**Implementation choice:** `toCollection().filter().delete()` rather than `where("cacheOwnerId").notEqual(...)` because the v3 schema only has compound indexes leading with `cacheOwnerId` and `.notEqual` requires a standalone index. The v2→v3 stores-only upgrade pattern would allow adding one without a workspace wipe, but the savings vs filter scan are negligible at the rare-cleanup cadence. Production tables stay bounded by `pruneWorkspaceCache` caps.

**New `clear_reason: "foreign_owner_residue"`** emitted only when rows are actually deleted; `workspace_id` is empty string because the operation spans all workspaces.

---

## 4. Linear epic (filed)

Filed on 2026-05-24 as **BORD-775 — Inbox Dexie cache hardening (P0 / P1 / P2)** on team BORD. Priority High, state In Progress. URL: <https://linear.app/gbvai/issue/BORD-775>.

### Children

| Ticket | Title | State | Priority |
|---|---|---|---|
| [BORD-776](https://linear.app/gbvai/issue/BORD-776) | Inbox cache P0 hardening (shipped) | Done | 2 |
| [BORD-777](https://linear.app/gbvai/issue/BORD-777) | Inbox cache P1 hardening (shipped) | Done | 2 |
| [BORD-778](https://linear.app/gbvai/issue/BORD-778) | Inbox cache P2-B: lifecycle hook on auth/workspace change (shipped) | Done | 3 |
| [BORD-779](https://linear.app/gbvai/issue/BORD-779) | Inbox cache P2-C-1: bridge wire-up + LRU + observability (shipped) | Done | 3 |
| [BORD-780](https://linear.app/gbvai/issue/BORD-780) | **Inbox cache P2-A: Dexie liveQuery in the thread pane** | Backlog | 3 |
| [BORD-781](https://linear.app/gbvai/issue/BORD-781) | **Inbox cache P2-C-2: bridge dispose path + effect coupling + latency split + outcome field** | Backlog | 3 |
| [BORD-782](https://linear.app/gbvai/issue/BORD-782) | Inbox cache P2-C-3: broadcast envelope payload-direct apply (Stage 2) | Backlog | 4 |
| [BORD-783](https://linear.app/gbvai/issue/BORD-783) | Inbox cache P2-D: cross-owner residue cleanup + long-session re-prune | Done | 3 |
| [BORD-784](https://linear.app/gbvai/issue/BORD-784) | Inbox cache P2-E: integration test for the lifecycle race | Done | 4 |
| [BORD-785](https://linear.app/gbvai/issue/BORD-785) | Inbox cache P2-B-followup: always-mount InboxCacheLifecycle (defensive) | Done | 4 |

**7 of 10 children Done.** Three remaining (BORD-780, BORD-781, BORD-782) are explicit follow-up tickets — too large or too cross-team for autonomous slicing in this session.

The epic was adversarially-reviewed before filing — review notes and the filing script live at `~/.hermes/profiles/sb2/work/inbox-cache-linear-filing/` for reference (priority bumps to P2-A/P2-C-2/P2-D from p=4 to p=3, AC sharpening on P2-A heap threshold, plus two scope additions found during review: P2-B-followup defensive-mount and P2-D Part B long-session re-prune).

**Note:** Linear does NOT auto-update parent state from child rollups. When all backlog children land, flip BORD-775 manually.

---

## 5. Operational state and known quirks

### 5.1 Versions / constants

| Surface | Value | Notes |
|---|---|---|
| `INBOX_CACHE_VERSION` | `3` | Single source of truth. Lives in `types.ts`. |
| `INBOX_CACHE_DB_NAME` | `"switchbord-inbox-cache"` | Per-tab, per-browser. |
| Dexie store declarations | v1, v2, v3 | All three retained so users upgrading from older bundles still migrate cleanly. v3 is the active version. |
| Selection freshness window | `5000` ms | `SELECTION_FRESHNESS_MS` in `use-conversation-cache-effect.ts`. |
| Bridge debounce | `250` ms per-conversation | `DEFAULT_DEBOUNCE_MS` in `realtime-cache-bridge.ts`. |
| Bridge concurrency cap | `4` | `DEFAULT_MAX_CONCURRENT`. |
| Bridge queue cap | `64` | `DEFAULT_MAX_QUEUE`. Drops silently past this. |
| Divergence throttle | `60_000` ms | `DIVERGENCE_THROTTLE_MS` in `use-conversation-cache-effect.ts`. |
| Default page size | `200` messages | `DEFAULT_MESSAGE_LIMIT` in `conversation-sync.ts` and `MAX_MESSAGE_LIMIT` server-side. |
| Realtime mode env | `NEXT_PUBLIC_INBOX_REALTIME_MODE` | Values: `broadcast` (no cache), `cache` (Dexie on, default), `full` (placeholder). |

### 5.2 Cache freshness gate truth table

| `lastSyncedAt` present | `latestMessageUpdatedAt` present | `ageMs < 5000` | Action |
|---|---|---|---|
| no | * | * | run both passes |
| yes | no | * | run both passes |
| yes | yes | no | run both passes |
| yes | yes | yes | **skip both passes**, emit `inbox_cache_selection_fresh_skip` |

Cache-only seeds (which `upsertMessages` writes as a side effect) only populate `latestMessageCreatedAt` + `latestMessageId`, not `latestMessageUpdatedAt`. They cannot trip the gate. The reconcile cursor is the right signal because it only advances after the server confirms we're up to date.

### 5.3 PostHog events emitted

| Event | When | Properties |
|---|---|---|
| `inbox_cache_hit` | Cache read returned ≥ 1 row | `workspace_id`, `message_count_bucket`, `cache_lookup_ms` |
| `inbox_cache_miss` | Cache read returned 0 rows | `workspace_id` |
| `inbox_cache_write_ms` | After successful upsert | `workspace_id`, `duration_ms`, `message_count_bucket` |
| `inbox_cache_clear` | Any clear (currently only `version_error` fires in practice) | `workspace_id`, `cache_owner_id_hash`, `clear_reason`, `previous_schema_version`, `next_schema_version`, optional `error_name` |
| `inbox_cache_divergence` | Shadow-mode hash mismatch (metrics on, enabled off) | `workspace_id`, `cached_hash`, `network_hash`, `cached_count`, `network_count` |
| `inbox_cache_selection_fresh_skip` | Selection effect skipped sync due to freshness gate | `workspace_id`, `age_ms` |
| `inbox_thread_cache_read_empty_after_write` | PR #1263 fallback path: IDB re-read returned empty after delta write | `workspace_id`, `message_count_bucket` |
| `inbox_thread_direct_network_apply` | Cache disabled — direct network apply | `workspace_id`, `reason`, `message_count_bucket` |

### 5.4 Known limitations after P0 + P1

1. **Bridge not wired into the workspace** — P2-C. The module exists and tests pass, but `inbox-workspace.tsx` doesn't construct it yet.
2. **No auth/workspace lifecycle clear** — P2-B. Cross-operator residue in IDB on shared browsers.
3. **Renderer holds duplicate state** — P2-A. ~75 MB heap savings on the table for an active workspace.
4. **Recovery path lightly tested** — `fake-indexeddb` doesn't surface `VersionError` the way real Chromium does, so the recovery test takes the "lenient" branch (asserts the wiring is intact but the actual delete+recreate path is exercised only in a browser).
5. **`lastDispatchAt` unbounded** — fine while the bridge isn't wired; must add LRU before P2-C ships.

---

## 6. Files / commits / tests reference

### 6.1 Files changed across P0 + P1

```
apps/app/lib/inbox-cache/types.ts                 (consts, store interface)
apps/app/lib/inbox-cache/dexie-store.ts           (recordAccess, recoverFromOpenFailure, v3 prune)
apps/app/lib/inbox-cache/dexie-store.test.ts      (recovery, freshness, watermark, race tests)
apps/app/lib/inbox-cache/memory-store.ts          (getLatestMessageWatermark, mergeSyncState, getSyncStateByConversation)
apps/app/lib/inbox-cache/create-store.ts          (getInboxCacheStore singleton, mode helper, resetForTests)
apps/app/lib/inbox-cache/messages.ts              (delegate watermark to store, drop snapshot scan)
apps/app/lib/inbox-cache/conversations.ts         (migrated to getInboxCacheStore)
apps/app/lib/inbox-cache/use-cached-conversation.ts (migrated to getInboxCacheStore)
apps/app/lib/inbox-cache/use-cached-conversation.test.ts (mock now covers both names)
apps/app/lib/inbox-cache/prune.ts                 (migrated; uses INBOX_CACHE_VERSION)
apps/app/lib/inbox-cache/posthog.ts               (inbox_cache_selection_fresh_skip event name)
apps/app/lib/inbox-cache/index.ts                 (barrel exports)
apps/app/lib/inbox-cache/singleton.test.ts        (new: singleton resolver tests)
apps/app/components/inbox/realtime-cache-bridge.ts (throttle + queue + syncImpl seam)
apps/app/components/inbox/realtime-cache-bridge.test.ts (throttle + queue tests)
apps/app/components/inbox/use-conversation-cache-effect.ts (freshness gate, focus/online listeners, forceReconcile pre-await guard)
apps/app/components/inbox/use-conversation-cache-effect.test.ts (freshness + focus tests)
apps/app/components/inbox/operator-cache-context.tsx (migrated to getInboxCacheStore)
apps/app/components/inbox/operator-cache-context.test.tsx (mock updated)
apps/app/components/inbox-workspace.tsx           (migrated to getInboxCacheStore)
```

### 6.2 Test counts

| State | Test count |
|---|---|
| Pre-P0 baseline | 795 passed / 1 skipped |
| After P0 (#1335) | 803 passed / 1 skipped (+8 new) |
| After P1 (#1336) | 810 passed / 1 skipped (+5 net new vs P0; 2 schema-bump tests removed/replaced) |

### 6.3 Commits

```
35c69a3c  chore(inbox-cache): P1 hardening — unified version, singleton store, selection freshness gate (BORD-512/513) (#1336)
a266dc41  chore(inbox-cache): P0 hardening — indexed watermark, transactional sync_state, bridge throttle, index prune (BORD-512/513) (#1335)
```

Within #1336, three commits squashed:
- `66a4bd97` — initial P1 implementation
- `6b89e63f` — adversarial review fixes (recoveryPromise stickiness, cross-scope race, forceReconcile dead-code, prune.ts schemaVersion literal, error_name in payload, real recovery tests)
- (merge commit) `35c69a3c`

---

## 7. Pickup checklist for the next agent

When resuming this work:

1. Read this file first.
2. Check `git log --oneline apps/app/lib/inbox-cache apps/app/components/inbox` for any drift since 2026-05-23.
3. The Linear epic is filed as **BORD-775** (§4 lists all 10 children with priorities and links).
4. If picking up P2:
   - Decide on order. P2-B (lifecycle clear) is the smallest and lowest-risk — ship first.
   - P2-C (bridge wire-up) needs server-side coordination on the broadcast envelope shape. Talk to whoever owns `@repo/realtime` before locking the schema.
   - P2-A (liveQuery) is the highest-leverage but riskiest. Write a plan in `docs/plans/` before starting.
5. Worktree pattern: `git worktree add -b chore/<task-slug> /root/sb2-<task-slug> origin/main`. Git identity in worktree: `Max Lenarciak <max@lenarciak.net>`.
6. Always run the local gates before commit: `pnpm --filter app typecheck`, `pnpm --filter app test --run`, `pnpm lint`, `pnpm release:hygiene`. Format with `pnpm format` if biome flags drift.
7. Adversarial review subagent should review every non-trivial PR before merge. The P1 review caught two HIGH bugs that local tests missed (fake-indexeddb leniency).

---

## 8. References

- **Original code-trace review:** see commit history starting `a266dc41`; the PR body of #1335 captures the five P0 issues.
- **Prior plan doc:** `docs/plans/2026-05-13-inbox-perf-and-message-load-hardening.md` (covers virtualization, monolith re-render surface, and the PR #1263 message-load regression fix that preceded this work).
- **PR #1263:** the message-load regression fix that established the "re-read after write fallback to network result" pattern that the freshness gate now sits alongside.
- **BORD-512 / BORD-513:** the original Linear tickets that scoped the BORD-512 cache layer and BORD-513 status-reconcile cursor. Both shipped in earlier waves; this hardening series cleans up the operational debt they left behind.
