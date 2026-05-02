# Inbox offline-first roadmap (Dexie-based) — May 2026

Date: 2026-05-02
Status: Active. Supersedes the hand-rolled IndexedDB direction in PR #921.
Owner scope: Inbox performance, offline-tolerance, multi-tab consistency.
Linear epic: BORD-508
Linear follow-up: BORD-523 (Dexie adapter swap, lands first)

## Decision

The Switchbord operator inbox uses **Dexie.js** as the local persistence layer
for conversations, messages, sync watermarks, and cache metadata. The
hand-rolled `IndexedDBInboxCacheStore` shipped in PR #921 is replaced by
`DexieInboxCacheStore` in BORD-523 and removed in the same PR. No other path
to IndexedDB exists in the app.

This decision is final for the BORD-508 epic. It is reasserted here because
PR #921 diverged from the original Phase 0 choice (see the Phase 0 doc at
`planning/design/2026-05-01-inbox-local-cache-architecture.md` lines 169–187,
quoted in `planning/design/2026-05-01-inbox-local-cache-dexie-followup.md`)
and shipped a hand-rolled adapter instead. Until the Dexie swap lands, none
of the downstream phases (Phase 3+) should be started.

## Why Dexie, not bare IndexedDB

| Concern | Bare IndexedDB | Dexie |
| ------- | -------------- | ----- |
| Compound primary keys (`[a+b+c]`) | Manual key strings + JS-side filtering | Native `&[a+b+c]` declaration; database enforces uniqueness |
| Range scans on compound indexes | Open `IDBCursor`, walk, filter | `where("[a+b+c+d+e]").between(lo, hi).limit(N)` |
| Transactions across multiple stores | Manual `IDBTransaction` setup, mode juggling | `db.transaction("rw", [tables], async () => {...})` |
| Schema migrations | Manual `onupgradeneeded` + version diff | `db.version(N).stores({...}).upgrade(tx => ...)` |
| `bulkPut`, `bulkGet`, `bulkDelete` | Per-row `.put` loops | First-class methods, batched at IDB layer |
| TypeScript ergonomics | Generics over raw `IDBRequest` | `Table<TRecord, TKey>` typed tables |
| Bundle cost | 0 KB | ~25–30 KB gzipped on the inbox route only (lazy-imported) |
| Audit cost when reviewing diffs | High — index correctness is invisible | Low — schema declared in one place |

The hand-rolled approach in `apps/app/lib/inbox-cache/idb-store.ts` already
shows the cost of bare IndexedDB:

- Single-field secondary indexes only. Every multi-attribute query forces
  `getAll().filter()` in JS, which defeats the point of having an index.
- Hard-coded `DB_VERSION = 1` with no upgrade callback and no relationship
  to `INBOX_CACHE_SCHEMA_VERSION`. Future field additions silently mix
  shapes on disk.
- `clientMessageId` reconciliation (`upsertMessages`, lines 46–72) reads
  the index, deletes matches, then puts the new row across multiple
  IDB requests with no transactional bracket. Racy across concurrent
  sends.
- No range-scan reader. The existing `getConversationMessages` materializes
  every row for the conversation, then `sortMessages` does an O(N log N)
  JS sort with `localeCompare`. With long threads, this is slower than
  the network round-trip we are trying to skip.

Dexie is not magic — it is just IndexedDB with the correct ergonomics for
our access patterns. The 25–30 KB bundle cost is an acceptable trade for
removing all of the above failure modes from review surface.

## Architectural goals (offline-first, not just offline-tolerant)

The cache must let an operator:

1. Re-open the inbox on a flaky connection and see the last known
   conversation list and selected thread instantly, with no spinner that
   blocks first paint.
2. Switch conversations without a network round-trip, when the target
   conversation is already in cache.
3. Receive realtime broadcasts and see the new message immediately, even
   if the broadcast carries no payload (we read the message from the
   cache after the delta-sync API fills it in).
4. Send a message and see optimistic state immediately, with the cache
   layer handling the transition from `local-*` id to canonical id.
