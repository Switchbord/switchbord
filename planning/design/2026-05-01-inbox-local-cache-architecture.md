# Inbox local cache architecture and metrics baseline (BORD-509)

Date: 2026-05-01
Status: Phase 0 planning artifact only
Owner scope: Inbox performance / offline-tolerant local cache

## Objective

BORD-509 is the Phase 0 decision and measurement baseline for an Inbox local
cache. This document intentionally does not change production behavior. It
records the current data flow, storage decision, proposed local schema, delta
sync contracts, rollout flags, metrics, privacy guardrails, and implementation
sequence for BORD-509 through BORD-516.

## Non-goals for Phase 0

- No production app behavior changes.
- No package dependency, lockfile, database, API, or app-code changes.
- No persistent binary media caching.
- No offline send guarantee yet. Phase 0 only preserves the future contract.
- No replacement of Supabase as source of truth. IndexedDB is an operator-local
  read-through/write-through cache, not an authoritative store.

## Current repo data-flow audit

### Initial inbox load

- `apps/app/app/inbox/page.tsx` resolves the authenticated operator and active
  workspace, then fetches the initial payload with:
  - `listConversations(250, 0, access.workspace.id)`
  - `listTemplates(200, 0, access.workspace.id)`
  - `getRuntimeStatus(access.workspace.id)`
  - `getSettingsOverview(access.workspace.id)`
- The server-rendered page passes `initialConversations`, `workspaceId`, and the
  current operator identity into `InboxWorkspace`.
- `InboxWorkspace` seeds React state from `initialConversations` and records a
  5-second hydration freshness timestamp to avoid an immediate duplicate selected
  conversation refresh.

### `listConversations`

- Public wrapper: `packages/database/src/impl.ts` calls
  `listConversationsFromSupabase(createAdminClient(), limit, offset,
  workspaceId, options)`.
- Adapter: `packages/database/src/adapters/conversations.ts`:
  - Resolves the workspace context and always scopes by `workspace_id`.
  - Reads `conversations` ordered by `last_message_at DESC` with range-based
    pagination and archived filters.
  - Fetches contacts for the returned conversation contact ids.
  - Fetches workspace templates to compute quick actions.
  - Fetches messages per conversation in batches of 20 conversations, capped at
    `MAX_MESSAGES_PER_CONVERSATION = 50`, ordered newest-first and reversed to
    ascending render order.
  - Fetches assignees from `conversation_assignees` with legacy fallback to
    `conversations.assignee_user_id`.
  - Fetches campaign names for campaign-linked conversations.
  - Builds fully hydrated `Conversation` objects for list rows.
- Current cache implication: the list endpoint is over-hydrated for cache misses
  because it returns both list metadata and a recent message window. It has no
  after-watermark message contract and uses offset pagination for conversation
  pages.

### `getConversationById`

- Public wrapper: `packages/database/src/impl.ts` calls
  `getConversationByIdFromSupabase(createAdminClient(), conversationId,
  workspaceId)`.
- Adapter: `packages/database/src/adapters/conversations.ts`:
  - Performs a direct lookup by `id` and `workspace_id`.
  - Hydrates contact, templates, assignees, and all messages for that one
    conversation ordered by `created_at ASC`.
- Current cache implication: id-filtered refreshes avoid filtering the first list
  page, but selected conversation refresh can still be expensive for long threads
  because hydration fetches the full message history.

### `/api/inbox/conversations` routes

- `apps/app/app/api/inbox/conversations/route.ts`:
  - Authenticates the operator and resolves active workspace with
    `resolveOperatorWorkspaceAccessForRequest`.
  - `GET` supports:
    - `limit`, bounded to `MAX_INBOX_PAGE_SIZE = 500`
    - `offset`
    - `ids`, bounded to 100 unique ids
    - `markReadId`
    - `includeArchived=1`
    - `archivedOnly=1`
  - When `ids` is empty, calls `listConversations` and returns
    `{ conversations }`.
  - When `ids` is present, calls `getConversationById` per id, or
    `markConversationRead` for `markReadId`, then returns only found
    conversations.
  - `POST` starts a conversation for a contact by calling
    `startConversationForContact` and returns 201 for created, 200 for existing.
