# Inbox local cache: Dexie + compound indexes follow-up (BORD-523)

Date: 2026-05-01
Status: Phase 1 follow-up planning artifact only
Owner scope: Inbox performance / offline-tolerant local cache

## Why this follow-up exists

The Phase 0 architecture decision (BORD-509, see
`planning/design/2026-05-01-inbox-local-cache-architecture.md`) explicitly
recommended Dexie.js. Quoting the original verbatim:

> Recommendation: use Dexie.js for the Inbox local cache.
>
> - Dexie gives an ergonomic, well-maintained IndexedDB wrapper with versioned
>   schema migrations, transactions, `bulkPut`, compound indexes, and typed table
>   APIs.
> - The Inbox cache needs normalized stores and compound queries such as:
>   - conversations by `(cacheOwnerId, workspaceId, lastMessageAt)`
>   - messages by `(cacheOwnerId, workspaceId, conversationId, createdAt, id)`
>   - messages by `(cacheOwnerId, workspaceId, conversationId, clientMessageId)`
>   - sync state by `(cacheOwnerId, workspaceId, conversationId, stream)`
> - Dexie supports those access patterns directly without forcing manual cursor
>   plumbing in each call site.
> - Dexie transactions allow atomic conversation + message + watermark writes for
>   realtime and delta sync reconciliation.

PR #921 (BORD-510, "Cache primitives and Dexie schema") landed the
`InboxCacheStore` interface, the in-memory implementation, the prune/clear
flows, and tests, but it did **not** land Dexie. It instead shipped a
hand-rolled IndexedDB adapter at
`apps/app/lib/inbox-cache/idb-store.ts` that:

- Uses single-field secondary indexes only (`byScope`, `byConversation`,
  `byClientMessageId`, `byCreatedAt`, `byLastMessageAt`). No compound key path
  exists in the database, so every multi-attribute query is forced through a
  scan + JS-side filter.
- Hard-codes `DB_VERSION = 1` at
  `apps/app/lib/inbox-cache/idb-store.ts:15` with no upgrade callback for
  future versions, no `INBOX_CACHE_SCHEMA_VERSION` cross-check, and no clear
  path between schema bumps and on-disk reality.
- Performs JS-side post-filtering in every read. For example,
  `IndexedDBInboxCacheStore.getConversationMessages` at
  `apps/app/lib/inbox-cache/idb-store.ts:87` calls
  `getAllByIndex("messages", "byConversation", conversationKey(scope))` and
  then `records.filter((record) => inConversationScope(record, scope))`.
  `getMessages` at
  `apps/app/lib/inbox-cache/idb-store.ts:98` and `getConversations` at
  `apps/app/lib/inbox-cache/idb-store.ts:109` follow the same pattern. The
  filter is technically redundant given the way `scopeKey` and
  `conversationKey` are constructed in
  `apps/app/lib/inbox-cache/keys.ts`, which is itself a smell: the adapter
  cannot trust its own indexes.
- Has no range-scan reader. All readers materialize the entire result set into
  memory, then `sortMessages` (in
  `apps/app/lib/inbox-cache/messages.ts:102`) sorts in JS with a
  `localeCompare` chain on `createdAt` then `messageId`. With long threads
  this defeats the cache's purpose: you pay an O(N) IndexedDB read + an O(N
  log N) JS sort just to render the most recent page.
- Has no clientMessageId enforcement at the storage layer. The adapter manually
  reconciles duplicates inside `upsertMessages` (`idb-store.ts:46`) by reading
  the `byClientMessageId` index, deleting matches, then putting the new row.
  This is racy across concurrent transactions and does not enforce uniqueness.
- Has no schema-bump-to-wipe coupling.
  `INBOX_CACHE_SCHEMA_VERSION` is exported from
  `apps/app/lib/inbox-cache/types.ts:1` but never compared against persisted
  metadata. If we ever change the on-disk shape (e.g. add a compound key) the
  adapter will silently surface mixed-version rows.

In short: PR #921 satisfied the BORD-510 acceptance checklist for "primitives
and tests", but it diverged from the Phase 0 storage decision. BORD-523 is the
follow-up that brings the adapter back in line with the documented
architecture before we layer write-through (BORD-511), delta sync (BORD-512),
cached-first reads (BORD-513), or realtime reconciliation (BORD-514) on top of
it. We do not want to attempt those slices on a hand-rolled adapter that
already needs replacement, and we do not want a rip-and-replace migration
later when consumer call sites are wired up.

