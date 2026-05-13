# Inbox Performance & Message-Load Hardening — Engineering Handoff

**Date:** 2026-05-13  
**Baseline version:** v0.16.03  
**Author:** Hermes Agent / Max Lenarciak  
**Status:** Investigations complete, one regression fix shipped (PR #1263). Performance work not yet started.

---

## 1. Executive Summary

Two related investigations were completed in this session:

1. **Message-load regression (PR #1263, merged).** Conversations sporadically showed only the single SSR preview message and never loaded history. Root cause identified and patched: the Dexie/IndexedDB re-read after a delta sync could silently return empty (quota eviction, schema mismatch, private-mode storage), causing `applyOptimisticMessages` to never fire. Fixed with a direct-network fallback in `use-conversation-cache-effect.ts`.

2. **General inbox/app lag (open).** A "load everything into RAM" pre-caching idea was evaluated and found to be the wrong approach. The actual bottlenecks are three structural issues in the inbox architecture: no list virtualization, a monolith component with 82 hooks, and O(n) identity comparisons on every state update. These are documented below with concrete fix paths.

---

## 2. Architecture Snapshot (as of v0.16.03)

### 2.1 Data flow for conversation loading

```
SSR (inbox/page.tsx)
  ├─ listConversations(250, 0, workspaceId)        → 250 convos, 1 preview msg each
  └─ getConversationById(initialConversationId)    → full msgs if deep-linked only

InboxWorkspace (client)
  ├─ localConversations: Conversation[]            ← React state, JS heap
  │    • SSR-seeded with 250 × 1-msg previews
  │    • grows to 250 × N msgs as threads open
  │
  ├─ useConversationCacheEffect (per selection)
  │    ├─ refreshConversations([id])               → GET /api/inbox/conversations
  │    │    ?ids=X&envelopeOnly=1                  → returns 1 msg (metadata only)
  │    │
  │    └─ [cache enabled, default]
  │         ├─ getConversationMessagesFromCache()  → IndexedDB read (async)
  │         ├─ syncConversationMessages('delta')   → GET /api/inbox/conversations/[id]/messages
  │         │    ?limit=200                        → up to 200 newest msgs
  │         │    writes to IndexedDB
  │         │    re-reads IndexedDB → applyOptimisticMessages  ← PR #1263 hardened here
  │         └─ syncConversationMessages('status-reconcile')
  │              → GET /api/inbox/conversations/[id]/messages
  │              ?updatedAfter=...                 → status mutation deltas
  │
  └─ Realtime (Supabase Broadcast)
       ├─ onMessageNew     → applyRealtimeRecord + queueConversationRefresh
       ├─ onMessageUpdated → applyRealtimeStatus + queueConversationRefresh
       └─ onConversationUpdated → queueConversationRefresh
            120ms debounce → refreshConversations([id]) or refreshConversations()
```

### 2.2 Cache layer (BORD-512/513)

| Component | Path | Role |
|---|---|---|
| `dexie-store.ts` | `apps/app/lib/inbox-cache/` | IndexedDB store via Dexie; persistent across page loads |
| `memory-store.ts` | same | In-memory fallback; same API, no persistence |
| `create-store.ts` | same | Returns Dexie if IndexedDB available, else memory |
| `conversation-sync.ts` | same | Delta + status-reconcile fetch against `/messages` API |
| `use-cached-conversation.ts` | same | Per-conversation cache read hook |
| `use-conversation-cache-effect.ts` | `components/inbox/` | Selection-time cache prime + sync orchestrator |
| `flags.ts` | `lib/inbox-cache/` | Feature flags; defaults to `enabled=true` when `NEXT_PUBLIC_INBOX_REALTIME_MODE` unset |

**Cache mode resolution:**
```
NEXT_PUBLIC_INBOX_REALTIME_MODE (Vercel) = NOT SET
  → resolveMode() returns "cache"
  → getInboxCacheFlags() = { enabled: true, metrics: true }
  → Dexie cache is ACTIVE in production
```

### 2.3 Key constants

| Constant | Value | Location | Effect |
|---|---|---|---|
| `DEFAULT_INBOX_PAGE_SIZE` | 250 | `inbox-workspace.tsx:224` | Max conversations SSR-loaded and displayed |
| `LIST_PREVIEW_MESSAGES_PER_CONVERSATION` | 1 | `conversations.ts:1164` | Preview messages per convo in list fetch |
| `HYDRATION_FRESHNESS_MS` | 5000 | `inbox-workspace.tsx` | Skip re-fetch if hydrated within 5s |
| `DEFAULT_MESSAGE_LIMIT` | 200 | `conversation-sync.ts` | Max messages fetched per delta pass |
| `MAX_MESSAGE_LIMIT` | 200 | `messages/route.ts` | Server-enforced cap |
| Realtime debounce | 120ms | `inbox-workspace.tsx:2250` | Debounce window for queued conversation refreshes |

---

## 3. Regression Fix — PR #1263 (Merged)

### 3.1 Root cause

`use-conversation-cache-effect.ts` → `runSync()` fetched messages from the network via `syncConversationMessages`, wrote them to IndexedDB, then re-read IndexedDB to get the merged set before calling `applyOptimisticMessages`. The guard was:

```ts
// before fix
if (isCurrent() && merged.length > 0) {
  applyRef.current(scope.conversationId, merged);
}
// if merged.length === 0: nothing applied, thread stays at 1 preview msg
```

If the IndexedDB re-read returned empty — due to:
- Storage quota eviction between write and read
- Dexie schema version mismatch after a deploy (schema upgrade invalidates open transactions)
- Private/incognito browser mode where IndexedDB quota is near-zero
- Any unhandled Dexie exception during the write

...then `merged.length === 0` and `applyOptimisticMessages` was never called. The operator saw the single SSR preview bubble indefinitely. `shouldRefreshSelectedConversation` kept returning `true` (because `messages.length <= 1`) but each re-triggered refresh also used `envelopeOnly=1`, so the fix never landed.

### 3.2 Fix

Added `appliedFromCache` flag. When the re-read returns empty after a successful network fetch, fall back to applying `result.newMessages` directly:

```ts
// after fix (use-conversation-cache-effect.ts ~line 190)
let appliedFromCache = false;
try {
  const merged = (await getConversationMessagesFromCache({ store, ...scope }))
    .map(record => cachedConversationInternals.recordToMessage(record));
  if (isCurrent() && merged.length > 0) {
    applyRef.current(scope.conversationId, merged);
    appliedFromCache = true;
  }
} catch {
  // fall through
}
if (!appliedFromCache && isCurrent()) {
  // IndexedDB re-read empty — apply network result directly
  applyRef.current(scope.conversationId, result.newMessages);
}
```

**Files changed:**
- `apps/app/components/inbox/use-conversation-cache-effect.ts`
- `apps/app/components/inbox/use-conversation-cache-effect.test.ts` (+1 regression test, 13 total)

**Verification:** All 687 app tests passed. Typecheck clean.

### 3.3 What this does NOT fix

The fix covers the IndexedDB silent-failure path. It does not address:
- Network errors on the `/messages` fetch itself (already swallowed by `fetchMessagesPage`, existing behavior)
- Conversations that genuinely have 0 messages in the database (correct behavior: show nothing)
- The `envelopeOnly=1` architecture (intentional; full history comes only from the cache sync path)

---

## 4. Performance Observations — Inbox Lag

### 4.1 Memory analysis: "load everything into RAM"

**Request evaluated:** Pre-load all message history for all conversations into JS heap to eliminate IndexedDB reads.

**Why this is wrong:**

The data is already mostly in RAM. `localConversations` is React state (JS heap). Each opened conversation's 200 messages land in `localConversations` via `applyOptimisticMessages`. The IndexedDB writes are background/async and don't block the UI.

Pre-loading all 250 conversations at full depth:

| Item | Count | Est. size | Total |
|---|---|---|---|
| Conversations (envelope) | 250 | ~4 KB each | ~1 MB |
| Messages (200/convo, all convos) | 50,000 | ~1.5 KB each | ~75 MB |
| React reconciliation overhead | 50k objects | ~200 bytes each | ~10 MB |
| IndexedDB mirror | same as above | ~75 MB | ~75 MB |
| **Total heap** | | | **~86 MB active** |

For a workspace with long conversation histories or media-heavy threads, this easily doubles. Chrome's GC would begin pausing the main thread above ~150 MB of live heap for a single tab. This would cause worse jank than today, not better.

**The IndexedDB reads are not the bottleneck.** They are async operations that run after the conversation is selected; the user only notices the 200-400ms delay between clicking and seeing messages. That delay comes from the network fetch (`/api/inbox/conversations/[id]/messages`), not from IndexedDB I/O.

### 4.2 Actual bottleneck #1 — No list virtualization

**Location:** `apps/app/components/inbox-sidebar.tsx:940`

```tsx
// Current — all 250 rows in DOM always
{filtered.map((conversation) => (
  <div key={conversation.id} className="mb-[3px] last:mb-0">
    <ConversationListRow conversation={conversation} ... />
  </div>
))}
```

**What happens:** Every `setLocalConversations` call (triggered by realtime events, sends, refreshes — multiple times per second in an active workspace) causes React to diff all 250 `ConversationListRow` components. Even though `ConversationListRow` is memoized via `memo()`, the memoization check itself runs 250 times on every update.

**The memoization check is also slow.** `conversationRowFieldsEqual` (line 356, `inbox-workspace.tsx`) does:
```ts
const aMessageIds = a.messages.map(m => m.id).join('|');
const bMessageIds = b.messages.map(m => m.id).join('|');
```
This allocates a new string proportional to the message count on every comparison for every row on every state update. For a conversation with 200 messages, that's a ~4KB string allocation 250 times per realtime event.

**Fix path:** Virtualize with `@tanstack/react-virtual` (already in the repo's ecosystem pattern). Render only the ~12-15 visible rows at any time. Eliminates ~95% of the per-update work.

Relevant files:
- `apps/app/components/inbox-sidebar.tsx` — list container, lines 930-965
- `apps/app/components/inbox-conversation-list-row.tsx` — row component (memoized, 408 lines)

Estimated effort: 2-3 days including tests and scroll-position restoration.

### 4.3 Actual bottleneck #2 — Monolith component re-render surface

**Location:** `apps/app/components/inbox-workspace.tsx`

| Metric | Value |
|---|---|
| Total lines | 4,860 |
| `useMemo` + `useCallback` + `useEffect` hooks | 82 |
| `setLocalConversations` call sites | ~20 |
| State variables | ~35 |

Every state change anywhere in `InboxWorkspace` re-evaluates all 82 hooks and re-renders the entire component tree. The thread pane (message bubbles), sidebar (conversation list), compose bar, assignment panel, review card, and contact detail panel are all children of the same component and share the same state update cycle.

**High-frequency state updates:**
```
onMessageNew realtime → applyRealtimeRecord → setLocalConversations
  → all 82 hooks re-evaluate
  → all 250 ConversationListRow memo checks run
  → all visible MessageBubble renders re-evaluate
```

**Fix path:** Extract three separate React contexts:
1. `InboxListContext` — conversation list, filters, pagination (consumed by sidebar)
2. `InboxThreadContext` — selected conversation messages, send state (consumed by thread pane)
3. `InboxWorkspaceContext` — shared envelope (workspace ID, operator, templates)

A realtime message on the selected thread would update `InboxThreadContext` only, leaving the sidebar untouched. This is a medium refactor (1-2 weeks) but the highest leverage structural change.

### 4.4 Actual bottleneck #3 — O(n) identity comparisons

**Location:** `apps/app/components/inbox-workspace.tsx`, lines 411-412

```ts
// runs on every row in mergeConversations + conversationRowFieldsEqual
const aMessageIds = a.messages.map(m => m.id).join('|');
const bMessageIds = b.messages.map(m => m.id).join('|');
```

**Fix path (low-effort):** Replace with `a.messages.length === b.messages.length && a.messages.at(-1)?.id === b.messages.at(-1)?.id`. The current implementation catches reordering and mid-thread insertions that don't happen in practice. The last-message-id + count check is sufficient and reduces per-check allocation from O(n_messages) to O(1).

Change touches `conversationRowFieldsEqual` (~line 356) and the merge guard in `mergeConversations` (~line 488).

### 4.5 Non-inbox lag: navigation feel

Pages outside the inbox (`/campaigns`, `/settings`, `/journeys`) feel slow because each navigation triggers a full SSR round-trip. This is expected Next.js App Router behavior for server components. It is not addressable by client-side caching.

The `/operations` page (`273 lines`) is the heaviest SSR page. The rest are under 160 lines and render quickly.

**No code changes needed here.** The perceived lag is network RTT to Vercel edge, not client-side computation. Prefetching on hover (Next.js default for `<Link>`) already handles most of this.

---

## 5. Prioritized Work Items

### P0 — Already shipped

| PR | Description | Status |
|---|---|---|
| #1263 | fix(inbox): apply network messages directly when IndexedDB re-read is empty | Merged v0.16.03 |

### P1 — Highest leverage, should ship next

**Virtualize the conversation list**

- **Why:** Eliminates ~95% of per-realtime-event React work. Visible to users as snappier list scrolling and faster response to incoming messages.
- **Effort:** 2-3 days
- **Files:** `inbox-sidebar.tsx` (list container), `inbox-conversation-list-row.tsx` (row), add `@tanstack/react-virtual` dependency
- **Risk:** Scroll restoration on conversation selection; filter changes; `sentinelRef` load-more intersection observer needs to move below the virtual list
- **Test surface:** `components/inbox-sidebar.test.tsx` (12 tests), new scroll/virtualization tests

### P2 — High leverage, medium effort

**Replace O(n) message identity check with O(1)**

- **Why:** Removes string allocation on every realtime event for every conversation row.
- **Effort:** 2 hours
- **Files:** `inbox-workspace.tsx` lines 411-412, plus the safety guard at ~line 488
- **Risk:** Low. The current check catches pathological cases (mid-history inserts) that don't occur in practice. Add a comment explaining the intentional narrowing.
- **Test surface:** `components/inbox-workspace-merge.test.ts` — existing equality tests should still pass

### P3 — Structural, high payoff, higher risk

**Split InboxWorkspace into three contexts**

- **Why:** Isolates realtime message events to the thread pane, prevents the sidebar from re-rendering on every incoming message.
- **Effort:** 1-2 weeks
- **Files:** Extract from `inbox-workspace.tsx` (4860 lines) into:
  - `lib/inbox-list-context.tsx` — conversations[], filters, pagination, realtime list events
  - `lib/inbox-thread-context.tsx` — selectedConversation, messages, send queue, scroll state
  - `lib/inbox-workspace-context.tsx` — workspaceId, operator, templates, channels (static)
- **Risk:** High. The component is deeply entangled. Requires careful audit of which state consumers depend on which updates. Draft approach: lift shared state into context providers at the top level, then convert each sub-component to consume its specific context via `useContext`. Do NOT extract into separate files all at once — move one context at a time and verify tests after each.
- **Test surface:** All inbox tests (116 files, 686 tests)

---

## 6. Files Quick-Reference

### Message loading critical path

| File | Lines | Role |
|---|---|---|
| `apps/app/app/inbox/page.tsx` | 159 | SSR: listConversations + optional getConversationById for deep-link |
| `apps/app/components/inbox-workspace.tsx` | 4860 | Client: full inbox orchestrator, all state |
| `apps/app/components/inbox/use-conversation-cache-effect.ts` | 321 | Selection-time cache prime + sync (PR #1263 patched here) |
| `apps/app/lib/inbox-cache/conversation-sync.ts` | ~350 | Delta + status-reconcile fetch against /messages |
| `apps/app/lib/inbox-cache/flags.ts` | 67 | Cache mode flag resolution |
| `apps/app/lib/inbox-cache/dexie-store.ts` | ~600 | Persistent IndexedDB store |
| `apps/app/lib/inbox-cache/memory-store.ts` | ~200 | In-memory fallback store |
| `apps/app/app/api/inbox/conversations/route.ts` | ~300 | GET: list/envelope; envelopeOnly=1 returns .slice(-1) messages |
| `apps/app/app/api/inbox/conversations/[conversationId]/messages/route.ts` | ~180 | GET: paginated messages; default 50, max 200 |
| `packages/database/src/adapters/conversations.ts` | ~1800 | DB adapters; LIST_PREVIEW_MESSAGES_PER_CONVERSATION=1 |

### Performance critical path

| File | Lines | Bottleneck |
|---|---|---|
| `apps/app/components/inbox-workspace.tsx` | 4860 | Monolith, 82 hooks, 20 setLocalConversations call sites |
| `apps/app/components/inbox-sidebar.tsx` | 1080 | Un-virtualized list (line 940: filtered.map) |
| `apps/app/components/inbox-conversation-list-row.tsx` | ~400 | Row component; memoized but check runs 250× per update |

### Test files

| File | Tests | Coverage area |
|---|---|---|
| `components/inbox/use-conversation-cache-effect.test.ts` | 13 | Cache effect: flags, hit/miss, sync, fallback (PR #1263) |
| `components/inbox-workspace-merge.test.ts` | ~25 | mergeConversations, shouldRefreshSelectedConversation, realtime |
| `components/inbox-sidebar.test.tsx` | 12 | Sidebar: filters, labels, operators |
| `components/inbox-conversation-list-row.test.tsx` | 3 | Row rendering |
| `lib/inbox-cache/inbox-cache.test.ts` | 12 | Cache store operations |
| `lib/inbox-cache/conversation-sync.test.ts` | ~20 | Delta/reconcile sync |
| `lib/inbox-cache/use-cached-conversation.test.ts` | 10 | Per-conversation cache hook |

---

## 7. Known Failure Modes (Do Not Regress)

### 7.1 envelopeOnly=1 on targeted refreshes (INTENTIONAL)

`refreshConversations([id])` always adds `envelopeOnly=1`. This returns conversations with `messages.slice(-1)` — 1 message only. This is intentional (BORD-521): the list/refresh path is metadata-only; full messages come from the cache delta sync. Do not remove `envelopeOnly=1` from targeted refreshes thinking it will "fix" message loading — it will re-introduce the PostgREST `max_rows=1000` issue that caused silent message truncation before the optimization.

### 7.2 shouldRefreshSelectedConversation guard

```ts
if (conversation.messages.length <= 1) return true;   // always refresh preview-only rows
return now - lastHydratedAt >= freshnessMs;            // skip if recently hydrated
```

The `<= 1` check ensures SSR-loaded conversations always trigger a cache sync on selection. Do not change this to `=== 0` — a conversation with exactly 1 message (very new or just started) must still trigger the sync so status mutations land correctly.

### 7.3 mergeMessagesPreservingLocal safety guard

```ts
// inbox-workspace.tsx ~line 488
const messages = rawMerged.length >= conversation.messages.length
  ? rawMerged
  : conversation.messages;
```

This prevents a fully-hydrated thread from being regressed to fewer messages by an incoming refresh. Do not remove. If `rawMerged.length < conversation.messages.length` it means the server returned fewer messages than local state — we keep local.

### 7.4 Broad refresh history preservation

```ts
// inbox-workspace.tsx ~line 1759
const historyById = new Map(current.map(c => [c.id, c.messages]));
return refreshedConversations.map(c => {
  const cachedMessages = historyById.get(c.id);
  if (!cachedMessages || cachedMessages.length <= c.messages.length) return c;
  return { ...c, messages: cachedMessages };
});
```

Broad (no-ID) refreshes return 1 preview message per conversation. This guard preserves the richer local history. Removing it re-introduces the "messages disappear after a few seconds" regression (BORD-564 era, PR #1086).

### 7.5 Cache mode defaults

`NEXT_PUBLIC_INBOX_REALTIME_MODE` is NOT set in Vercel production. The cache resolves to `"cache"` mode (`enabled=true`, `metrics=true`). Any code assuming the cache is off will behave incorrectly in production. If disabling the cache is needed for testing, set `NEXT_PUBLIC_INBOX_REALTIME_MODE=broadcast` in the Vercel Preview environment only.

---

## 8. Open Questions

1. **What's the p95 latency on `/api/inbox/conversations/[id]/messages?limit=200` in production?** If it's >500ms, the primary UX improvement is server-side (add a DB index on `(conversation_id, created_at DESC)`), not client-side virtualization.

2. **Is the conversation list ever larger than 250 in production workspaces?** If operators hit the "Load more" button and get to 500+ conversations, the non-virtualized list becomes critical immediately.

3. **Is Dexie schema version tracking causing frequent cache invalidation?** After each deploy that bumps the Dexie schema version, all IndexedDB data is wiped and operators see cold-cache message loads for the rest of their session. Check `dexie-store.ts` DB version and whether it bumps on every deploy.

4. **Context split feasibility check:** Before starting P3, run `grep -n "localConversations\|setLocalConversations" apps/app/components/inbox-workspace.tsx | wc -l` and categorize each call site by which context it belongs to. If the majority are in the thread pane (selectedConversation operations), the split is clean. If they're deeply mixed, the refactor needs a different approach (e.g., subscription-based state with `zustand` or `jotai`).

---

## 9. Appendix — Session Investigation Breadcrumbs

This section records the investigation sequence for future debugging reference.

### 9.1 Bug report

Screenshot showed conversation with Lorenza (Italian-language workspace) displaying only "Si grazie" at 15:02 with a large empty chat area. STOP AI button and contact panel rendered correctly — the inbox envelope was fine. Only the message thread was missing.

### 9.2 Investigation sequence

1. Confirmed `NEXT_PUBLIC_INBOX_REALTIME_MODE` not set on Vercel → cache is active.
2. Traced `selectConversation` → `setSelectedId` → `useConversationCacheEffect` fires.
3. Confirmed `refreshConversations([id])` always uses `envelopeOnly=1` (introduced in `aab1c454`, "consolidate realtime pipeline").
4. Traced `runCachePath` → `runSync('delta')` → `getConversationMessagesFromCache` re-read.
5. Found: if re-read returns `[]`, `applyOptimisticMessages` never fires → messages stuck at 1.
6. Identified three conditions that cause IndexedDB re-read to return empty after write: quota eviction, schema mismatch post-deploy, private/incognito mode.
7. PR #1263: add `appliedFromCache` flag + direct-network fallback.

### 9.3 Key git history

| Commit | Description | Relevance |
|---|---|---|
| `aab1c454` | consolidate realtime pipeline | Introduced `envelopeOnly=1` on targeted refreshes; removed postgres_changes; added cache delta sync as the full-history path |
| `6b3da96b` (#1086) | preserve message history on broad refresh | Added `historyById` guard preventing broad refreshes from collapsing loaded threads |
| `e1287210` (#1094) | defer mark-read until operator leaves | Moved `markReadId` from targeted refresh to on-departure effect; incidentally clarified the envelopeOnly=1 architecture |
| `8167a985` (#1263) | apply network messages directly when IndexedDB re-read empty | This session's fix |

### 9.4 Previous inbox hardening work

From session history (May 2–3 2026):
- `shouldRefreshSelectedConversation`: forces refresh when `messages.length <= 1` (SSR preview detection)
- `mergeMessagesPreservingLocal`: additive merge, incoming rows win on collision, preserves local thread history
- `applyRealtimeMessageToConversations`: immediate optimistic message materialization
- `scroll-helpers.ts`: scroll intent resolution for new selections, hydration, inbound/outbound events
- `app-version.ts` + `VersionRefreshBoundary`: forces page reload when a new deploy is detected, preventing stale clients from running broken inbox code
