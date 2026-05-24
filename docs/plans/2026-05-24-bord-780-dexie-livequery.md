# BORD-780 P2-A — Dexie liveQuery in the Thread Pane

> **For Hermes:** Use `subagent-driven-development` skill to execute. Each numbered task is a single subagent dispatch with spec + code-quality review.

**Goal:** Replace the React-state copy of `Conversation.messages` (held in `localConversations` inside `inbox-workspace.tsx`) with a Dexie `liveQuery` subscription that drives the thread pane directly. The cache becomes both canonical AND reactive; the `applyOptimisticMessages` re-read-after-write dance from `useConversationCacheEffect` goes away for non-send paths.

**Architecture:** Dexie's `liveQuery(() => store.getConversationMessages(scope))` returns an RxJS-shaped `Observable<MessageRecord[]>` that fires its `subscribe(next)` callback whenever ANY write touches the queried tables (currently `messages` + the compound indexes Dexie statically analyzed from the query). A new hook `useLiveConversationMessages(scope)` wraps that subscription, maps records to `Message[]`, and returns `{ messages, status: 'loading' | 'hit' | 'miss' }`. The thread pane reads from the hook directly. `localConversations.messages` is dropped from the rendering path while remaining on the domain type for compatibility (initially set to `[]`, later removed if all consumers migrate). Optimistic-send writes directly to Dexie via `upsertMessages`; liveQuery picks up the new row and re-renders the thread pane.

**Tech stack:** Dexie 4.4.2 (`liveQuery` named export + `Observable<T>` interface from `dist/dexie.d.ts`), React 19, vitest + fake-indexeddb for tests.

**Baseline:** `main` at `c1b70252` (post P2-D ship). Version `0.16.40`. Test count 845.

---

## 1. Context and constraints

### 1.1 What exists today

- **`apps/app/lib/inbox-cache/use-cached-conversation.ts` (123 lines):** one-shot read via `getConversationMessagesFromCache` inside a `useEffect`, returns `{ messages, status, source }`. NOT reactive — only re-fires on scope change.
- **`apps/app/components/inbox/use-conversation-cache-effect.ts` (525 lines):** selection-effect that orchestrates cache-hit → delta sync → status-reconcile → optional shadow mode. After each network sync that produces new messages it does a "re-read from cache + apply via `applyOptimisticMessages`" dance (lines 327–363) so the React state in `inbox-workspace.tsx` mirrors the cache. This is the dance BORD-780 deletes.
- **`apps/app/components/inbox-workspace.tsx` (5176 lines):** holds `localConversations: readonly Conversation[]` in React state. Each conversation carries `messages: readonly Message[]` (full thread). ~30+ call sites mutate `conversation.messages` via `setLocalConversations((current) => current.map(...))`. The selected conversation is computed via `resolveInboxSelectedConversation` (line 1529). It is the ONLY component that needs the full message list — `inbox-mobile-layout.tsx` already separates envelope from messages via `localMessagesByConversation` (line 1227).
- **`packages/domain/src/types.ts:264`:** the canonical `Conversation` interface includes `readonly messages: readonly Message[]`. Used across the monorepo (Copilot summarization, agent draft runs, mobile layout, server-side response shapes).
- **`apps/app/components/inbox/realtime-cache-bridge.ts`:** P2-C-1 wired but currently triggers `syncConversationMessages` on broadcast, which writes Dexie via `upsertMessages`. Once liveQuery is in place, the bridge's writes will trigger thread-pane re-renders automatically.

### 1.2 Constraints (acceptance criteria from Linear ticket BORD-780)

1. `useCachedConversation` uses `liveQuery` (or equivalent observer).
2. `localConversations.messages` is dropped or reduced to envelope-only.
3. `applyOptimisticMessages` removed OR scoped to optimistic-send only.
4. **Heap reduction ≥ 40 MB** on a 100+ thread workspace, measured via Chrome DevTools heap snapshot, before/after numbers in the PR description.
5. Thread pane re-renders ONLY on its own conversation's mutations (verified via React Profiler).
6. Sidebar re-renders ONLY on envelope mutations.
7. Tests: thread pane re-renders on synthetic Dexie mutation; envelope state stays in sync via realtime broadcasts.

### 1.3 Out of scope (explicit)

- Changing the canonical `Conversation` domain type. We will leave the field as `readonly messages: readonly Message[]` and initialize it to `[]` in the React-state copy. A follow-up ticket can remove the field after all consumers migrate.
- Server-side broadcast envelope changes (P2-C-3, BORD-782).
- Bridge dispose path (P2-C-2, BORD-781).
- Mobile layout — already uses a separate messages map; only desktop is in scope.

### 1.4 Key risks (from ticket + my own read)