- `InboxWorkspace` currently calls this route for:
  - Loading more list rows with `limit` and `offset`.
  - Refreshing specific conversations with `ids` and optional `markReadId`.
  - Loading archived conversations with `archivedOnly=1`.
  - Starting an initial contact conversation from route params.

### Current realtime broadcast and `postgres_changes` paths

- PR #905 is visible on `main` and merged:
  `https://github.com/GBVAI/switchbord/pull/905` —
  `perf(inbox): transport-layer performance — broadcast alignment, message
  hydration, parallel fetches`. The current branch tip includes those
  transport-layer fixes.
- `packages/database/src/broadcast.ts` now publishes with server-side
  `httpSend()` to workspace-scoped channels:
  - `workspace:{workspaceId}:messages` for `message_received`,
    `message_status_updated`, and `message_classified`
  - `workspace:{workspaceId}:conversations` for `conversation_updated`, contact,
    campaign, and template events
- `packages/realtime/src/subscribe.ts` subscribes client-side to:
  - `workspace:{workspaceId}:messages`
  - `workspace:{workspaceId}:conversations`
  - `workspace:{workspaceId}:typing`
- `apps/app/components/inbox-workspace.tsx` uses the broadcast subscription only
  for inbox refreshes. It no longer keeps an inbox `postgres_changes` fallback.
  The callback path:
  - Extracts `conversationId`, `conversation_id`, or `id` when present.
  - Coalesces events with a 120 ms debounce.
  - Calls `refreshConversations([ids])` for scoped events.
  - Calls a debounced full top-page refresh for aggregate events without ids.
  - Builds popup notifications from realtime payloads when possible.
- Remaining non-inbox `postgres_changes` paths are still present:
  - `apps/worker/src/index.ts` watches `outbox_jobs` inserts for immediate worker
    pickup.
  - `apps/app/app/welcome/welcome-wizard.tsx` watches message inserts for the
    wizard delivery-status flow and also has a broadcast fallback.
- Current cache implication: BORD-509+ should treat Broadcast as the canonical
  realtime transport for Inbox, but reconciliation must still handle aggregate
  webhook events that do not carry conversation ids.

### Current send queue and `clientMessageId` flow

- Client queue primitives live in `apps/app/components/inbox/send-queue.ts`.
- `InboxWorkspace` creates optimistic messages using local ids shaped like
  `local-{timestamp}-{random}` and sends payloads with `clientMessageId` set to
  the optimistic local id.
- `sendPendingMessage` POSTs to
  `/api/inbox/conversations/{conversationId}/messages`.
- `apps/app/app/api/inbox/conversations/[conversationId]/messages/route.ts`:
  - Validates `clientMessageId` as an optional, trimmed 1-128 char string.
  - Passes it into `appendOutboundMessage`.
  - Emits existing analytics event `message_sent` after the message is appended.
- `packages/database/src/adapters/messages.ts`:
  - Validates send eligibility and template visibility.
  - If `input.clientMessageId` is present, looks up an existing message scoped by
    `workspace_id`, `conversation_id`, and `client_message_id` before inserting.
  - Uses the supplied `clientMessageId` or generates a UUID.
  - Inserts an outbound `messages` row with `client_message_id` and
    `status='queued'`.
  - Rechecks by `client_message_id` after insert errors to handle races.
  - Queues an `outbox_jobs` row with `dedupeKey: ${conversationId}:${message.id}`.
  - Writes `message.queued` audit logs.
- Client reconciliation:
  - `replaceLocalMessageByClientId` matches by local id or message meta
    `clientMessageId` / `client_message_id`.
  - Accepted sends replace the optimistic bubble with the canonical server row.
  - Failed sends are marked `failed` and stored in local component state.
  - Retry currently preserves the original payload, including its idempotency key,
    while rendering a new optimistic local bubble.
- Current cache implication: the future persistent cache must preserve
  `clientMessageId` as the primary optimistic-to-canonical merge key and must not
  create a second local send id when retrying a payload that already has a server
  idempotency key.

## Architecture decision: use Dexie.js

Recommendation: use Dexie.js for the Inbox local cache.

### Why Dexie

- Dexie gives an ergonomic, well-maintained IndexedDB wrapper with versioned
  schema migrations, transactions, `bulkPut`, compound indexes, and typed table
  APIs.