5. Lose a tab/process and resume on a new tab with state that matches
   the server within one delta-sync round-trip, not from cold.

We do **not** target:

- Outbound queueing across hard offline (no service worker; messages
  composed offline still require the existing optimistic-send queue
  to flush when the network returns).
- Browser-side encryption claims. The operator already holds Supabase
  credentials in same-origin storage; client-side crypto is theatre.
- Persisting media blobs. Those stay as URL references; the browser's
  HTTP cache handles the body.

## Phase plan (revised, Dexie-rooted)

Each phase is a separate PR. No phase begins until the previous phase has
landed in `main` and has a green Vercel preview.

### Phase 0 — Architecture decisions and metrics baseline (BORD-509)

Status: **DONE** (PR #917 docs).

### Phase 1 — Cache primitives and Dexie schema (BORD-510, BORD-523)

PR #921 shipped the public `InboxCacheStore` interface, the in-memory store,
the prune/clear flows, and the test suite. It also shipped a hand-rolled
`IndexedDBInboxCacheStore` that we are now removing.

BORD-523 (this roadmap's first execution slice) replaces it with
`DexieInboxCacheStore` and a `getMessagesPage` range-scan reader. After
BORD-523 lands:

- `apps/app/lib/inbox-cache/dexie-store.ts` is the only IDB-backed
  implementation.
- `apps/app/lib/inbox-cache/idb-store.ts` is deleted.
- Schema bumps wipe the per-`(cacheOwnerId, workspaceId)` scope cleanly
  and emit a PostHog `inbox_cache_clear` event.
- Existing primitives in `conversations.ts`, `messages.ts`, `prune.ts` are
  unchanged in signature; only the underlying store changes.

Detailed spec: `planning/design/2026-05-01-inbox-local-cache-dexie-followup.md`.

Acceptance: full BORD-523 acceptance checklist in that doc. No production
behavior change; flag `inboxLocalCacheEnabled` remains off.

### Phase 2 — Server delta sync API (BORD-511)

Status: **DONE** (PR #919). Endpoint:

  `GET /api/inbox/conversations/:id/messages?afterCreatedAt&afterId&limit`
  `GET /api/inbox/conversations/:id/messages?beforeCreatedAt&beforeId&limit`

Known gap: the API does not yet support `&updatedAfter=` for status-only
mutations (sent → delivered → read → failed). This will bite Phase 4. The
fix is described in Phase 4 below; we do **not** retrofit it now.

### Phase 3 — Cached-first selected conversation read (BORD-512)

Goal: when the operator clicks a conversation, render from Dexie within
~1 ms, then fire the delta sync API in the background and reconcile.

Implementation outline (one PR):

1. New hook `useCachedConversation(conversationId)` in
   `apps/app/lib/inbox-cache/use-cached-conversation.ts`. Reads from
   Dexie via `getConversationMessages` + `getConversation`, returns
   a stable `Conversation` object (or `undefined` on cache miss).
2. `InboxWorkspace` selection-change effect:
   - Read cache synchronously into an `optimisticConversation` state.
   - Kick off `fetchConversationDelta` via the new delta API, using
     the `lastSyncedAt` watermark from the `sync_state` table.
   - On success, write to Dexie via `upsertConversations` +
     `upsertMessages` inside one Dexie `rw` transaction, then update
     the React state via the canonical conversation reducer.
3. Shadow-mode harness (per Phase 0 doc): when
   `inboxLocalCacheMetricsEnabled=true` AND `inboxLocalCacheEnabled=false`,
   compute both the cached and network paths, hash the message arrays,
   and emit a PostHog event on divergence. This lets us bake the cache
   in production without serving from it.
4. Kill switch wiring: `inboxLocalCacheEnabled` flag gates the cached
   path. Default off until shadow-mode shows zero divergence over a
   week.

Cache-miss policy: serve the network result, write to cache, render. No
spinner is shown if the cached path returned a result; otherwise show
the existing skeleton.

API contract additions: none. Phase 3 only consumes the Phase 2 endpoint
and the existing `GET /api/inbox/conversations` list payload (now slim
post-BORD-521).

### Phase 4 — Realtime → cache reconciliation (BORD-513)

Goal: every Supabase broadcast event lands in Dexie before the renderer
re-reads, so React state is always consistent with on-disk cache.

This is the unforgiving phase. The cost of being wrong = an operator
silently misses an inbound message. We keep the existing aggregate-event
debounced top-page refresh as a safety net throughout.

Required API contract addition:

- Extend `GET /api/inbox/conversations/:id/messages` with
  `&updatedAfter=<iso>&updatedAfterId=<uuid>`. Returns rows with
  `updated_at > <iso>` OR (`updated_at = <iso>` AND `id > <uuid>`).
  This covers status mutations on existing rows. Without this, status
  updates (sent → delivered → read) are invisible to a cache that
  already saw the row at insert time.
- DB schema: add `messages.updated_at` if missing (check generated
  types — current `Row<"messages">` does include `updated_at` if the
  table was created with the standard timestamps; verify before
  filing the migration).

Reconciliation algorithm (per inbound broadcast):

1. Broadcast arrives with payload `{conversation_id, message_id?}`.
2. If `message_id` is present, run `GET /messages?ids=<id>` (new
   convenience endpoint, also useful for popup notifications), write
   to Dexie via `upsertMessages` inside an `rw` transaction.
3. If `message_id` is absent (e.g. aggregate webhook event), run
   `GET /messages?afterCreatedAt&afterId&updatedAfter&updatedAfterId`
   using the cached watermark, write the result.
4. After write, dispatch a React state update from a single
   "cache-changed" channel that derives the visible conversation
   from Dexie.

State shape: React state holds a `Map<conversationId, Conversation>`
(BORD-522 already landed this) plus a `selectedConversationId`. The
reducer reads the cache after every broadcast, not the network.

### Phase 5 — Virtualized message history with infinite older-page scroll (BORD-514)

Goal: open a 5 000-message thread without rendering 5 000 DOM nodes;
scroll up to fetch older pages from the cache or the API.

Implementation outline:

1. `react-virtuoso` for the message thread (cap render to 200 messages
   plus 10 above/below the fold).
2. Older-page reader: `getMessagesPage({ ..., before: cursor, limit: 50 })`
   on Dexie; on cache miss, fall back to
   `GET /messages?beforeCreatedAt&beforeId&limit=50`, write to cache,
   re-read.
3. `react-virtuoso`'s `firstItemIndex` supports prepending without
   layout thrash. Use it.
4. Conversation list virtualization: nice-to-have at 250 conversations,
   required at 1 000+. Defer until usage profile demands it; BORD-522's
   Map-based state already eliminated the re-render cost.

### Phase 6 — Cached conversation list and per-workspace cache controls (BORD-515)

Goal: render the conversation list from Dexie on cold open, hydrate from
the network in the background.

Implementation outline:

1. SSR continues to fetch the slim conversation list (BORD-521 already
   reduced this from ~12 500 message rows to ~250). Phase 6 does not
   change SSR.
2. Client-side, on mount, read conversations from Dexie via
   `getConversations(scope)` ordered by
   `[cacheOwnerId+workspaceId+lastMessageAt]` DESC, render immediately,
   then merge the SSR payload as the canonical update.
3. Settings UI: per-workspace "clear local cache" button. Calls
   `clearWorkspace({ cacheOwnerId, workspaceId })` and emits
   `inbox_cache_clear` with `clear_reason="manual"`.
4. Quota guard: on `QuotaExceededError` from any Dexie write, fall
   back to oldest-workspace eviction via the
   `[cacheOwnerId+lastAccessedAt]` index in `cache_metadata`. Emit
   `inbox_cache_clear` with `clear_reason="quota"`.

### Phase 7 — Observability, rollout, guardrails (BORD-516)

Goal: ship to production with metrics that catch regressions before users
report them.

PostHog events (names already designed in Phase 0):

- `inbox_cache_hit` / `inbox_cache_miss` — selected-conversation reads.
- `inbox_cache_write_ms` — Dexie `rw` transaction duration for batched
  writes (P50 / P95 alarmed).
- `inbox_cache_clear` — schema bumps, manual clears, quota evictions.
- `inbox_cache_divergence` — shadow-mode discrepancy events (cache vs
  network), `clear_reason="schema_bump"` enrolment events.

Rollout sequence:

1. Land BORD-523 (Dexie store, behavior unchanged).
2. Land Phase 3 with `inboxLocalCacheEnabled=false` and
   `inboxLocalCacheMetricsEnabled=true`. Bake for 7 days with
   shadow-mode metrics on.
3. Flip `inboxLocalCacheEnabled=true` to a 5 % cohort. Monitor
   `inbox_cache_divergence` and `inbox_cache_write_ms`.
4. Roll forward weekly: 5 % → 25 % → 100 %.
5. Phase 4 onwards lands behind the same flag; never enable a
   downstream phase before the previous one has 100 % rollout.

Schema-bump playbook:

1. Bump `INBOX_CACHE_SCHEMA_VERSION` in the same PR that adds the new
   field.
2. Verify the Dexie `version(N).stores({...})` map is updated
   correspondingly.
3. CI gate: a vitest case that loads pre-bump fixture data into
   `fake-indexeddb`, opens the store with the new schema version, and
   asserts the wipe ran cleanly + the metadata row updated.
4. Release notes mention the wipe, even though it is silent and
   per-scope.

## What is explicitly out of scope (BORD-517 reframe)

The original BORD-517 was framed as "server-side hot history cache /
read replicas". Per the inbox transport-perf deepdive, the actual SLA
pressure at our scale is **outbound rate-limiting against Meta's hard
80 msg/sec cap per WABA phone number**, not server-side caching of
inbound history. We propose:

- Rename BORD-517 to "Outbound rate-limiting + Meta token-bucket on
  worker".
- Implementation choice (Redis-on-Railway vs BullMQ-on-Postgres) goes
  to Max as a separate decision; this roadmap does not assume Redis.

The browser-side cache attacks the user-perceived "selecting a
conversation feels slow" symptom directly. There is no overlap with
the outbound-throttling problem.

## Risks and mitigations

- **Dexie 4 compatibility with Next.js 15 / Turbopack.** Dexie 4 is
  ESM-first; we lazy-import it from a client component, which keeps
  it out of the SSR bundle. Verified pattern, but we will run
  `next build` locally before merging BORD-523 to confirm.
- **`fake-indexeddb` test shim drift.** Dexie 4 supports
  `fake-indexeddb` directly. We pin both versions explicitly.
- **Multi-tab write contention.** Dexie's compound primary keys give
  us last-writer-wins on identical rows, which is correct for our
  model (server is source of truth). Cross-tab broadcast invalidation
  is a Phase 4 concern; we do not need a `BroadcastChannel` to make
  Dexie itself safe.
- **Schema-bump UX.** Wipes are silent and per-scope. Users do not
  notice a wipe; they notice a momentary cache miss on the next
  conversation read. Acceptable.
- **PostHog events on every read.** Phase 0 plans event emission on
  every cache hit/miss. This will be expensive at scale; rate-limit
  client-side to one sample per (event, conversation) per minute
  before going to 100 % rollout.

## Refs

- Phase 0 architecture decision:
  `planning/design/2026-05-01-inbox-local-cache-architecture.md` (PR #917).
- BORD-523 Dexie follow-up spec:
  `planning/design/2026-05-01-inbox-local-cache-dexie-followup.md` (PR #935).
- Inbox transport-perf review (PR #905 context):
  `~/.hermes/profiles/sb3/skills/software-development/switchbord-orientation/references/inbox-transport-perf-pr905.md`.
- Inbox local-cache deepdive (PR #921 context):
  `~/.hermes/profiles/sb3/skills/software-development/switchbord-orientation/references/inbox-offline-first-cache-bord508.md`.
- Linear epic: BORD-508. Slices: BORD-509 / BORD-510 / BORD-523 / BORD-511 /
  BORD-512 / BORD-513 / BORD-514 / BORD-515 / BORD-516 / BORD-517.