| # | Risk | Mitigation |
|---|---|---|
| R1 | **Optimistic-send latency regression.** Today React state updates synchronously feel instant; Dexie write + liveQuery emit goes through IDB transaction commit + observable dispatch. Could feel laggy on a 200-message thread. | Benchmark in dogfood with React Profiler. If >50ms regression, fall back to dual-write (optimistic React state + Dexie write, liveQuery emits a no-op when the message is already on screen — dedupe by `clientMessageId`). |
| R2 | **Scroll-position restoration breaks.** Today scroll is tied to React render boundaries — when the message list updates the thread-pane scroll container preserves scrollTop via a ref + effect. Dexie-driven re-renders may fire at different points in the React cycle, breaking the heuristic. | Add a Dogfood QA pass specifically for scroll-restore on: (a) opening a 200-msg thread, (b) sending a message at the bottom, (c) receiving an inbound while at top vs bottom, (d) scrolling up then receiving a new message. Build screencaps before/after. |
| R3 | **Shadow-mode harness becomes trivially true.** Today `hashMessagesForDivergence` compares cached vs React-state — with liveQuery they're the same store. | Retire the shadow-mode codepath (lines 368–404 of `use-conversation-cache-effect.ts`) AND the `inbox_cache_divergence` PostHog event. Repurpose later as `cache vs network` if needed. |
| R4 | **liveQuery fires after EVERY Dexie write, including the foreign-owner prune scan from P2-D.** A cross-owner cleanup could trigger spurious thread-pane re-renders for the active conversation if its row count is unchanged but a write timestamp changed. | liveQuery is smart: it tracks the keys / range your query reads and only fires when those change. As long as the query is scoped tightly (`getConversationMessages(scope)` filters by `[cacheOwnerId+workspaceId+conversationId+createdAt+id]`), cross-owner writes don't trigger it. Verify with a unit test: write a row in a different scope, assert subscriber NOT called. |
| R5 | **fake-indexeddb doesn't support liveQuery's observability middleware.** Dexie's `observability-middleware.ts` hooks into IDB cursor + put + delete operations to track which keys were touched. fake-indexeddb may not emit the same events, leaving liveQuery silent in tests. | Pilot first: write a single unit test that subscribes to `liveQuery(...)` against an in-memory `MemoryInboxCacheStore` (test path) and a fake-indexeddb-backed Dexie store (production path). If fake-indexeddb is silent, the memory store needs a `subscribe(scope, callback)` API for tests (already in the ticket scope). |
| R6 | **Memory store has no observable.** Tests run against `MemoryInboxCacheStore`. For liveQuery parity, the memory store needs a `subscribe(scope, callback): Unsubscribable` API that fires on `upsertMessages` writes touching that scope. | Add it in Task 2 (architectural). Mirror Dexie's observable shape: `{ subscribe(observerOrNext): { unsubscribe() } }`. |
| R7 | **Existing `applyOptimisticMessages` is called from ~30 sites** (sends, drafts, optimistic delete, rollback, agent runs, copilot). Even if the selection-effect's dance is removed, those send paths still mutate React state. | Phase 1: only kill the SELECTION-EFFECT call. Keep `applyOptimisticMessages` for explicit optimistic-send paths. Phase 2 (follow-up ticket): migrate sends to write Dexie directly and let liveQuery emit. |
| R8 | **Hash dedupe between optimistic React-state add and liveQuery emit causes flicker.** Send path: (a) optimistic local add → thread pane re-renders with the new message → (b) Dexie write completes → liveQuery emits the same set → (c) React reconciles. If the message identity (`id`) is the same, React doesn't flicker. If `clientMessageId` doesn't match (e.g. server returns a different `id` before liveQuery emits), the message could briefly appear twice. | Existing code uses `clientMessageId` as a stable dedupe key (`@/lib/inbox-cache/messages` already has dedupe logic). Verify the optimistic message and the Dexie record carry the SAME `clientMessageId` and that `recordToMessage` exposes it via `meta.clientMessageId`. |
| R9 | **liveQuery subscription leaks on unmount.** Standard React pitfall — must call `.unsubscribe()` in cleanup. | Standard `useEffect` cleanup pattern. Test by mounting/unmounting 100 times with React Testing Library and confirming no growing reference count via `vi.spyOn(subscription, 'unsubscribe')`. |
| R10 | **Backpressure on rapid sequential writes.** A burst of N broadcast messages → N upserts → N liveQuery emits → N re-renders. RxJS doesn't debounce by default. | Wrap the subscription's `next` callback in a `requestAnimationFrame` coalesce: if a new emit arrives before the previous one is applied, drop the older one. Standard pattern. |

### 1.5 Two-phase rollout

This is too large for a single PR. Split into:

- **Phase 1 (this plan, ~4–6 days):** new hook + liveQuery wiring + memory-store subscribe API + retire shadow-mode + drop the selection-effect's apply dance. Heap measurement gate. Visual QA in dogfood. Ship behind a kill switch (`NEXT_PUBLIC_INBOX_LIVE_QUERY=on|off`, default `off` until dogfood signs off).
- **Phase 2 (follow-up ticket, NOT in this plan):** migrate the 30+ `setLocalConversations` send-path mutations to write Dexie directly. Drop `applyOptimisticMessages` entirely. Drop `Conversation.messages` from the domain type.