- The Inbox cache needs normalized stores and compound queries such as:
  - conversations by `(cacheOwnerId, workspaceId, lastMessageAt)`
  - messages by `(cacheOwnerId, workspaceId, conversationId, createdAt, id)`
  - messages by `(cacheOwnerId, workspaceId, conversationId, clientMessageId)`
  - sync state by `(cacheOwnerId, workspaceId, conversationId, stream)`
- Dexie supports those access patterns directly without forcing manual cursor
  plumbing in each call site.
- Dexie transactions allow atomic conversation + message + watermark writes for
  realtime and delta sync reconciliation.

### Rejected alternatives

- `localForage`: good key-value abstraction, poor fit for normalized relational
  cache access. It does not provide first-class compound indexes or efficient
  range queries for timelines.
- Bare `idb`: capable but too low-level for this surface. We would be writing
  wrapper code for migrations, transactions, indexes, and query helpers that
  Dexie already provides.
- `localStorage`: explicitly rejected for Inbox message cache. It is synchronous,
  small-quota, string-only, unindexed, blocks the main thread, is awkward to
  migrate safely, and is inappropriate for potentially large PII-bearing
  conversation histories. Existing localStorage use for small preferences does
  not justify storing messages there.

## Local schema draft

All records must be scoped by both active workspace and local cache owner.

Definitions:

- `workspaceId`: Supabase workspace id.
- `cacheOwnerId`: authenticated operator user id from `authState.userId`.
- `cacheScopeId`: `${workspaceId}:${cacheOwnerId}` convenience key. Use as a
  stored field, not as the only isolation boundary, so audits can still filter by
  separate `workspaceId` and `cacheOwnerId` fields.
- `schemaVersion`: monotonically increasing local cache schema version. A bump
  clears or migrates all local tables for the affected app origin.

### `conversations`

Purpose: normalized list/detail metadata and enough denormalized contact summary
for immediate list rendering.

Suggested primary key and indexes:

```ts
conversations:
  '&[cacheOwnerId+workspaceId+id],
   [cacheOwnerId+workspaceId+lastMessageAt],
   [cacheOwnerId+workspaceId+status+lastMessageAt],
   [cacheOwnerId+workspaceId+assignmentStatus+lastMessageAt],
   [cacheOwnerId+workspaceId+archivedAt+lastMessageAt],
   [cacheOwnerId+workspaceId+updatedAt],
   cacheScopeId'
```

Draft fields:

- `id`
- `workspaceId`
- `cacheOwnerId`
- `cacheScopeId`
- `subject`
- `contact`: `{ id, name, phoneNumber, subscriberStatus, lastSeenAt? }`
- `assignmentStatus`
- `assigneeIds`
- `assignees`
- `queue`
- `status`
- `unreadCount`
- `lastMessageAt`
- `serviceWindowClosesAt`
- `serviceWindowState`
- `campaign`
- `tags`
- `quickActions`
- `pinnedAt`
- `mutedUntil`
- `closedAt`
- `archivedAt`
- `lastHydratedAt`
- `updatedAt` (local write timestamp or server `updated_at` once exposed)
- `isStale`
- `lastSource`: `ssr | list | id-refresh | delta | realtime | optimistic`

Notes:

- Do not store `messages` inline. Store messages in the `messages` table.
- Keep enough contact summary to avoid a blank row during cached-first render.
- Store assignee ids separately from assignee objects for future filters.

### `messages`

Purpose: canonical and optimistic message timeline rows.

Suggested primary key and indexes:

```ts
messages:
  '&[cacheOwnerId+workspaceId+conversationId+id],
   [cacheOwnerId+workspaceId+conversationId+createdAt+id],
   [cacheOwnerId+workspaceId+conversationId+clientMessageId],
   [cacheOwnerId+workspaceId+conversationId+providerMessageId],
   [cacheOwnerId+workspaceId+conversationId+deliveryStatus+createdAt],
   [cacheOwnerId+workspaceId+updatedAt],
   cacheScopeId'
```

Draft fields:

- `id`
- `workspaceId`
- `cacheOwnerId`
- `cacheScopeId`
- `conversationId`
- `direction`
- `deliveryStatus`
- `sendMode`
- `authorLabel`
- `body`
- `createdAt`
- `providerMessageId`
- `clientMessageId`
- `templateName`
- `meta`
- `media` metadata only: type, caption, filename, mime type, size, url or key if
  already present in server payload
- `optimisticState`: `none | queued | accepted | failed`
- `localError`
- `updatedAt`
- `lastSource`: `ssr | list | id-refresh | delta | realtime | optimistic`

Notes:

- The merge key order is: `id`, then `clientMessageId`, then
  `providerMessageId`, then only emergency body/time proximity for legacy rows.
- Do not cache binary `Blob` or `File` data in Phase 1.
- Media URLs may be cached as metadata only, and expired/private URLs must be
  refreshed through existing server APIs before display if needed.

### `sync_state`

Purpose: durable watermarks and pagination cursors per cache scope.

Suggested primary key and indexes:

```ts
sync_state:
  '&[cacheOwnerId+workspaceId+conversationId+stream],
   [cacheOwnerId+workspaceId+stream],
   [cacheOwnerId+workspaceId+lastSyncedAt],
   cacheScopeId'
```

Draft fields:

- `workspaceId`
- `cacheOwnerId`
- `cacheScopeId`
- `conversationId` (`__inbox_list__` for list-level state)
- `stream`: `conversation-list | selected-messages | older-messages | realtime`
- `afterWatermark`: `{ createdAt, id } | null`
- `beforeCursor`: `{ createdAt, id } | null`
- `listCursor`: `{ lastMessageAt, id } | null`
- `lastSyncedAt`
- `lastFullRefreshAt`
- `lastRealtimeEventAt`
- `lastError`
- `staleReason`
- `schemaVersion`

Notes:

- Use compound `(createdAt, id)` cursors to avoid duplicates when multiple
  messages share the same timestamp.
- Store list and message watermarks separately. A fresh list row does not prove
  the selected thread has all messages.

### `cache_metadata`

Purpose: schema, lifecycle, quota, and privacy controls.

Suggested primary key and indexes:

```ts
cache_metadata:
  '&[cacheOwnerId+workspaceId+kind],
   [cacheOwnerId+workspaceId+schemaVersion],
   [cacheOwnerId+lastAccessedAt],
   cacheScopeId'
```

Draft fields:

- `kind`: `database | workspace | quota | clear-event | migration`
- `workspaceId`
- `cacheOwnerId`
- `cacheScopeId`
- `schemaVersion`
- `appBuildVersion`
- `createdAt`
- `lastAccessedAt`
- `lastClearedAt`
- `clearReason`
- `estimatedBytes`
- `conversationCount`
- `messageCount`
- `oldestMessageAt`
- `newestMessageAt`
- `flagsSnapshot`

## Delta sync contracts

### Selected conversation cached-first render

Goal: selecting a conversation should render from Dexie immediately when a fresh
or stale-but-usable local copy exists, then reconcile with the server without
blanking the thread.

Proposed flow:

1. On conversation selection, read `conversations` and latest messages for
   `(cacheOwnerId, workspaceId, conversationId)` from Dexie.
2. If found, render cached conversation immediately with UI state
   `source='cache'` and `stale=true|false`.
3. Start a network refresh in parallel:
   - If no message watermark exists, fall back to current
     `/api/inbox/conversations?ids={id}` once.
   - If a watermark exists, call the new after-watermark messages API and a
     lightweight conversation metadata refresh.
4. Merge server results into Dexie in one transaction.
5. Re-render from the normalized cache. Do not replace the message array with an
   empty array during in-flight refresh.

Required behavior:

- Cached render must be bounded by current workspace and cache owner.
- The selected conversation must show a subtle refreshing indicator only when the
  server refresh is in flight; no spinner-only blank state when cache has data.
- If the server returns 404/403, remove the cached conversation from the active
  scope and clear selected state.

### Message after-watermark API

Proposed route:

`GET /api/inbox/conversations/{conversationId}/messages?afterCreatedAt={iso}&afterId={id}&limit=500`

Alternative compact cursor form:

`GET /api/inbox/conversations/{conversationId}/messages?after={base64url({createdAt,id})}&limit=500`