## Goal and non-goals

### Goal

Replace `IndexedDBInboxCacheStore` with a Dexie-backed implementation that
honors the Phase 0 schema, exposes real compound primary keys and secondary
indexes, supports range-scan reads with no JS-side post-filter, and ties
schema version bumps to a deterministic clear of the affected workspace +
operator scope.

### Non-goals

- No new consumer call sites. `upsertConversations`, `upsertMessages`,
  `getConversationMessagesFromCache`, `getLatestMessageWatermark`,
  `clearWorkspaceCache`, and `pruneWorkspaceCache` keep their public
  signatures.
- No production behavior change. The cache is still gated behind
  `inboxLocalCacheEnabled` (proposed in Phase 0) and there is still no
  read path from React state. This PR continues to be infrastructure-only.
- No schema redesign. The compound indexes here come straight from the Phase
  0 "Local schema draft" section. We do not add any new tables.
- No persistence of binary media, no offline send guarantee, no write-through
  seeding from SSR/list/id-refresh payloads. Those remain BORD-511+.
- No replacement of Supabase as source of truth. Dexie is still a
  per-operator, per-workspace, read-through/write-through cache.
- No bundle size regression on non-inbox routes. Dexie is dynamically
  imported only when `createDefaultInboxCacheStore()` is called and
  `indexedDB` is available.

## Dexie schema and indexes

The Dexie schema is the literal translation of the Phase 0 "Local schema
draft" section into a `db.version(N).stores({...})` map. Every store uses a
compound primary key (`&[...]`) so the database itself enforces scope and
identity, and every multi-attribute read is backed by a real compound
secondary index. There is no JS-side post-filter required at any read site.

```ts
// apps/app/lib/inbox-cache/dexie-store.ts

import Dexie, { type Table } from "dexie";
import type {
  InboxCacheConversationRecord,
  InboxCacheMessageRecord,
  InboxCacheMetadataRecord,
  InboxCacheSyncStateRecord,
} from "./types";

export const INBOX_CACHE_DB_NAME = "switchbord-inbox-cache";
export const INBOX_CACHE_DB_VERSION = 1;

export class InboxCacheDexie extends Dexie {
  conversations!: Table<InboxCacheConversationRecord, [string, string, string]>;
  messages!: Table<
    InboxCacheMessageRecord,
    [string, string, string, string]
  >;
  sync_state!: Table<
    InboxCacheSyncStateRecord,
    [string, string, string, string]
  >;
  cache_metadata!: Table<
    InboxCacheMetadataRecord,
    [string, string, string]
  >;

  constructor() {
    super(INBOX_CACHE_DB_NAME);
    this.version(INBOX_CACHE_DB_VERSION).stores({
      conversations: [
        "&[cacheOwnerId+workspaceId+conversationId]",
        "[cacheOwnerId+workspaceId+lastMessageAt]",
        "[cacheOwnerId+workspaceId+status+lastMessageAt]",
        "[cacheOwnerId+workspaceId+assignmentStatus+lastMessageAt]",
        "[cacheOwnerId+workspaceId+archivedAt+lastMessageAt]",
        "[cacheOwnerId+workspaceId+updatedAt]",
        "scopeKey",
      ].join(", "),
      messages: [
        "&[cacheOwnerId+workspaceId+conversationId+id]",
        "[cacheOwnerId+workspaceId+conversationId+createdAt+id]",
        "[cacheOwnerId+workspaceId+conversationId+clientMessageId]",
        "[cacheOwnerId+workspaceId+conversationId+providerMessageId]",
        "[cacheOwnerId+workspaceId+conversationId+deliveryStatus+createdAt]",
        "[cacheOwnerId+workspaceId+updatedAt]",
        "scopeKey",
      ].join(", "),
      sync_state: [
        "&[cacheOwnerId+workspaceId+conversationId+stream]",
        "[cacheOwnerId+workspaceId+stream]",
        "[cacheOwnerId+workspaceId+lastSyncedAt]",
        "scopeKey",
      ].join(", "),
      cache_metadata: [
        "&[cacheOwnerId+workspaceId+kind]",
        "[cacheOwnerId+workspaceId+schemaVersion]",
        "[cacheOwnerId+lastAccessedAt]",
        "scopeKey",
      ].join(", "),
    });
  }
}
```