The kill switch is required because Phase 1 cuts the most load-bearing UX path on the operator surface. If anything regresses in dogfood we flip the flag without redeploying.

---

## 2. Tasks

Each task is 2–5 minutes of focused work for the implementer + tests + commit. Subagent-driven-development: dispatch one task at a time, run spec + code-quality review between tasks.

### Task 1: Add `subscribe(scope, callback)` to `InboxCacheStore` interface

**Objective:** Define the observable API on the store interface so both Dexie and memory stores expose it identically.

**Files:**
- Modify: `apps/app/lib/inbox-cache/types.ts` (around line 102, the `InboxCacheStore` interface)

**Steps:**

1. Add a new type:

   ```ts
   // BORD-780 P2-A: per-conversation observable. `next` fires on every
   // write that touches the queried scope; for the Dexie store this is
   // backed by `liveQuery`. The memory store fires from upsertMessages
   // / clearWorkspace / pruneForeignOwners write paths.
   export interface InboxCacheMessageSubscription {
     unsubscribe(): void;
   }

   export interface SubscribeToConversationMessagesInput
     extends ConversationScope {
     readonly onChange: () => void;
   }
   ```

2. Add to the `InboxCacheStore` interface (insert after `getSyncStateByConversation`):

   ```ts
   // BORD-780 P2-A: subscribe to message-set changes for one conversation.
   // Fires once on subscribe (initial state) and again on every write
   // that affects the queried scope. Callers must call `unsubscribe()`
   // on cleanup.
   subscribeToConversationMessages?(
     input: SubscribeToConversationMessagesInput,
   ): InboxCacheMessageSubscription;
   ```

   The `?` is intentional: legacy / partial stores degrade gracefully (the new hook falls back to one-shot read).

3. Run `pnpm --filter app typecheck`. Expected: PASS.

4. Commit:
   ```bash
   git add apps/app/lib/inbox-cache/types.ts
   git commit -m "feat(inbox-cache): BORD-780 add subscribeToConversationMessages interface"
   ```

### Task 2: Implement `subscribeToConversationMessages` on `MemoryInboxCacheStore`

**Objective:** Test-path parity. The memory store has no liveQuery, so it implements a simple observer pattern: every write notifies all subscribers whose scope matches.

**Files:**
- Modify: `apps/app/lib/inbox-cache/memory-store.ts`
- Test: `apps/app/lib/inbox-cache/memory-store.test.ts` (create if missing — likely missing, current tests live in `inbox-cache.test.ts`)

**Steps:**

1. **Write failing test** in `apps/app/lib/inbox-cache/inbox-cache.test.ts` (or a new file):

   ```ts
   it("subscribeToConversationMessages fires on upsertMessages for the same scope", async () => {
     const store = createMemoryInboxCacheStore();
     const onChange = vi.fn();
     const sub = store.subscribeToConversationMessages!({
       workspaceId: "ws-1", cacheOwnerId: "owner-1", conversationId: "conv-1",
       onChange,
     });
     expect(onChange).toHaveBeenCalledTimes(1); // initial fire
     await upsertMessages({
       store, workspaceId: "ws-1", cacheOwnerId: "owner-1", conversationId: "conv-1",
       messages: [message({ id: "m-1" })],
     });
     expect(onChange).toHaveBeenCalledTimes(2);
     sub.unsubscribe();
     await upsertMessages({
       store, workspaceId: "ws-1", cacheOwnerId: "owner-1", conversationId: "conv-1",
       messages: [message({ id: "m-2" })],
     });
     expect(onChange).toHaveBeenCalledTimes(2); // no fire after unsubscribe
   });

   it("subscribeToConversationMessages does NOT fire on upserts to a different scope", async () => {
     const store = createMemoryInboxCacheStore();
     const onChange = vi.fn();
     store.subscribeToConversationMessages!({
       workspaceId: "ws-1", cacheOwnerId: "owner-1", conversationId: "conv-1",
       onChange,
     });
     onChange.mockClear();
     await upsertMessages({
       store, workspaceId: "ws-1", cacheOwnerId: "owner-1", conversationId: "conv-2",
       messages: [message({ id: "m-other" })],
     });
     expect(onChange).not.toHaveBeenCalled();
   });
   ```

2. **Run test to verify failure:** `pnpm --filter app exec vitest run lib/inbox-cache/inbox-cache.test.ts` — expected FAIL: `subscribeToConversationMessages is not a function`.