Response shape:

```ts
{
  conversationId: string;
  messages: Message[];
  conversation?: ConversationMetadataPatch;
  nextAfter: { createdAt: string; id: string } | null;
  serverNow: string;
  hasMore: boolean;
}
```

Contract:

- Auth must resolve active workspace server-side.
- Query must filter by `workspace_id` and `conversation_id`.
- Ordering must be `(created_at ASC, id ASC)`.
- Cursor predicate must be:
  `(created_at > afterCreatedAt) OR (created_at = afterCreatedAt AND id > afterId)`.
- Limit should default to 200 and cap at 500.
- Response must include only messages visible in the active workspace.
- If `hasMore=true`, the client repeats until caught up or until a per-refresh
  max page count is reached.

### Before-cursor older page API

Proposed route:

`GET /api/inbox/conversations/{conversationId}/messages?beforeCreatedAt={iso}&beforeId={id}&limit=50`

Response shape:

```ts
{
  conversationId: string;
  messages: Message[];
  nextBefore: { createdAt: string; id: string } | null;
  hasMoreBefore: boolean;
}
```

Contract:

- Query server-side in descending order for efficiency, then return ascending
  order for rendering.
- Cursor predicate must be:
  `(created_at < beforeCreatedAt) OR (created_at = beforeCreatedAt AND id < beforeId)`.
- Store the earliest cached `(createdAt, id)` as `beforeCursor`.
- Existing `getConversationById` remains the compatibility fallback but should no
  longer be the default way to extend long threads.

### Realtime-to-cache reconciliation

Broadcast payloads are invalidation hints, not canonical data.

Proposed flow:

1. Receive broadcast event from `subscribeToWorkspaceBroadcast`.
2. Classify event:
   - Message event with `conversationId` and/or `messageId`.
   - Conversation event with `conversationId` or `id`.
   - Aggregate event without ids.
3. If the conversation is cached:
   - For message events, run the after-watermark API for that conversation.
   - For status updates with `messageId`, fetch/merge the message or run a small
     after-watermark/status reconciliation endpoint if added later.
   - For conversation metadata events, refresh `/api/inbox/conversations?ids={id}`
     or a future lightweight metadata endpoint.
4. If the event has no conversation id:
   - Mark list sync state stale with reason `aggregate-realtime`.
   - Run one debounced top-page list refresh.
   - Do not fan out to every cached conversation.
5. Merge in Dexie transaction order:
   - upsert conversation metadata
   - upsert messages by `id`/`clientMessageId`
   - update `sync_state`
   - update `cache_metadata` counts and access time

Required reconciliation invariants:

- A realtime event must never create cross-workspace rows.
- An optimistic outbound row must be replaced by canonical server rows when
  `clientMessageId` matches.
- Duplicate broadcast events must be idempotent.
- Aggregate webhook broadcasts remain safe but less efficient until every
  producer emits conversation-scoped ids.

## Feature flags and rollout stages

Use runtime-safe feature flags and a kill switch. Names below are proposed to
match the BORD-509 through BORD-516 rollout slices.

| Issue | Stage | Proposed flags | Default | Scope |
| --- | --- | --- | --- | --- |
| BORD-509 | Phase 0 design + metrics baseline | none, docs only | n/a | This artifact |
| BORD-510 | Cache primitives and Dexie schema | `inboxLocalCacheEnabled`, `inboxLocalCacheMetricsEnabled` | off | Add Dexie adapter, schema, tests, no reads |
| BORD-511 | Write-through seeding from existing payloads | `inboxLocalCacheWriteThrough` | off | Persist SSR/list/id-refresh payloads, still render network state |
| BORD-512 | Message delta API contracts | `inboxMessageDeltaApiEnabled` | off | Add after-watermark and before-cursor routes behind server flag |
| BORD-513 | Cached-first selected conversation | `inboxCachedSelectedConversationEnabled` | off | Read selected thread from cache before network |
| BORD-514 | Realtime-to-cache reconciliation | `inboxRealtimeCacheReconciliationEnabled` | off | Broadcast invalidations update Dexie and React state |
| BORD-515 | Persistent send queue / optimistic hardening | `inboxPersistentSendQueueEnabled` | off | Persist queued/failed optimistic sends with `clientMessageId` |
| BORD-516 | Rollout, privacy hardening, and cleanup | `inboxLocalCacheRolloutPercent`, `inboxLocalCacheKillSwitch` | kill switch on | Gradual workspace/operator rollout |