Notes on the translation:

- Primary keys are written `&[...]` so Dexie enforces uniqueness at the
  IndexedDB layer. The current `idb-store.ts` uses a synthetic `key` string;
  Dexie compound keys remove the need for that field. We keep `key` and
  `scopeKey` as denormalized columns during the transition (the existing
  records in `apps/app/lib/inbox-cache/types.ts` already populate them) so we
  do not have to change every writer in
  `apps/app/lib/inbox-cache/conversations.ts` and
  `apps/app/lib/inbox-cache/messages.ts` in the same PR.
- `scopeKey` remains as a single-field secondary index purely for the prune
  path in `apps/app/lib/inbox-cache/prune.ts`, which today calls
  `store.getMessages(scope)` and `store.getConversations(scope)`. With Dexie
  we will migrate that to a compound `where('[cacheOwnerId+workspaceId+...]')`
  range scan, but keeping `scopeKey` for one release gives us a safe rollback
  path.
- `[cacheOwnerId+workspaceId+...]` ordering matches the Phase 0 design and the
  way every call site already constructs scope: workspace + operator first,
  then the conversation/time discriminators. Dexie's compound index lookup
  cost is proportional to the prefix you supply, so reads that only know
  `(cacheOwnerId, workspaceId)` still use the same index.

### Index rationale

Every compound index above is justified by a specific read pattern that
either exists today on `IndexedDBInboxCacheStore` or is named in the BORD-509
delta sync section:

`conversations`

- `&[cacheOwnerId+workspaceId+conversationId]` — primary key. Replaces the
  current synthetic `key` in
  `apps/app/lib/inbox-cache/idb-store.ts:254`. Used by id-refresh and
  cached-first selected conversation reads.
- `[cacheOwnerId+workspaceId+lastMessageAt]` — list page render. Replaces
  the current `byLastMessageAt` single-field index with a scoped variant so
  we never have to filter cross-workspace results.
- `[cacheOwnerId+workspaceId+status+lastMessageAt]` — open vs closed list
  filters. Already used in `InboxWorkspace`'s status pivots.
- `[cacheOwnerId+workspaceId+assignmentStatus+lastMessageAt]` — assignment
  pivots. Future Phase 4 work, but the index is cheap and the schema is
  expensive to bump later.
- `[cacheOwnerId+workspaceId+archivedAt+lastMessageAt]` — archived list
  fetches. Drives the existing `archivedOnly=1` route variant referenced in
  the Phase 0 doc lines 87–98.
- `[cacheOwnerId+workspaceId+updatedAt]` — reconciliation watermark for
  BORD-514 broadcast events.

`messages`

- `&[cacheOwnerId+workspaceId+conversationId+id]` — primary key. Encodes the
  Phase 0 invariant "scope + conversation + server id is unique". Today the
  same uniqueness is faked by string-concatenated `key` in
  `apps/app/lib/inbox-cache/keys.ts:15`.
- `[cacheOwnerId+workspaceId+conversationId+createdAt+id]` — the
  range-scan reader index (next section). Used by both initial render and
  paginated older-message fetch (BORD-512 before-cursor).
- `[cacheOwnerId+workspaceId+conversationId+clientMessageId]` —
  optimistic-send reconciliation. Replaces the current racy reconciliation in
  `apps/app/lib/inbox-cache/idb-store.ts:46-72`.
- `[cacheOwnerId+workspaceId+conversationId+providerMessageId]` — webhook
  / realtime reconciliation. BORD-514.
- `[cacheOwnerId+workspaceId+conversationId+deliveryStatus+createdAt]` —
  failed-send queue rendering. BORD-515 surface, but the index is cheap.
- `[cacheOwnerId+workspaceId+updatedAt]` — workspace-wide watermark.

`sync_state`

- `&[cacheOwnerId+workspaceId+conversationId+stream]` — primary key. The
  current adapter uses a single `byConversation` unique index in
  `apps/app/lib/inbox-cache/idb-store.ts:271` and effectively allows only
  one stream per conversation. The Phase 0 design needs four streams
  (`conversation-list`, `selected-messages`, `older-messages`, `realtime`),
  so this is a real correctness fix, not just performance.