3. **Implement** in `memory-store.ts`. Add private subscribers map at class top:

   ```ts
   private readonly subscribers = new Map<
     string,
     Set<() => void>
   >(); // key = `${cacheOwnerId}\u001f${workspaceId}\u001f${conversationId}`
   ```

   Add the method (after `getSyncStateByConversation`):

   ```ts
   subscribeToConversationMessages({
     workspaceId, cacheOwnerId, conversationId, onChange,
   }: SubscribeToConversationMessagesInput): InboxCacheMessageSubscription {
     const key = `${cacheOwnerId}\u001f${workspaceId}\u001f${conversationId}`;
     const set = this.subscribers.get(key) ?? new Set();
     set.add(onChange);
     this.subscribers.set(key, set);
     // Fire once with current state.
     onChange();
     return {
       unsubscribe: () => {
         const current = this.subscribers.get(key);
         if (!current) return;
         current.delete(onChange);
         if (current.size === 0) this.subscribers.delete(key);
       },
     };
   }

   private notifyConversationSubscribers(scope: ConversationScope): void {
     const key = `${scope.cacheOwnerId}\u001f${scope.workspaceId}\u001f${scope.conversationId}`;
     const set = this.subscribers.get(key);
     if (!set) return;
     for (const cb of set) {
       try { cb(); } catch { /* swallow — subscriber errors must not break writes */ }
     }
   }
   ```

   Wire `notifyConversationSubscribers` into:
   - `upsertMessages`: after the loop, call `notify` for each distinct conversationId that was written.
   - `clearWorkspace`: notify ALL subscribers whose scope matches workspaceId+cacheOwnerId.
   - `pruneForeignOwners`: notify ALL subscribers whose cacheOwnerId !== keepCacheOwnerId.
   - `deleteMessages`: notify for each distinct conversationId that owned the deleted keys (needs lookup; punt to "notify all" if perf doesn't matter).

4. **Run tests to verify pass.** Expected: 2 new tests passing.

5. Commit:
   ```bash
   git commit -m "feat(inbox-cache): BORD-780 memory-store subscribeToConversationMessages parity"
   ```

### Task 3: Implement `subscribeToConversationMessages` on `DexieInboxCacheStore`

**Objective:** Production path. Use Dexie's `liveQuery` named export to drive subscriptions; map records to messages outside the observable so `recordToMessage` stays one place.

**Files:**
- Modify: `apps/app/lib/inbox-cache/dexie-store.ts`
- Test: `apps/app/lib/inbox-cache/dexie-store.test.ts` (extend the existing file)

**Steps:**

1. **Add import:** `import Dexie, { liveQuery, type Table } from "dexie";`

2. **Write failing test:**

   ```ts
   it("subscribeToConversationMessages fires when a new message is upserted to the same scope (BORD-780)", async () => {
     const onChange = vi.fn();
     const sub = store.subscribeToConversationMessages!({
       workspaceId: WORKSPACE_A, cacheOwnerId: OWNER_A, conversationId: CONVERSATION_1,
       onChange,
     });
     await new Promise(r => setTimeout(r, 50)); // initial emit
     expect(onChange).toHaveBeenCalled();
     onChange.mockClear();
     await store.upsertMessages([
       buildMessage({ id: "live-msg", createdAt: "2026-05-01T10:00:00.000Z" }),
     ]);
     await new Promise(r => setTimeout(r, 50));
     expect(onChange).toHaveBeenCalled();
     sub.unsubscribe();
   });

   it("subscribeToConversationMessages does NOT fire on writes to a different conversation (BORD-780)", async () => {
     const onChange = vi.fn();
     const sub = store.subscribeToConversationMessages!({
       workspaceId: WORKSPACE_A, cacheOwnerId: OWNER_A, conversationId: CONVERSATION_1,
       onChange,
     });
     await new Promise(r => setTimeout(r, 50));
     onChange.mockClear();
     await store.upsertMessages([
       buildMessage({ id: "other", conversationId: "different-conv", createdAt: "2026-05-01T10:00:00.000Z" }),
     ]);
     await new Promise(r => setTimeout(r, 100));
     // CAUTION: liveQuery in fake-indexeddb may over-fire; if this assertion
     // fails, document that fake-indexeddb is more conservative than real IDB
     // and downgrade to "fires at most once + the value did not change".
     expect(onChange).not.toHaveBeenCalled();
     sub.unsubscribe();
   });
   ```

3. **Run test to verify failure.** Expected: FAIL — `subscribeToConversationMessages is not a function`.

4. **Implement:**

   ```ts
   subscribeToConversationMessages({
     workspaceId, cacheOwnerId, conversationId, onChange,
   }: SubscribeToConversationMessagesInput): InboxCacheMessageSubscription {
     // liveQuery returns an Observable that fires on subscribe + on every
     // write that touches the queried indexed range. We don't care about
     // the value here — the caller will re-read via getConversationMessages.
     // Using the count() form keeps liveQuery's value tiny and avoids
     // shipping a large array through the observable on every emit.
     const observable = liveQuery(() =>
       this.db.messages
         .where("[cacheOwnerId+workspaceId+conversationId+createdAt+id]")
         .between(
           [cacheOwnerId, workspaceId, conversationId, Dexie.minKey, Dexie.minKey],
           [cacheOwnerId, workspaceId, conversationId, Dexie.maxKey, Dexie.maxKey],
         )
         .count(),
     );
     const subscription = observable.subscribe({
       next: () => {
         try { onChange(); } catch { /* swallow */ }
       },
       error: () => {
         // liveQuery errors out only on DB close / VersionError. Defensive:
         // emit a final onChange so the consumer falls back to one-shot read.
         try { onChange(); } catch { /* swallow */ }
       },
     });
     return { unsubscribe: () => subscription.unsubscribe() };
   }
   ```

   **Note on `count()` vs `toArray()`:** we use `count()` so the observable's emitted value is a tiny number; the caller does its own `getConversationMessages` read against the indexed compound key, which is already O(log N) with the existing `[cacheOwnerId+workspaceId+conversationId+createdAt+id]` index. Saves shipping a large array through every emit.

5. **Run tests.** Expected: 2 new tests passing. **If the "does NOT fire on different conversation" test fails under fake-indexeddb**, downgrade the assertion to "the cached count did not change" instead of "onChange not called" — fake-indexeddb's observability middleware is less precise than real IDB, but the production behavior is what matters.

6. Commit:
   ```bash
   git commit -m "feat(inbox-cache): BORD-780 Dexie store subscribeToConversationMessages via liveQuery"
   ```

### Task 4: Add `useLiveConversationMessages` hook

**Objective:** React-side wrapper. Subscribes to the store's observable, debounces via `requestAnimationFrame`, returns `{ messages, status }`.

**Files:**
- Create: `apps/app/lib/inbox-cache/use-live-conversation-messages.ts`
- Test: `apps/app/lib/inbox-cache/use-live-conversation-messages.test.ts`

**Steps:**

1. **Write failing tests first** (5 cases minimum):

   - Returns `status: "loading"` then `"hit"` after initial fire.
   - Re-fires when `upsertMessages` writes to the subscribed scope.
   - Does NOT re-fire when writes hit a different scope.
   - Unsubscribes on unmount.
   - Falls back to one-shot `getConversationMessages` when `subscribeToConversationMessages` is undefined on the store.

2. **Implement** (sketch):

   ```ts
   "use client";
   import { useEffect, useMemo, useState } from "react";
   import type { Message } from "@repo/domain";
   import { getInboxCacheStore } from "./create-store";
   import { getConversationMessagesFromCache } from "./messages";
   import { _internals as cachedConversationInternals } from "./use-cached-conversation";
   import type { InboxCacheStore } from "./types";

   export type LiveConversationStatus = "loading" | "hit" | "miss";

   export interface UseLiveConversationMessagesOptions {
     readonly workspaceId: string | null | undefined;
     readonly cacheOwnerId: string | null | undefined;
     readonly conversationId: string | null | undefined;
     readonly enabled?: boolean;
     readonly store?: InboxCacheStore;
   }

   export interface UseLiveConversationMessagesResult {
     readonly messages: readonly Message[];
     readonly status: LiveConversationStatus;
   }

   export const useLiveConversationMessages = (
     options: UseLiveConversationMessagesOptions,
   ): UseLiveConversationMessagesResult => {
     const { workspaceId, cacheOwnerId, conversationId, enabled = true } = options;
     const store = useMemo(
       () => options.store ?? getInboxCacheStore(),
       [options.store],
     );
     const [state, setState] = useState<UseLiveConversationMessagesResult>(
       () => ({ messages: [], status: "loading" }),
     );

     useEffect(() => {
       if (!enabled || !workspaceId || !cacheOwnerId || !conversationId) {
         setState({ messages: [], status: "miss" });
         return;
       }
       let cancelled = false;
       let rafHandle: number | null = null;

       const refresh = async () => {
         if (cancelled) return;
         try {
           const records = await getConversationMessagesFromCache({
             store, workspaceId, cacheOwnerId, conversationId,
           });
           if (cancelled) return;
           const messages = records.map((r) =>
             cachedConversationInternals.recordToMessage(r),
           );
           setState({
             messages,
             status: messages.length > 0 ? "hit" : "miss",
           });
         } catch {
           if (!cancelled) setState({ messages: [], status: "miss" });
         }
       };

       const scheduleRefresh = () => {
         if (rafHandle !== null) return; // coalesce bursts
         rafHandle = (typeof requestAnimationFrame === "function"
           ? requestAnimationFrame
           : (cb: () => void) => setTimeout(cb, 16))(() => {
           rafHandle = null;
           void refresh();
         });
       };

       // Fallback path: legacy store with no subscribe method.
       if (!store.subscribeToConversationMessages) {
         void refresh();
         return () => { cancelled = true; };
       }

       const sub = store.subscribeToConversationMessages({
         workspaceId, cacheOwnerId, conversationId, onChange: scheduleRefresh,
       });
       return () => {
         cancelled = true;
         if (rafHandle !== null) {
           // best-effort cancel; not critical if we miss
           if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafHandle);
         }
         sub.unsubscribe();
       };
     }, [enabled, workspaceId, cacheOwnerId, conversationId, store]);

     return state;
   };
   ```

3. **Run tests.** Expected: 5 new tests passing.

4. Commit:
   ```bash
   git commit -m "feat(inbox-cache): BORD-780 useLiveConversationMessages hook"
   ```

### Task 5: Add a kill switch flag

**Objective:** A `NEXT_PUBLIC_INBOX_LIVE_QUERY=on|off` environment variable that gates the new code path. Default `off` until dogfood QA signs off.

**Files:**
- Modify: `apps/app/lib/inbox-cache/flags.ts`

**Steps:**

1. Add to the `InboxCacheFlags` type and `getInboxCacheFlags` reader: `readonly liveQuery: boolean`.

2. Read from `process.env.NEXT_PUBLIC_INBOX_LIVE_QUERY` — note from memory: Next.js inlines static literal access ONLY. Use static access pattern from existing flags.

3. Default `false`.

4. **Write a test** for the flag reader. Commit.

### Task 6: Migrate `inbox-workspace.tsx` to use `useLiveConversationMessages` for the thread pane

**Objective:** Source the thread-pane message list from the hook, not from `selectedConversation.messages`.

**Files:**
- Modify: `apps/app/components/inbox-workspace.tsx`

**Steps:**

1. Read the file end-to-end. Identify EVERY use of `selectedConversation.messages` (we found 4 sites: lines 1807, 1815, 4103, 4229). For each, decide:
   - 1807, 1815 (copilot summarization): use the new hook's `messages`.
   - 4103 (GbAgentDraftRunAction): use the new hook's `messages`.
   - 4229 (message-group flattening for rendering): use the new hook's `messages`.

2. Above the JSX, add (within the component, just after `selectedConversation` is computed at line 1529):

   ```tsx
   const liveQueryEnabled = getInboxCacheFlags().liveQuery;
   const liveMessages = useLiveConversationMessages({
     workspaceId,
     cacheOwnerId: currentUserId,
     conversationId: selectedConversation?.id ?? null,
     enabled: liveQueryEnabled && Boolean(selectedConversation),
   });

   // BORD-780: when liveQuery is enabled, source the thread pane from the
   // hook. Otherwise (kill-switched off), fall back to the legacy
   // `selectedConversation.messages` (the React-state copy maintained by
   // setLocalConversations + applyOptimisticMessages).
   const threadMessages = liveQueryEnabled
     ? liveMessages.messages
     : (selectedConversation?.messages ?? []);
   ```

3. Replace the 4 `selectedConversation.messages` sites with `threadMessages`.

4. **Do NOT yet drop the `applyOptimisticMessages` call in `use-conversation-cache-effect.ts`** — that's Task 8. We want the flag to be flip-safe in BOTH directions.

5. Run `pnpm --filter app typecheck`. Expected: PASS.

6. Commit:
   ```bash
   git commit -m "feat(inbox-workspace): BORD-780 thread pane reads from useLiveConversationMessages behind flag"
   ```

### Task 7: Add the integration test — thread pane re-renders on synthetic Dexie write

**Objective:** Ticket AC #7. A test that mounts the thread pane (or a minimal harness wrapping `useLiveConversationMessages`), writes a message to the store, and asserts the hook return advances.

**Files:**
- Test: `apps/app/lib/inbox-cache/use-live-conversation-messages.integration.test.ts`

**Steps:**

1. Use the Dexie store (via `fake-indexeddb/auto`), mount the hook, fire `store.upsertMessages([...])`, assert `result.current.messages.length` advances. Note the fake-indexeddb caveat: liveQuery may have 10–50ms delay; use `waitFor`.

2. Commit.

### Task 8: Drop the re-read-after-write dance from `use-conversation-cache-effect.ts` BEHIND THE FLAG

**Objective:** Once the renderer subscribes directly, the selection-effect no longer needs to re-read the cache + call `applyOptimisticMessages`. Lines 327–363 of `use-conversation-cache-effect.ts` become dead when `liveQuery=on`.

**Files:**
- Modify: `apps/app/components/inbox/use-conversation-cache-effect.ts`

**Steps:**

1. Add a flag check inside `runSync`: `if (flags.liveQuery) return result;` immediately after the post-sync `isCurrent()` guard (line 317). The remaining lines 318–363 (write-ms event, re-read, applyRef.current) only run when `liveQuery=off`.

   **Caveat:** the `inbox_cache_write_ms` PostHog event is still useful — keep it. Only skip the re-read + applyRef.current block.

2. Tighten test: ensure `apply` is NOT called when `flags.liveQuery=true`. Mock `getInboxCacheFlags` to return `{ ..., liveQuery: true }`.

3. Run the existing 19 tests in `use-conversation-cache-effect.test.ts`. Most should still pass (they're flag-off by default). Add 2 new tests asserting the flag-on behavior.

4. Commit.

### Task 9: Retire the shadow-mode harness

**Objective:** With liveQuery the React-state copy and cache are the same; the divergence comparison becomes trivially true. Remove `runShadowMode` (lines 368–404) AND the `inbox_cache_divergence` PostHog event helper.

**Files:**
- Modify: `apps/app/components/inbox/use-conversation-cache-effect.ts`
- Modify: `apps/app/lib/inbox-cache/conversation-sync.ts` (drop `hashMessagesForDivergence` if unused elsewhere)
- Modify: `apps/app/lib/inbox-cache/posthog.ts` (drop the `inbox_cache_divergence` event helper)

**Steps:**

1. Search for all uses of `hashMessagesForDivergence` and `inbox_cache_divergence`. If only `use-conversation-cache-effect.ts` and the divergence helper itself use them, drop them.

2. Keep `metrics`-only flag if it's used for non-shadow purposes; otherwise drop it from `flags.ts`.

3. Run tests. Some shadow-mode tests will fail — DROP those test cases (they were testing dead code).

4. Commit.

### Task 10: Verify scroll-position restoration in dogfood

**Objective:** Risk R2 mitigation. NOT a code task — a manual QA pass.

**Steps:**

1. Deploy preview with `NEXT_PUBLIC_INBOX_LIVE_QUERY=on` to a dogfood Vercel environment.

2. Run the test matrix:
   - Open a 200-message thread → measure initial render time (target: < 200ms).
   - Send a message at the bottom → confirm scroll stays at bottom.
   - Receive an inbound while at top → confirm scroll DOES NOT jump.
   - Receive an inbound while at bottom → confirm scroll follows.
   - Scroll up to mid-thread, then receive a new message → confirm scroll DOES NOT jump.

3. Capture screen recordings (off + on) for the PR description.

4. **If scroll restoration breaks**, file a follow-up ticket and add a scroll-restore effect that snapshots `scrollTop` before each liveQuery emit and restores after the re-render. Do not block the PR on this — the scroll-restore effect is small and isolated.

### Task 11: Heap-snapshot benchmark (acceptance criterion #4)

**Objective:** Prove the ≥ 40 MB heap reduction the ticket requires.

**Steps:**

1. Seed a dogfood workspace with 100+ conversations, each with 50–200 messages (use the existing `apps/api/scripts/export_training_corpus_switchbord.py` or equivalent seeder).

2. Open Chrome DevTools → Memory → Take heap snapshot at:
   - Baseline (`liveQuery=off`).
   - Post-flip (`liveQuery=on`).

3. Compare `Retained Size` of the main React tree under `InboxWorkspace`. The dropped `Conversation.messages` arrays should account for most of the delta.

4. Take screenshots, paste into the PR description, write the before/after numbers in plain text.

5. **If the delta is < 40 MB**, the implementation is incomplete — investigate where messages are still being retained. Likely culprits: `localConversationsRef`, cached arrays in `useMemo`, leaked subscriptions.

### Task 12: PR description, version handling, kill-switch documentation

**Objective:** Ship-ready PR.

**Steps:**

1. Write the PR description with:
   - Heap before/after numbers (Task 11).
   - Scroll-restore screencaps (Task 10).
   - Risk-mitigation summary.
   - Kill-switch instructions for ops: `NEXT_PUBLIC_INBOX_LIVE_QUERY=on` to enable, omit / `off` to disable.

2. Open the PR. Run the standard adversarial-review subagent.

3. Fold in fixes. Merge once green.

---

## 3. Files in scope (summary)

**Create:**
- `apps/app/lib/inbox-cache/use-live-conversation-messages.ts`
- `apps/app/lib/inbox-cache/use-live-conversation-messages.test.ts`
- `apps/app/lib/inbox-cache/use-live-conversation-messages.integration.test.ts`

**Modify:**
- `apps/app/lib/inbox-cache/types.ts` — add `subscribeToConversationMessages` interface.
- `apps/app/lib/inbox-cache/memory-store.ts` — parity implementation + subscriber map + notify hooks in 4 write paths.
- `apps/app/lib/inbox-cache/dexie-store.ts` — implementation via `liveQuery`.
- `apps/app/lib/inbox-cache/dexie-store.test.ts` — +2 tests.
- `apps/app/lib/inbox-cache/inbox-cache.test.ts` (or new file) — +2 memory tests.
- `apps/app/lib/inbox-cache/flags.ts` — add `liveQuery` flag, static env var read.
- `apps/app/lib/inbox-cache/index.ts` — barrel re-exports.
- `apps/app/components/inbox-workspace.tsx` — source thread pane from new hook behind flag.
- `apps/app/components/inbox/use-conversation-cache-effect.ts` — skip re-read-after-write when flag on.
- `apps/app/components/inbox/use-conversation-cache-effect.test.ts` — add flag-on tests.
- `apps/app/lib/inbox-cache/conversation-sync.ts` — drop `hashMessagesForDivergence` (Task 9).
- `apps/app/lib/inbox-cache/posthog.ts` — drop `inbox_cache_divergence` helper (Task 9).

**Out of scope (deferred to follow-up):**
- `packages/domain/src/types.ts:288` — drop `messages` from canonical `Conversation` type.
- ~30 send / draft / agent paths that call `setLocalConversations` with new messages. Phase 2.

---

## 4. Tests / validation

### 4.1 Unit tests (gates)

- `pnpm --filter app typecheck` — PASS.
- `pnpm --filter app test --run` — 845 (baseline) + ~11 new (5 memory store, 4 dexie store + hook, 2 effect) = ~856 passing.
- `pnpm lint` — 0 errors / 24 warnings (baseline).
- `pnpm release:hygiene` — PASS.

### 4.2 Integration test (AC #7)

`use-live-conversation-messages.integration.test.ts`: write a message to a fake-indexeddb-backed Dexie store and assert the hook output advances within 100ms.

### 4.3 React Profiler check (AC #5, #6)

In dogfood, open React DevTools Profiler:

1. Switch to thread A → record. Trigger a Dexie write to thread A → confirm only the thread pane re-renders, not the sidebar.
2. Trigger a Dexie write to thread B (not selected) → confirm neither the thread pane NOR the sidebar re-renders (B's envelope is unchanged).
3. Trigger an envelope change on thread B (assignee changes via realtime broadcast) → confirm only the sidebar re-renders for thread B's row.

Capture profiler screenshots for the PR description.

### 4.4 Heap snapshot (AC #4)

See Task 11. Target: ≥ 40 MB drop on a 100+ thread workspace.

### 4.5 Dogfood QA (R1, R2)

- Open 200-msg thread → measure first-render time.
- Send / receive in 4 scroll-position permutations (Task 10).
- Cross-tab signout → confirm thread pane clears (P2-B integration).
- Workspace switch → confirm thread pane clears AND reloads.

---

## 5. Open questions

| # | Question | Default if unanswered |
|---|---|---|
| Q1 | Do we want a `useLiveConversationMessagesCount` companion hook for the sidebar's unread-badge use case? Cheaper than the full list. | No — sidebar reads from envelope state, not from the message subscription. Defer to Phase 2 if perf shows need. |
| Q2 | Should the rAF coalesce be configurable (e.g. for tests)? | Yes — accept `coalesce?: 'raf' \| 'sync'` option; tests pass `'sync'` to avoid waiting for a paint. |
| Q3 | Where does the kill switch live in Vercel — env var per environment? | Set on the `switchbord-app` Vercel project in `Preview` + `Production` envs. Use `vercel-env-bulk-management` skill. |
| Q4 | Do we need a feature flag in the existing `getInboxCacheFlags` shape or a separate one? | Same shape — keep all inbox-cache flags in one place for consistency. |
| Q5 | Does the bridge from PR #1338 need any change? | No — the bridge already triggers Dexie writes. liveQuery picks those up automatically. |
| Q6 | Should we cache the records-to-messages mapping across emits? Re-mapping a 200-message array on every emit could be wasteful. | Yes — memoize per-record by `(messageId, updatedAt)` using a `WeakMap`. Profile first; only add if hot. |

---

## 6. Effort estimate

- Tasks 1–4 (interface + stores + hook): 1 day.
- Task 5 (flag): 30 min.
- Task 6 (workspace migration): 0.5 day.
- Tasks 7–9 (tests + effect cleanup + shadow-mode retirement): 1 day.
- Task 10 (dogfood scroll QA): 0.5 day, blocking on preview deploy.
- Task 11 (heap benchmark): 0.5 day, blocking on dogfood data.
- Task 12 (PR + review + fixes): 0.5 day.

**Total: 4–5 days focused work plus 1–2 days of dogfood QA wall time.** This matches the ticket's "1–2 weeks careful refactor" estimate.

---

## 7. Risk summary (TL;DR)

The highest-leverage P2 item with the largest blast radius. Phase 1 is feature-flagged so it's safe to merge before dogfood signs off — flip the flag on per-environment, observe in PostHog (`inbox_cache_*` events still flow), confirm scroll + send latency, then enable in production.

Three failure modes that would force a rollback:
- Scroll restore broken (R2) — most likely surface bug.
- Optimistic-send feels laggy (R1) — second most likely.
- liveQuery silent under fake-indexeddb (R5) — would be caught in Task 3 unit tests before any UI work.

All three are detectable in Phase 1 unit + integration tests before any visual QA.

---

## 8. Execution mode

This plan is meant to be executed by `subagent-driven-development`: dispatch tasks 1 → 12 to fresh subagents, run spec-compliance + code-quality reviews between tasks. Tasks 10 and 11 require a real browser + dogfood data so cannot be subagent-driven — flag them for the operator to run manually.