Rollout order:

1. Ship metrics only.
2. Ship Dexie schema and write-through behind flags; verify no UI reads from it.
3. Enable cache writes for internal operators only.
4. Add delta APIs; compare delta results against current `getConversationById` in
   shadow mode.
5. Enable cached-first selected conversation for internal workspaces.
6. Enable realtime-to-cache reconciliation.
7. Add persistent send queue only after message reconciliation metrics are clean.
8. Expand by workspace/operator cohort with a one-click kill switch.

## Metrics baseline plan

### Principles

- Measure the current network-first path before enabling cache reads.
- Use names that can survive the migration so pre/post-cache dashboards compare
  the same concepts.
- Do not send message body, phone number, contact name, or template variables in
  metrics. Use counts, booleans, ids only when already safe, and hashed/bucketed
  values where possible.
- Capture both server route timing and browser-perceived timing.

### Server-side metrics to add

Instrument route handlers and database adapters with `performance.now()` around
major awaits. Send aggregate durations through existing PostHog server helpers or
structured logs if analytics is unavailable.

#### `apps/app/app/api/inbox/conversations/route.ts`

Event: `inbox_conversations_api_request`

Properties:

- `workspace_id`
- `mode`: `list | ids | mark_read | archived`
- `limit`
- `offset_bucket`: `0 | 1-249 | 250-999 | 1000+`
- `ids_count`
- `include_archived`
- `archived_only`
- `status_code`
- `duration_ms`
- `conversation_count`

Timing names:

- `inbox.api.conversations.total_ms`
- `inbox.api.conversations.auth_ms`
- `inbox.api.conversations.query_ms`
- `inbox.api.conversations.serialize_ms`

#### `packages/database/src/adapters/conversations.ts`

Events:

- `inbox_list_conversations_db_timing`
- `inbox_get_conversation_by_id_db_timing`
- `inbox_hydrate_conversation_db_timing`

Timing names:

- `inbox.db.list_conversations.total_ms`
- `inbox.db.list_conversations.conversations_ms`
- `inbox.db.list_conversations.contacts_ms`
- `inbox.db.list_conversations.templates_ms`
- `inbox.db.list_conversations.messages_batch_ms`
- `inbox.db.list_conversations.assignees_ms`
- `inbox.db.list_conversations.campaigns_ms`
- `inbox.db.get_conversation_by_id.total_ms`
- `inbox.db.hydrate_conversation.total_ms`
- `inbox.db.hydrate_conversation.messages_ms`
- `inbox.db.hydrate_conversation.related_data_ms`

Properties:

- `workspace_id`
- `limit`
- `offset_bucket`
- `conversation_count`
- `message_rows_count`
- `message_batch_count`
- `selected_message_count`
- `include_archived`
- `archived_only`
- `error_code` when applicable

#### Message send route and outbox path

Existing event: `message_sent`.

Add baseline properties without changing behavior:

- `workspace_id`
- `conversation_id_present`: boolean
- `client_message_id_present`: boolean
- `idempotency_key_present`: boolean
- `send_mode`
- `has_template`
- `duration_ms`
- `status_code`

Timing names:

- `inbox.api.message_send.total_ms`
- `inbox.api.message_send.validation_ms`
- `inbox.api.message_send.append_ms`
- `inbox.db.message_send.idempotency_lookup_ms`
- `inbox.db.message_send.insert_message_ms`
- `inbox.db.message_send.queue_outbox_ms`
- `inbox.db.message_send.idempotency_hit_count`

### Browser-side metrics to add

Use `performance.mark` and `performance.measure` in `InboxWorkspace`, then emit
summaries through `capturePostHogEvent` from `apps/app/lib/posthog.ts`.

#### Initial render and list loading

Marks/measures:

- `inbox.bootstrap.start`
- `inbox.bootstrap.react_ready`
- `inbox.bootstrap.first_conversation_rendered`
- `inbox.bootstrap.time_to_first_conversation_ms`
- `inbox.list.load_more.start`
- `inbox.list.load_more.response`
- `inbox.list.load_more.rendered`
- `inbox.list.load_more.network_ms`
- `inbox.list.load_more.total_ms`