- `[cacheOwnerId+workspaceId+stream]` — list-level watermark scans.
- `[cacheOwnerId+workspaceId+lastSyncedAt]` — staleness sweep for the prune
  path.

`cache_metadata`

- `&[cacheOwnerId+workspaceId+kind]` — one row per metadata kind per scope.
- `[cacheOwnerId+workspaceId+schemaVersion]` — schema-bump detection (next
  section).
- `[cacheOwnerId+lastAccessedAt]` — quota / least-recently-used eviction
  across workspaces for the same operator.

## New range-scan reader API

The single biggest change vs `IndexedDBInboxCacheStore` is that messages can
be read by a typed range-scan, with no `getAll().filter()` step and no JS
sort. The store interface gains one method:

```ts
// apps/app/lib/inbox-cache/types.ts

export interface MessagePageCursor {
  readonly createdAt: string;
  readonly id: string;
}

export interface GetMessagesPageInput extends ConversationScope {
  readonly after?: MessagePageCursor | null;
  readonly before?: MessagePageCursor | null;
  readonly limit: number;
}

export interface GetMessagesPageResult {
  readonly messages: readonly InboxCacheMessageRecord[];
  readonly hasMore: boolean;
  readonly nextAfter: MessagePageCursor | null;
  readonly nextBefore: MessagePageCursor | null;
}

export interface InboxCacheStore {
  // ... existing methods unchanged
  getMessagesPage(input: GetMessagesPageInput): Promise<GetMessagesPageResult>;
}
```

The Dexie implementation uses a single compound key range against the
`[cacheOwnerId+workspaceId+conversationId+createdAt+id]` index:

```ts
// apps/app/lib/inbox-cache/dexie-store.ts

async getMessagesPage(input: GetMessagesPageInput): Promise<GetMessagesPageResult> {
  const { workspaceId, cacheOwnerId, conversationId, after, before, limit } = input;

  // Tuple shape matches the index:
  //   [cacheOwnerId, workspaceId, conversationId, createdAt, id]
  const lower: [string, string, string, string, string] = after
    ? [cacheOwnerId, workspaceId, conversationId, after.createdAt, after.id]
    : [cacheOwnerId, workspaceId, conversationId, "", ""];
  const upper: [string, string, string, string, string] = before
    ? [cacheOwnerId, workspaceId, conversationId, before.createdAt, before.id]
    : [cacheOwnerId, workspaceId, conversationId, "\uffff", "\uffff"];

  const includeLower = !after; // exclusive when paging forward
  const includeUpper = !before; // exclusive when paging backward

  const collection = this.db.messages
    .where("[cacheOwnerId+workspaceId+conversationId+createdAt+id]")
    .between(lower, upper, includeLower, includeUpper)
    .limit(limit + 1);

  const rows = await collection.toArray();
  const hasMore = rows.length > limit;
  const messages = hasMore ? rows.slice(0, limit) : rows;
  const last = messages[messages.length - 1];
  const first = messages[0];

  return {
    messages,
    hasMore,
    nextAfter: last ? { createdAt: last.createdAt, id: last.messageId } : null,
    nextBefore: first ? { createdAt: first.createdAt, id: first.messageId } : null,
  };
}
```

Properties:

- The result is already in `(createdAt, id)` ascending order. No JS sort, no
  `localeCompare` chain, no `[...messages].sort(...)` allocation.
- The cursor is a `(createdAt, id)` tuple, exactly matching the
  `afterWatermark` / `beforeCursor` shape proposed in the Phase 0 doc's
  `sync_state` table. The same cursor that travels through the message delta
  API (BORD-512) is also a Dexie key prefix.
- Pagination is exclusive on the supplied side and inclusive on the open end,
  so `after` and `before` cursors compose without off-by-one duplicates.
- `limit + 1` is read deliberately so `hasMore` is decidable in a single
  IndexedDB call.
- The empty-string `""` lower bound and `"\uffff"` upper bound are safe
  because the discriminating fields are ISO-8601 timestamps and UUID-shaped
  ids; both are inside the `[\u0001, \uffff]` Unicode range Dexie compares
  by.

The existing `getConversationMessages(scope)` becomes a thin wrapper around
`getMessagesPage({ scope, limit: Number.MAX_SAFE_INTEGER })`, preserving
backwards compatibility for `getConversationMessagesFromCache` in
`apps/app/lib/inbox-cache/messages.ts:64` so that no caller breaks during
the migration.

## Schema bump and wipe

Today there is no relationship between `INBOX_CACHE_SCHEMA_VERSION` (in
`apps/app/lib/inbox-cache/types.ts:1`) and what is on disk. If a future PR
bumps the constant from `1` to `2`, the adapter will keep reading
version-1-shaped rows and silently mix shapes. BORD-523 closes that gap.

Algorithm, executed on first `createDefaultInboxCacheStore()` call per (cacheOwnerId, workspaceId) scope:

1. Open the Dexie database. Dexie's own version migration handles
   IndexedDB-level schema diffs (adding/removing compound indexes). That is
   not the bump we are guarding against; this guard is for **application
   schema** changes, e.g. adding a new normalized field to
   `InboxCacheMessageRecord`.
2. Read `cache_metadata` for `[cacheOwnerId, workspaceId, "database"]`.
3. If no row exists, write a fresh row with
   `schemaVersion = INBOX_CACHE_SCHEMA_VERSION`,
   `createdAt = nowIso()`,
   `lastAccessedAt = nowIso()`. Done.
4. If a row exists and `row.schemaVersion === INBOX_CACHE_SCHEMA_VERSION`,
   update `lastAccessedAt` and proceed.
5. If a row exists and
   `row.schemaVersion !== INBOX_CACHE_SCHEMA_VERSION`:
   - Block all reads. The store keeps a `Promise<void>` "ready gate" that
     every public method awaits. This is necessary because cached-first
     selected conversation render (BORD-513) cannot tolerate a half-wiped
     read.
   - Run `clearWorkspace({ cacheOwnerId, workspaceId })` using the existing
     primitive in `apps/app/lib/inbox-cache/prune.ts:16`.
   - Write a fresh metadata row with the new schema version.
   - Emit a single PostHog event:

     ```ts
     posthog.capture("inbox_cache_clear", {
       workspace_id: workspaceId,
       cache_owner_id_hash: hash(cacheOwnerId),
       clear_reason: "schema_bump",
       previous_schema_version: row.schemaVersion,
       next_schema_version: INBOX_CACHE_SCHEMA_VERSION,
     });
     ```

     `clear_reason` matches the Phase 0 metrics naming convention and the
     `cache_metadata.kind = "clear-event"` row written by the same
     transaction. The same event is reused for `clear_reason="manual"`
     (settings UI) and `clear_reason="quota"` (BORD-516) later, so
     dashboards built now keep working.
   - Resolve the ready gate.
6. Subsequent calls in the same browser tab fast-path on the resolved gate.

Important: the wipe is per `(cacheOwnerId, workspaceId)` scope, not the entire
database. Two operators on the same machine, or one operator across two
workspaces, do not blow away each other's caches when only one of them
upgrades the app build. The compound primary keys make this trivial because
every record already encodes its scope.

## Adapter migration path (PR breakdown)

The intent is to land BORD-523 as one PR, but it is structured as five
clearly-reviewable steps so that a reviewer can follow each commit independently.

### Step 1 — Add the dexie dependency

- Add `"dexie": "^4.0.0"` to `apps/app/package.json` under `dependencies`.
  Dexie 4 is stable, ships ESM, and supports the `&[a+b]` compound primary
  key syntax we rely on. (Dexie 3 also supports compound keys but lacks the
  ESM build that Next.js 15 prefers.)
- Run `pnpm install --no-frozen-lockfile` from the repo root to update
  `pnpm-lock.yaml`. Pitfall: do **not** run `pnpm install` inside
  `apps/app/`. The lockfile lives at the workspace root and the regular
  `pnpm install` command will fail in CI with `ERR_PNPM_OUTDATED_LOCKFILE`
  if the lockfile was regenerated against a different working directory.
- Verify the lockfile diff is limited to `dexie` and its zero runtime
  dependencies. Dexie has no transitive runtime deps (it ships its own
  Promise polyfill internally), so the diff should be small.

### Step 2 — Introduce `DexieInboxCacheStore`

- New file: `apps/app/lib/inbox-cache/dexie-store.ts`. It exports
  `class DexieInboxCacheStore implements InboxCacheStore` and the
  `InboxCacheDexie` Dexie subclass shown above.