Event: `inbox_browser_bootstrap_timing`

Properties:

- `workspace_id`
- `initial_conversation_count`
- `has_initial_selection`
- `time_to_first_conversation_ms`
- `visible_conversation_count`

#### Selected conversation refresh

Marks/measures:

- `inbox.conversation.select.start`
- `inbox.conversation.cache_lookup.start`
- `inbox.conversation.cache_lookup.end`
- `inbox.conversation.cached_rendered`
- `inbox.conversation.network_refresh.start`
- `inbox.conversation.network_refresh.response`
- `inbox.conversation.fresh_rendered`
- `inbox.conversation.cache_lookup_ms`
- `inbox.conversation.cached_render_ms`
- `inbox.conversation.network_refresh_ms`
- `inbox.conversation.fresh_render_ms`
- `inbox.conversation.stale_to_fresh_ms`

Event: `inbox_conversation_select_timing`

Properties:

- `workspace_id`
- `conversation_id_present`: boolean
- `cache_mode`: `disabled | miss | hit_fresh | hit_stale`
- `message_count_bucket`: `0 | 1-10 | 11-50 | 51-200 | 201+`
- `network_status_code`
- `cache_lookup_ms`
- `cached_render_ms`
- `network_refresh_ms`
- `stale_to_fresh_ms`

#### Future Dexie cache operations

Marks/measures:

- `inbox.cache.open_ms`
- `inbox.cache.read_conversation_ms`
- `inbox.cache.read_messages_ms`
- `inbox.cache.write_batch_ms`
- `inbox.cache.transaction_ms`
- `inbox.cache.clear_ms`
- `inbox.cache.estimate_ms`

Events:

- `inbox_cache_read`
- `inbox_cache_write`
- `inbox_cache_clear`
- `inbox_cache_error`

Properties:

- `workspace_id`
- `schema_version`
- `cache_owner_present`: boolean
- `operation`: `open | read | write | clear | migrate | prune`
- `hit`: boolean
- `row_count`
- `message_count`
- `conversation_count`
- `duration_ms`
- `estimated_bytes_bucket`
- `quota_error`: boolean
- `clear_reason`: `logout | workspace_switch | schema_bump | quota | manual | kill_switch`

#### Delta sync and realtime reconciliation

Marks/measures:

- `inbox.delta.after_watermark.start`
- `inbox.delta.after_watermark.response`
- `inbox.delta.after_watermark.applied`
- `inbox.delta.after_watermark.network_ms`
- `inbox.delta.after_watermark.apply_ms`
- `inbox.delta.before_cursor.start`
- `inbox.delta.before_cursor.response`
- `inbox.delta.before_cursor.applied`
- `inbox.delta.before_cursor.network_ms`
- `inbox.delta.before_cursor.apply_ms`
- `inbox.realtime.event_received`
- `inbox.realtime.refresh_queued`
- `inbox.realtime.cache_applied`
- `inbox.realtime.rendered`
- `inbox.realtime.event_to_cache_ms`
- `inbox.realtime.event_to_render_ms`

Events:

- `inbox_delta_sync`
- `inbox_older_page_loaded`
- `inbox_realtime_reconciled`

Properties:

- `workspace_id`
- `conversation_id_present`: boolean
- `event_type`
- `has_message_id`: boolean
- `has_client_message_id`: boolean
- `was_aggregate_event`: boolean
- `messages_returned`
- `has_more`
- `network_ms`
- `apply_ms`
- `deduped_count`
- `optimistic_replaced_count`

### Baseline dashboard questions

Before enabling cached reads, answer:

- P50/P95/P99 `/api/inbox/conversations` duration by `mode`.
- P50/P95 selected `getConversationById` hydration duration by message count.
- Message rows fetched per initial inbox page.
- Frequency of aggregate realtime events that force full refreshes.
- P50/P95 browser selected conversation stale-to-fresh timing.
- Current idempotency hit rate for `clientMessageId` sends.
- Error and quota baselines before local cache is enabled.

## Privacy and security guardrails