- Implements every existing method of `InboxCacheStore` plus the new
  `getMessagesPage` reader.
- All writes go through `db.transaction("rw", [tables], async () => { ... })`
  so that conversation + message + sync_state + metadata writes are atomic.
  This was not possible in `idb-store.ts` because the existing
  `withTransaction` helper at
  `apps/app/lib/inbox-cache/idb-store.ts:193` is single-store.
- `upsertMessages` uses `db.messages.bulkPut(records)` instead of the
  per-row `store.put(record)` loop in
  `apps/app/lib/inbox-cache/idb-store.ts:46-72`. The clientMessageId
  reconciliation moves to a single
  `db.messages.where('[cacheOwnerId+workspaceId+conversationId+clientMessageId]').equals(...).delete()`
  call before the `bulkPut`, all inside the same `rw` transaction. This is
  both faster and race-free.
- `getConversationMessages` becomes a `getMessagesPage` wrapper as described
  above. There is no JS-side `inConversationScope` filter anywhere in this
  file. If a reviewer can grep for `inConversationScope` or
  `inScope` and find a hit, that is a regression.

### Step 3 — Wire `createDefaultInboxCacheStore()` to Dexie

`apps/app/lib/inbox-cache/idb-store.ts:25` currently selects the implementation:

```ts
export const createDefaultInboxCacheStore = (): InboxCacheStore => {
  if (!isIndexedDBAvailable()) {
    return createMemoryInboxCacheStore();
  }
  return new IndexedDBInboxCacheStore();
};
```

This factory is moved to a new file
`apps/app/lib/inbox-cache/create-store.ts` so that `idb-store.ts` can be
deleted in step 4 without dangling imports. The new factory uses a dynamic
import:

```ts
// apps/app/lib/inbox-cache/create-store.ts

import { createMemoryInboxCacheStore } from "./memory-store";
import type { InboxCacheStore } from "./types";

export const isIndexedDBAvailable = () =>
  typeof globalThis !== "undefined" &&
  "indexedDB" in globalThis &&
  globalThis.indexedDB !== undefined &&
  globalThis.indexedDB !== null;

export const createDefaultInboxCacheStore = (): InboxCacheStore => {
  if (!isIndexedDBAvailable()) {
    return createMemoryInboxCacheStore();
  }
  return createLazyDexieInboxCacheStore();
};

const createLazyDexieInboxCacheStore = (): InboxCacheStore => {
  const ready = import("./dexie-store").then(
    ({ DexieInboxCacheStore }) => new DexieInboxCacheStore(),
  );
  return wrapStore(ready);
};
```

`wrapStore` is a small adapter that forwards every `InboxCacheStore` call to
`(await ready).method(...)`. Because every call site is already async, this
adds at most one microtask of latency before the first call resolves and
zero overhead afterward. SSR and any non-inbox route that never reaches
`createDefaultInboxCacheStore()` pay zero bytes.

Existing callers in
`apps/app/lib/inbox-cache/conversations.ts:1`,
`apps/app/lib/inbox-cache/messages.ts:1`, and
`apps/app/lib/inbox-cache/prune.ts:1` switch their import from
`./idb-store` to `./create-store`. Their call signatures do not change.

### Step 4 — Delete `idb-store.ts`

Once step 3 is green and the existing `inbox-cache.test.ts` suite
(`apps/app/lib/inbox-cache/inbox-cache.test.ts`, 14 tests) passes against
the Dexie store under the `fake-indexeddb` test shim, delete:

- `apps/app/lib/inbox-cache/idb-store.ts`
- Any test that asserts internals of `IndexedDBInboxCacheStore` directly
  (none today; `inbox-cache.test.ts` exercises only the public
  `InboxCacheStore` interface and the higher-level primitives).
- The re-export in `apps/app/lib/inbox-cache/index.ts` if there is one
  (today the index re-exports `createDefaultInboxCacheStore` and
  `createMemoryInboxCacheStore` only).

### Step 5 — Add new tests

New cases to add to `inbox-cache.test.ts` (or a new
`dexie-store.test.ts` if the reviewer prefers):

1. **Range scan correctness.** Insert 250 messages with monotonically
   increasing `createdAt`, then call `getMessagesPage({ ..., limit: 50 })`
   and assert the first 50 in ascending `(createdAt, id)` order.
2. **Range scan pagination.** Page with `after` cursors until exhaustion;
   assert no duplicates, no skips, and `hasMore` flips to `false` exactly on
   the last page.
3. **Range scan tie-breaking.** Insert two messages with identical
   `createdAt` but different `id`s; assert the cursor advances past both
   without re-emitting either.
4. **Schema-bump wipe.** Open the store, write data, then in a new tab/store
   instance with `INBOX_CACHE_SCHEMA_VERSION` mocked to a higher value,
   re-open and assert: (a) the data is gone, (b) the metadata row's
   `schemaVersion` is the new value, (c) one
   `inbox_cache_clear` event was emitted with `clear_reason="schema_bump"`.
5. **No JS-side post-filter required.** Use a Dexie hook
   (`db.messages.hook("reading", ...)`) or a wrapped `where(...)` spy to
   assert that `getConversationMessages` performs zero post-filter
   iterations beyond the index hit count.
6. **Compound clientMessageId reconciliation.** Insert an optimistic message
   with `clientMessageId="abc"`, then a canonical one with the same
   `clientMessageId` and a real `id`. Assert exactly one row remains and it
   is the canonical one. (This is the race that
   `apps/app/lib/inbox-cache/idb-store.ts:46-72` does not currently guarantee.)
7. **Cross-scope isolation under range scan.** Insert messages for
   `(workspace-a, owner-a)` and `(workspace-a, owner-b)` with the same
   conversation id; assert that a range scan on one scope returns zero
   rows from the other, even when only the prefix `[cacheOwnerId,
   workspaceId, conversationId]` is supplied.

`fake-indexeddb` (already a transitive dep via vitest tooling, but pin
explicitly) is the test shim. Dexie 4 supports `fake-indexeddb` directly.

## Bundle and runtime cost

Dexie 4's gzipped size at the time of writing is approximately 25–30 KB.
Three considerations:

- **Tree-shaking.** Dexie ships ESM but its `Dexie` class drags in the
  Promise polyfill and version migration runtime regardless of whether you
  use them. There is no realistic way to tree-shake Dexie down further.
  Treat the whole 25–30 KB as "all-or-nothing on the inbox route".
- **Lazy import.** The factory in `create-store.ts` uses a dynamic
  `import("./dexie-store")` inside the lazy wrapper, which keeps Dexie out
  of the SSR bundle and out of every non-inbox client bundle. Only the
  inbox route's first cache access pulls Dexie down. Webpack/Turbopack will
  emit a single async chunk for it, named via the existing magic comment
  pattern used elsewhere in the app:

  ```ts
  const ready = import(
    /* webpackChunkName: "inbox-cache-dexie" */ "./dexie-store"
  ).then(/* ... */);
  ```

- **Runtime cost.** Dexie's overhead per call is a thin Promise wrapper
  around `IDBRequest`. The hot path
  (`getMessagesPage` ➝ one `between(...).limit(N)` collection read) is
  cheaper than today's `getAllByIndex` + `Array.prototype.filter` +
  `Array.prototype.sort` because the index already produces sorted results
  and the limit is honored at the cursor layer. Worst case for a 50-message
  page is one IndexedDB cursor walk of length 51 instead of "fetch all
  matching rows for the conversation then sort and slice".

This decision matches the Phase 0 design doc lines 169–187, which already
traded the bundle cost for the access-pattern fit.

## Open questions for follow-up