- Treat IndexedDB contents as local PII. Conversation bodies, contact names,
  phone numbers, assignees, and media metadata are sensitive.
- Never cache auth tokens, API keys, webhook secrets, LLM provider keys, raw
  webhook payloads, or Supabase service-role data.
- Scope every row by both `workspaceId` and `cacheOwnerId`.
- Clear or ignore cache on:
  - logout
  - PostHog/user identity reset
  - workspace switch
  - authenticated user change
  - schema version bump
  - explicit kill switch
  - unrecoverable migration failure
  - manual “clear local cache” action when added
- On workspace switch, do not render stale data from the previous workspace while
  the new workspace is loading. The cache key must fail closed.
- Do not store binary media in Phase 1. Store only message media metadata already
  present in server responses. No `Blob`, `File`, thumbnails, or downloaded
  attachments in IndexedDB.
- Avoid caching long-lived signed URLs if they expose private media. Prefer
  existing server refresh paths for media display when URLs expire.
- Keep cache size bounded. Proposed defaults:
  - last 250 conversations per workspace/operator
  - latest 200 messages per active conversation unless older pages are
    explicitly requested
  - prune conversations not accessed in 30 days
- Browser-side encryption is not a strong guarantee because the key would live in
  the same origin. Do not claim encrypted-at-rest protection unless a real key
  management design is added later.
- All metrics must avoid message bodies, phone numbers, contact names, and raw
  template variables.
- A cache miss must fall back to the current server-backed path. A cache error
  must not block the inbox.

## Acceptance checklist

BORD-509 is complete when:

- [x] Current data flow for `listConversations`, `getConversationById`,
      `/api/inbox/conversations`, realtime, and send queue/clientMessageId is
      documented.
- [x] PR #905 transport-layer fixes are noted as merged on `main` where visible.
- [x] Storage decision recommends Dexie.js and rejects localForage, bare `idb`,
      and localStorage for message cache use.
- [x] Local schema draft includes `conversations`, `messages`, `sync_state`, and
      `cache_metadata` with workspace and cache-owner scoping.
- [x] Delta contracts cover selected cached-first render, after-watermark fetch,
      before-cursor older pages, and realtime-to-cache reconciliation.
- [x] Feature flags and rollout stages map BORD-509 through BORD-516.
- [x] Metrics baseline names exact server and browser timing/event names and
      where to instrument.
- [x] Privacy/security guardrails cover local PII, cache clear lifecycle, no
      binary media in Phase 1, and no cross-workspace leakage.
- [x] No production behavior, package, lockfile, app code, or database code is
      changed by Phase 0.

## Implementation sequencing

1. BORD-509: land this planning document and create the PR.
2. BORD-510: add Dexie dependency and local cache adapter behind
   `inboxLocalCacheEnabled=false`; unit-test schema versioning, key scoping, and
   clear flows.
3. BORD-511: write-through seed from SSR/list/id-refresh payloads while keeping
   network-first rendering. Add cache metrics in shadow mode.
4. BORD-512: add message delta routes and adapter functions. Shadow-compare
   after-watermark results with current `getConversationById` hydration for
   selected conversations.
5. BORD-513: enable cached-first selected conversation for internal operators.
   Preserve network refresh and stale indicators.
6. BORD-514: route broadcast events through cache reconciliation. Keep aggregate
   event fallback to one debounced top-page refresh.
7. BORD-515: persist send queue state and failed sends using existing
   `clientMessageId` idempotency semantics. Do not claim offline send until retry
   semantics and eligibility revalidation are proven.
8. BORD-516: rollout by workspace/operator cohort, add manual clear UI, quota
   pruning, schema bump playbook, dashboards, alerts, and kill-switch docs.

## Open decisions for follow-up issues

- Whether conversation list pagination should move from offset to cursor before
  or after selected-message delta APIs.
- Whether to add a lightweight conversation metadata endpoint instead of using
  `/api/inbox/conversations?ids={id}` for reconciliation.
- Whether message status updates need a dedicated by-id endpoint or can be
  covered by after-watermark plus occasional selected refresh.
- Whether to expose server `updated_at` on conversation/message domain objects to
  make cache staleness more precise than local write time.
- How much history to retain for high-volume workspaces before pruning.