- **`byUpdatedAt` compound index now or later.** The Phase 0 schema includes
  `[cacheOwnerId+workspaceId+updatedAt]` on both `conversations` and
  `messages`. We are landing both indexes in BORD-523 because Dexie schema
  bumps cost a wipe, so adding a single index later is more expensive than
  paying for it preemptively. The open question is whether we additionally
  want a compound `[cacheOwnerId+workspaceId+conversationId+updatedAt]` on
  `messages` to support BORD-514 ("after-watermark + status-update
  reconciliation") and the planned `&updatedAfter=` extension to the
  message delta API. Recommendation: add it now (one more index entry, no
  data cost) and delete it in a future BORD-523-extension if telemetry
  shows it unused. Reviewer call.
- **Generic key-range cursor.** `getMessagesPage` is conversation-scoped.
  Phase 5 virtualization (deferred, no Linear ticket yet) will likely want
  a list-level cursor over `conversations` ordered by
  `[cacheOwnerId+workspaceId+lastMessageAt]`. Should we generalize
  `getMessagesPage` into a `getRangePage<TableName>` now, or wait for the
  consumer? Recommendation: wait. The conversation surface is small enough
  that one explicit method per access pattern is clearer than a generic
  one, and the same range-scan code lives in `dexie-store.ts` either way.
- **Realtime + Dexie write transaction shape.** BORD-514 will batch a
  realtime event into one Dexie `rw` transaction across `messages`,
  `conversations`, and `sync_state`. We do not need to design that
  transaction in BORD-523, but we should confirm the table list is stable
  so we do not need a schema bump for BORD-514. Today's answer: stable.

## Acceptance checklist

BORD-523 is complete when:

- [ ] `dexie@^4` is added to `apps/app/package.json` and the workspace
      lockfile (`pnpm-lock.yaml`) is regenerated via
      `pnpm install --no-frozen-lockfile` at the repo root.
- [ ] `DexieInboxCacheStore` lives in
      `apps/app/lib/inbox-cache/dexie-store.ts` and implements the full
      `InboxCacheStore` interface from
      `apps/app/lib/inbox-cache/types.ts`, including the new
      `getMessagesPage` method.
- [ ] The Dexie `version(1).stores({...})` map covers `conversations`,
      `messages`, `sync_state`, and `cache_metadata` with the compound
      primary keys and secondary indexes specified in the "Dexie schema and
      indexes" section of this doc.
- [ ] `createDefaultInboxCacheStore()` lives in
      `apps/app/lib/inbox-cache/create-store.ts` and uses a dynamic
      `import("./dexie-store")` so SSR and non-inbox routes pay zero bytes.
- [ ] `MemoryInboxCacheStore` (`apps/app/lib/inbox-cache/memory-store.ts`)
      remains the SSR/test fallback and gains a matching
      `getMessagesPage` implementation.
- [ ] `apps/app/lib/inbox-cache/idb-store.ts` is deleted and no file in
      the repo imports from it.
- [ ] No reader in `dexie-store.ts` performs a JS-side post-filter:
      `inConversationScope` and `inScope` from
      `apps/app/lib/inbox-cache/idb-store.ts:279-286` do not appear in the
      new file.
- [ ] On open, the store reads `cache_metadata` for the active
      `(cacheOwnerId, workspaceId)` scope and, if
      `schemaVersion !== INBOX_CACHE_SCHEMA_VERSION`, calls
      `clearWorkspace` before serving any read and writes a fresh metadata
      row.
- [ ] A schema-bump wipe emits one PostHog `inbox_cache_clear` event with
      `clear_reason="schema_bump"`, `previous_schema_version`, and
      `next_schema_version`.
- [ ] The existing `inbox-cache.test.ts` suite (14 tests) passes against
      the Dexie store using `fake-indexeddb`.
- [ ] New tests cover: range-scan correctness, range-scan pagination,
      range-scan tie-breaking, schema-bump wipe, no-JS-post-filter
      assertion, compound clientMessageId reconciliation, and cross-scope
      isolation.
- [ ] No production behavior change: `inboxLocalCacheEnabled` remains off,
      no UI reads from the cache, no consumer call site changes its public
      signature.
- [ ] Bundle analysis confirms Dexie loads only on the inbox route (single
      `inbox-cache-dexie` async chunk) and SSR/non-inbox routes are
      unchanged.

## Refs

- Phase 0 design doc and PR: PR #917 — "docs(inbox): plan local cache architecture"
  (`planning/design/2026-05-01-inbox-local-cache-architecture.md`).
- Primitives shipped: PR #921 — "feat(inbox): add local cache primitives"
  (BORD-510), introduced
  `apps/app/lib/inbox-cache/{idb-store.ts,memory-store.ts,conversations.ts,messages.ts,keys.ts,prune.ts,types.ts,serialization.ts,index.ts,inbox-cache.test.ts}`.
- Linear: BORD-523 — https://linear.app/gbvai/issue/BORD-523/inbox-local-cache-switch-to-dexie-real-compound-indexes-follow-up-to
- Parent epic: BORD-508. Sibling slices referenced: BORD-510 (primitives,
  shipped), BORD-511 (write-through seeding), BORD-512 (delta sync API),
  BORD-513 (cached-first selected conversation), BORD-514 (realtime
  reconciliation).
