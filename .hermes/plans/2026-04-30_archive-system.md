# Archive System — Implementation Plan

> **For Hermes:** Use subagent-driven-development skill to implement this plan phase-by-phase.

**Goal:** A complete, enterprise-grade Archive system for the Switchbord inbox: infinite scroll for conversations, a folder-like archive drawer in the conversation pane, Archive/Unarchive actions, auto-archive from campaign settings and opt-out events, and automatic unarchive on new inbound.

**Architecture:** Archive is already partially wired — `conversations.archived_at` column exists, `close` action sets it, `filterConversations` in inbox-sidebar splits on `closedAt`. What's missing: (1) proper `archivedAt` field in the domain type and exposed in the Conversation interface, (2) a dedicated Archive UX drawer in the conversation pane (replacing the current tab approach), (3) infinite scroll for the conversation list, (4) auto-archive hooks in the webhook processor and a new campaign `auto_archive_after_hours` setting, and (5) auto-unarchive on inbound.

**Naming convention:** The product name is "Archive". The DB column is `archived_at`. The UI action verb is "Archive" / "Unarchive". Never use "Close/Reopen" in new UI copy.

---

## Current state

| Layer | State |
|---|---|
| DB | `conversations.archived_at timestamptz` exists. Index on `(workspace_id, archived_at, last_message_at desc)`. `close` action sets both `closed_at` and `archived_at`. |
| Domain | `Conversation.closedAt?: string \| null` — but no `archivedAt` field. Adapter reads `archived_at` into `archivedAt` (via loose cast) but maps it into `closedAt` in `hydrateConversationRow`. |
| API | `/api/inbox/conversations/[id]/actions` accepts `close`/`reopen`. MAX_INBOX_PAGE_SIZE=200. |
| Adapter | `listConversationsFromSupabase` cap is `Math.min(limit, 200)`. No `includeArchived` param. No pagination cursor. |
| UI | Archive is a tab in inbox-sidebar (`SectionId = "archived"`). Filter splits on `c.closedAt != null`. SSR loads 200. No infinite scroll. |
| Auto-archive | None. Opt-out sets `subscriber_status=unsubscribed` but does NOT archive the conversation. |

---

## Phase 1 — Raise limits and add infinite scroll

### Task 1.1: Raise conversation list caps to 500

**Files:**
- Modify: `packages/database/src/adapters/conversations.ts:319` — `Math.min(limit, 200)` → `Math.min(limit, 500)`
- Modify: `apps/app/app/api/inbox/conversations/route.ts:12` — `MAX_INBOX_PAGE_SIZE = 500`
- Modify: `apps/app/app/inbox/page.tsx:64` — `listConversations(200, ...)` → `listConversations(500, ...)`
- Modify: `apps/app/components/inbox-workspace.tsx:145` — `DEFAULT_INBOX_PAGE_SIZE = 500`

**Also add `includeArchived` param to `listConversationsFromSupabase`:**

```typescript
// packages/database/src/adapters/conversations.ts
export const listConversationsFromSupabase = async (
  admin: SupabaseClient<Database>,
  limit = 50,
  offset = 0,
  workspaceId: string,
  options?: { includeArchived?: boolean },
): Promise<Conversation[]> => {
  const safeLimit = Math.min(limit, 500);
  // ...
  let query = admin
    .from("conversations")
    .select("*")
    .eq("workspace_id", resolvedWorkspaceId)
    .order("last_message_at", { ascending: false });

  // By default exclude archived; pass includeArchived=true for archive drawer
  if (!options?.includeArchived) {
    query = query.is("archived_at", null);
  }
  // ...
```

**Wire through `impl.ts` and update `GET /api/inbox/conversations`:**

```typescript
// apps/app/app/api/inbox/conversations/route.ts
const includeArchived = url.searchParams.get("includeArchived") === "1";
if (ids.length === 0) {
  const conversations = await listConversations(limit, offset, workspaceId, {
    includeArchived,
    archivedOnly: url.searchParams.get("archivedOnly") === "1",
  });
  return NextResponse.json({ conversations });
}
```

**Add `archivedOnly` option to the adapter (for the archive drawer fetch):**

```typescript
if (options?.archivedOnly) {
  query = query.not("archived_at", "is", null);
} else if (!options?.includeArchived) {
  query = query.is("archived_at", null);
}
```

**Verification:** `pnpm --filter @repo/database typecheck && pnpm --filter app typecheck`

### Task 1.2: Add `archivedAt` to the domain Conversation type

**File:** `packages/domain/src/types.ts`

```typescript
// In Conversation interface, add after closedAt:
readonly archivedAt?: string | null;
```

**File:** `packages/database/src/adapters/conversations.ts` — update `hydrateConversationRow` to expose `archivedAt` separately from `closedAt`.

```typescript
// In hydrateConversationRow (around line 487, 553):
archivedAt: actionColumns.archivedAt,
closedAt: actionColumns.closedAt,  // keep legacy field, now means literally closed_at only
```

**Update `filterConversations` in `inbox-sidebar.tsx`:**
```typescript
// Filter archived drawer on archivedAt, not closedAt
isArchiveTab ? c.archivedAt != null : c.archivedAt == null
```

**Update `readConversationActionColumns` — the current code aliases `archivedAt` to `closed_at` as fallback:**
```typescript
archivedAt: loose.archived_at ?? null,  // remove closed_at fallback
closedAt: loose.closed_at ?? null,
```

**Verification:** Run existing tests — `pnpm --filter @repo/database test`

### Task 1.3: Infinite scroll — client-side load-more for the conversation list

The approach is **cursor-based client pagination** without SSR complexity. The SSR delivers the first 500 non-archived conversations. The client loads more on scroll-to-bottom of the conversation list.

**New hook:** `apps/app/hooks/use-conversation-page.ts`

```typescript
"use client";
import { useState, useCallback, useRef } from "react";
import type { Conversation } from "@repo/domain";

const PAGE_SIZE = 100;

export function useConversationPage(initial: Conversation[]) {
  const [conversations, setConversations] = useState(initial);
  const [hasMore, setHasMore] = useState(initial.length >= PAGE_SIZE);
  const [isLoading, setIsLoading] = useState(false);
  const offsetRef = useRef(initial.length);

  const loadMore = useCallback(async () => {
    if (isLoading || !hasMore) return;
    setIsLoading(true);
    try {
      const params = new URLSearchParams({
        limit: String(PAGE_SIZE),
        offset: String(offsetRef.current),
      });
      const res = await fetch(`/api/inbox/conversations?${params}`, { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json() as { conversations?: Conversation[] };
      const next = data.conversations ?? [];
      setConversations(prev => mergeConversations(prev, next));
      offsetRef.current += next.length;
      setHasMore(next.length >= PAGE_SIZE);
    } finally {
      setIsLoading(false);
    }
  }, [isLoading, hasMore]);

  return { conversations, hasMore, isLoading, loadMore };
}
```

**Wire into inbox-workspace.tsx:**
- `localConversations` state already managed; add scroll sentinel in InboxSidebar conversation list using `IntersectionObserver`.
- When sentinel enters viewport, call `loadMore`.
- On realtime events, `refreshConversations(ids)` still patches in-place (existing logic).

**Scroll sentinel in `inbox-sidebar.tsx`:**
```tsx
// At the bottom of the conversation list, inside SidebarGroupContent:
<div ref={sentinelRef} className="h-1" aria-hidden="true" />
```

```typescript
const sentinelRef = useRef<HTMLDivElement>(null);
useEffect(() => {
  if (!sentinelRef.current || !onLoadMore) return;
  const observer = new IntersectionObserver(
    ([entry]) => { if (entry.isIntersecting) onLoadMore(); },
    { threshold: 0.1 }
  );
  observer.observe(sentinelRef.current);
  return () => observer.disconnect();
}, [onLoadMore]);
```

Add `onLoadMore?: () => void` and `isLoadingMore?: boolean` to `InboxSidebarProps`.

Show a small spinner row when `isLoadingMore`:
```tsx
{isLoadingMore && (
  <div className="flex justify-center py-3 text-xs text-muted-foreground">
    <span className="animate-pulse">Loading…</span>
  </div>
)}
```

---

## Phase 2 — Archive UX: drawer in conversation pane

### Context: what the Archive drawer is

The Archive is a **bottom-anchored panel** inside the conversation-list column (left pane). It looks like a physical folder tab sitting at the very bottom edge of the conversation list. Clicking it slides an overlay upward covering ~50% of the conversation list height, with:
- A thick dark border (`border-2 border-zinc-700 dark:border-zinc-300`) that makes the contextual break obvious
- A dark slightly-tinted background (`bg-muted/80`) so it reads as a separate space
- An `ArchiveIcon` folder graphic and "Archive" label in the tab handle
- The archived conversations rendered inside as a scrollable list
- Clicking outside or clicking the tab again collapses it

The existing "Archived" section tab in the sidebar nav is **removed**. The Archive drawer replaces it.

### Task 2.1: Remove archived section tab from inbox-sidebar

**File:** `apps/app/components/inbox-sidebar.tsx`

- Remove `{ id: "archived", url: "#archive", icon: ArchiveIcon }` from `sections` array
- Remove `"archived"` from `SectionId` type → `"all" | "open" | "mine" | "awaiting" | "resolved"`
- Remove `showArchived`, `onShowArchivedChange` props from `InboxSidebarProps` (they're replaced by the drawer)
- Keep `filterConversations` but remove the `isArchiveTab` branch (non-archived filter is always applied now)

### Task 2.2: New `ArchiveDrawer` component

**File:** `apps/app/components/inbox/archive-drawer.tsx`

```tsx
"use client";

import { ArchiveIcon, ChevronUpIcon } from "lucide-react";
import { useState, useRef, useEffect } from "react";
import { cn } from "@repo/design-system/lib/utils";
import { ScrollArea } from "@repo/design-system/components/ui/scroll-area";
import type { Conversation } from "@repo/domain";

interface ArchiveDrawerProps {
  /** Called when a conversation in the archive is selected */
  onSelect: (id: string) => void;
  selectedId: string | null;
  /** Async loader — called when drawer opens or scrolled to bottom */
  onLoadArchived: () => Promise<Conversation[]>;
  /** Pre-loaded archived conversations (empty initially) */
  conversations?: Conversation[];
}

export const ArchiveDrawer = ({
  onSelect,
  selectedId,
  onLoadArchived,
  conversations: initialConversations = [],
}: ArchiveDrawerProps) => {
  const [isOpen, setIsOpen] = useState(false);
  const [conversations, setConversations] = useState(initialConversations);
  const [isLoading, setIsLoading] = useState(false);

  const open = async () => {
    setIsOpen(true);
    if (conversations.length === 0) {
      setIsLoading(true);
      try {
        const loaded = await onLoadArchived();
        setConversations(loaded);
      } finally {
        setIsLoading(false);
      }
    }
  };

  const close = () => setIsOpen(false);
  const toggle = () => (isOpen ? close() : void open());

  return (
    <div className="relative flex-none border-t-2 border-zinc-700 dark:border-zinc-300">
      {/* Tab handle — always visible at bottom */}
      <button
        type="button"
        onClick={toggle}
        className={cn(
          "flex w-full items-center gap-2 px-4 py-2.5 text-sm font-medium",
          "bg-muted/60 hover:bg-muted transition-colors",
          isOpen && "bg-muted"
        )}
        aria-expanded={isOpen}
        aria-label={isOpen ? "Close archive" : "Open archive"}
      >
        <ArchiveIcon className="size-4 shrink-0" />
        <span>Archive</span>
        <ChevronUpIcon
          className={cn("ml-auto size-4 transition-transform", isOpen && "rotate-180")}
        />
      </button>

      {/* Drawer panel — slides up from the tab */}
      {isOpen && (
        <div
          className={cn(
            "absolute bottom-full left-0 right-0 z-20",
            "h-[50vh] border-2 border-b-0 border-zinc-700 dark:border-zinc-300",
            "bg-background/95 backdrop-blur",
            "flex flex-col"
          )}
        >
          <div className="flex items-center gap-2 border-b border-border/70 px-4 py-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            <ArchiveIcon className="size-3.5" />
            <span>Archived conversations</span>
          </div>
          <ScrollArea className="flex-1">
            {isLoading ? (
              <div className="flex justify-center py-8 text-sm text-muted-foreground">Loading…</div>
            ) : conversations.length === 0 ? (
              <div className="flex justify-center py-8 text-sm text-muted-foreground">No archived conversations</div>
            ) : (
              <div className="space-y-0">
                {conversations.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => { onSelect(c.id); close(); }}
                    className={cn(
                      "w-full text-left px-4 py-3 border-b border-border/40 text-sm",
                      "hover:bg-muted/50 transition-colors",
                      c.id === selectedId && "bg-muted"
                    )}
                  >
                    <div className="font-medium truncate">{c.contact.name || c.contact.phoneNumber}</div>
                    <div className="text-xs text-muted-foreground truncate">{c.messages.at(-1)?.body ?? "—"}</div>
                  </button>
                ))}
              </div>
            )}
          </ScrollArea>
        </div>
      )}
    </div>
  );
};
```

**Integration in `inbox-workspace.tsx`:**
- Remove `filters.showArchived` / `onShowArchivedChange` wiring
- Add `ArchiveDrawer` below the `<InboxSidebar>` conversation list column, passing `onLoadArchived` that fetches `GET /api/inbox/conversations?archivedOnly=1&limit=200`
- When a conversation from the drawer is selected, set `selectedId` as normal — the conversation thread renders in the right pane

### Task 2.3: Archive / Unarchive floating button on conversation header

**When an archived conversation is open (selected conversation has `archivedAt != null`):**
- Show a floating pill banner below the conversation header (above the message thread):

```tsx
{selectedConversation.archivedAt && (
  <div className="flex items-center justify-center gap-3 border-b border-amber-300/40 bg-amber-50/60 px-5 py-2 dark:bg-amber-950/20">
    <ArchiveIcon className="size-4 text-amber-600 dark:text-amber-400" />
    <span className="text-sm text-amber-700 dark:text-amber-300">This conversation is archived</span>
    <Button
      size="sm"
      variant="outline"
      className="ml-auto border-amber-400/60 text-amber-700 hover:bg-amber-100 dark:text-amber-300"
      onClick={() => void handleUnarchive(selectedConversation.id)}
    >
      Unarchive
    </Button>
  </div>
)}
```

**Replace the existing Close/Reopen toggle in `ConversationActionsMenu` with Archive/Unarchive:**

File: `apps/app/components/inbox/conversation-actions-menu.tsx`

- Rename `state.closed` to `state.archived` in the component interface
- Change action payload from `close`/`reopen` to `archive`/`unarchive`
- Update button label: "Archive conversation" / "Unarchive conversation"
- Update icon: keep `ArchiveIcon` from lucide

File: `apps/app/app/api/inbox/conversations/[conversationId]/actions/route.ts`

Add `archive` and `unarchive` to the action enum:
```typescript
const actionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.enum(["pin", "unpin"]) }),
  z.object({ action: z.enum(["mute"]), muteUntil: z.string() }),
  z.object({ action: z.enum(["unmute"]) }),
  z.object({ action: z.enum(["archive"]) }),
  z.object({ action: z.enum(["unarchive"]) }),
  // Keep legacy aliases for backward compat:
  z.object({ action: z.enum(["close"]) }),
  z.object({ action: z.enum(["reopen"]) }),
]);
```

Add cases:
```typescript
case "archive":
case "close":  // legacy alias
  patch.archived_at = now;
  patch.closed_at = now;
  break;
case "unarchive":
case "reopen":  // legacy alias
  patch.archived_at = null;
  patch.closed_at = null;
  break;
```

**Wire `handleUnarchive` in inbox-workspace:**
```typescript
const handleUnarchive = useCallback(async (cid: string) => {
  await fetch(`/api/inbox/conversations/${cid}/actions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "unarchive" }),
  });
  // Remove from local state and refresh
  setLocalConversations(prev => prev.filter(c => c.id !== cid));
  void refreshConversations();
}, [refreshConversations]);
```

**Also handle the inverse — Archive button for open conversations.** Replace the "Close" menu item with "Archive":
- In `ConversationActionsMenu`, change the item copy from "Close conversation" → "Archive conversation"
- Optimistically update `archivedAt` in local state and remove from the normal list

---

## Phase 3 — Auto-archive: campaign settings

### Task 3.1: Add `auto_archive_after_hours` to campaigns table

**New migration:** `supabase/migrations/20260430_campaign_auto_archive.sql`

```sql
alter table public.campaigns
  add column if not exists auto_archive_after_hours integer;

comment on column public.campaigns.auto_archive_after_hours is
  'If set, conversations started by this campaign with no inbound response are automatically archived after this many hours. NULL = no auto-archive.';
```

**Index on campaign_id + last_message_at for the worker sweep:**
```sql
create index if not exists conversations_campaign_unresponded_idx
  on public.conversations (campaign_id, last_message_at desc)
  where archived_at is null
    and campaign_id is not null;
```

### Task 3.2: Campaign settings UI

**File:** `apps/app/components/campaigns-workspace.tsx` (or wherever the campaign edit form lives)

Add a new `<Field>` in the campaign settings form:

```tsx
<Field>
  <FieldLabel htmlFor="auto-archive-hours">Auto-archive unreplied conversations</FieldLabel>
  <div className="flex items-center gap-3">
    <Input
      id="auto-archive-hours"
      type="number"
      min={1}
      max={720}
      placeholder="e.g. 48"
      value={form.autoArchiveAfterHours ?? ""}
      onChange={e => setForm({ ...form, autoArchiveAfterHours: e.target.value ? parseInt(e.target.value) : null })}
      className="w-32"
    />
    <span className="text-sm text-muted-foreground">hours after sending with no response</span>
  </div>
  <FieldDescription>
    Conversations where the contact never replied will be automatically moved to Archive after this period.
    Leave empty to never auto-archive.
  </FieldDescription>
</Field>
```

**API route to save `auto_archive_after_hours`:**
- Add to `PATCH /api/campaigns/[campaignId]` (or create it if missing)
- Validate: nullable integer 1–720
- Update the `campaigns` row

### Task 3.3: Worker sweep — auto-archive unreplied campaign conversations

**New worker job type:** `auto_archive_campaign_conversations`

This is a periodic sweep, not per-message. The simplest approach for alpha: a **scheduled SQL function** via Supabase pg_cron, or a worker tick.

**Preferred: Supabase pg_cron (if enabled), else worker tick.**

**New DB function:**

```sql
-- supabase/migrations/20260430_campaign_auto_archive.sql (continued)
create or replace function app.auto_archive_campaign_conversations()
returns integer
language plpgsql
security definer
as $$
declare
  archived_count integer;
begin
  with to_archive as (
    select c.id
    from public.conversations c
    join public.campaigns ca on ca.id = c.campaign_id
    where c.archived_at is null
      and ca.auto_archive_after_hours is not null
      and c.last_message_at < now() - (ca.auto_archive_after_hours * interval '1 hour')
      -- No inbound message exists for this conversation
      and not exists (
        select 1 from public.messages m
        where m.conversation_id = c.id
          and m.direction = 'inbound'
      )
  )
  update public.conversations
  set archived_at = now()
  from to_archive
  where public.conversations.id = to_archive.id;

  get diagnostics archived_count = row_count;
  return archived_count;
end;
$$;
```

**Worker integration (if no pg_cron):**

File: `apps/worker/src/` — add a scheduled tick that calls this RPC every 15 minutes.

```typescript
// apps/worker/src/jobs/auto-archive-sweep.ts
export const runAutoArchiveSweep = async (admin: SupabaseClient) => {
  const { data, error } = await admin.rpc("auto_archive_campaign_conversations");
  if (error) throw error;
  if ((data as number) > 0) {
    console.log(`[auto-archive] archived ${data} unreplied conversations`);
  }
};
```

---

## Phase 4 — Auto-archive: opt-out conversations

### Task 4.1: Archive conversation on STOP / opt-out in webhook processor

**File:** `packages/database/src/adapters/webhook.ts`

After the existing `subscriber_status = "unsubscribed"` update (around line 929), add:

```typescript
// Auto-archive the open conversation when a contact opts out via STOP keyword.
// This keeps the inbox clean — operators can still find the thread in Archive.
if (consentKeyword === "stop") {
  const archiveUpdate = await admin
    .from("conversations")
    .update({ archived_at: new Date().toISOString() })
    .eq("id", context.conversationId)
    .is("archived_at", null);  // Only if not already archived
  if (archiveUpdate.error) {
    console.error("[webhook] failed to auto-archive on opt-out", archiveUpdate.error);
    // Non-fatal: don't throw, log and continue
  }
}
```

**File:** `packages/database/src/adapters/webhook-domain.ts` — same logic for `user_preferences` opt-out path (around line 1247).

**Verification:** Extend `webhook-button-consent.test.ts` with a test asserting `archived_at` is set when a STOP keyword is received.

---

## Phase 5 — Auto-unarchive on inbound message

### Task 5.1: Unarchive on inbound in webhook processor

**File:** `packages/database/src/adapters/webhook.ts`

In the inbound message handler, after inserting the message and before broadcasting, add:

```typescript
// BORD-XXX: If this conversation was archived, a new inbound message brings it
// back into the normal inbox. Unarchive it so operators see it as a live thread.
if (conversation.archived_at != null) {
  const unarchiveResult = await admin
    .from("conversations")
    .update({ archived_at: null, closed_at: null })
    .eq("id", conversation.id)
    .eq("workspace_id", context.workspaceId)
    .not("archived_at", "is", null);  // Idempotent guard
  if (unarchiveResult.error) {
    console.error("[webhook] failed to unarchive on inbound", unarchiveResult.error);
  } else {
    console.log(`[webhook] unarchived conversation ${conversation.id} on new inbound from ${contact.id}`);
  }
}
```

This fires before the realtime broadcast, so clients receive the updated conversation (with `archived_at = null`) via their existing `onConversationUpdated` handler and it immediately appears in the normal inbox list.

**Verification:**
- Write a test in `packages/database/src/adapters/__tests__/` that mocks a conversation with `archived_at != null` and verifies that processing an inbound message sets `archived_at = null`.
- Also verify that a broadcast is emitted after the unarchive update.

---

## Phase 6 — i18n, polish, and commit-gate

### Task 6.1: i18n keys

Add to `apps/app/messages/en.json` (and es, pt, it, zh with English fallbacks):
```json
"inbox": {
  "archive": {
    "tab": "Archive",
    "empty": "No archived conversations",
    "drawerTitle": "Archived conversations",
    "archived": "This conversation is archived",
    "archiveAction": "Archive conversation",
    "unarchiveAction": "Unarchive",
    "loading": "Loading archive…"
  }
}
```

### Task 6.2: Remove `showArchived` from `filters` state in inbox-workspace

The `filters` object in `InboxWorkspace` currently has `showArchived: boolean`. Remove it:
- Remove `showArchived` from `InboxFilters` type
- Remove `{filters.showArchived ? t("stats.archived") : t("stats.threads")}` in stats bar (always show "threads")
- Remove `onShowArchivedChange` prop from `InboxSidebar`

### Task 6.3: Update `listConversations` in `impl.ts`

```typescript
export const listConversations = async (
  limit = 50,
  offset = 0,
  workspaceId: string,
  options?: { includeArchived?: boolean; archivedOnly?: boolean },
): Promise<Conversation[]> => {
  return listConversationsFromSupabase(
    createAdminClient(),
    limit,
    offset,
    workspaceId,
    options,
  );
};
```

Also update the API route export in `packages/database/src/index.ts` if `listConversations` is re-exported.

### Task 6.4: Commit strategy

Each phase should be a standalone commit on branch `feat/archive-system`:

```
feat(archive): raise conversation limits to 500, add archivedAt to domain
feat(archive): infinite scroll for conversation list
feat(archive): archive drawer replacing archived tab
feat(archive): archive/unarchive action API and UX
feat(archive): auto-archive unreplied campaign conversations
feat(archive): auto-archive on opt-out, auto-unarchive on inbound
feat(archive): i18n keys and filter cleanup
```

---

## Files to change — complete index

| File | Change |
|---|---|
| `packages/database/src/adapters/conversations.ts` | Raise cap to 500, add `includeArchived`/`archivedOnly` options, fix `archivedAt` vs `closedAt` in `hydrateConversationRow` |
| `packages/database/src/adapters/webhook.ts` | Auto-archive on STOP, auto-unarchive on inbound |
| `packages/database/src/adapters/webhook-domain.ts` | Auto-archive on user_preferences opt-out |
| `packages/database/src/impl.ts` | Thread `options` through `listConversations` |
| `packages/domain/src/types.ts` | Add `archivedAt?: string \| null` to `Conversation` |
| `apps/app/app/api/inbox/conversations/route.ts` | Raise MAX to 500, add `includeArchived`/`archivedOnly` query params |
| `apps/app/app/api/inbox/conversations/[conversationId]/actions/route.ts` | Add `archive`/`unarchive` action variants |
| `apps/app/app/inbox/page.tsx` | `listConversations(500, ...)` |
| `apps/app/components/inbox-workspace.tsx` | Remove `showArchived` from filters, add archive drawer fetch callback, add unarchive handler, add archived banner in conversation header |
| `apps/app/components/inbox-sidebar.tsx` | Remove archived tab, add `onLoadMore`/`isLoadingMore` props and scroll sentinel |
| `apps/app/components/inbox/archive-drawer.tsx` | **New** — the folder-tab drawer component |
| `apps/app/components/inbox/conversation-actions-menu.tsx` | Rename Close→Archive, update state interface |
| `apps/app/components/campaigns-workspace.tsx` | Add auto_archive_after_hours field |
| `apps/app/hooks/use-conversation-page.ts` | **New** — pagination hook |
| `apps/app/messages/*.json` | Archive i18n keys |
| `supabase/migrations/20260430_campaign_auto_archive.sql` | **New** — DB migration |

---

## Enterprise SaaS UX rationale

**Why a bottom-anchored drawer, not a sidebar tab?**
The existing tab nav puts Archive at the same visual weight as "All" and "Mine" — this confuses operators who use the tab bar as a workflow queue. Archive is not a work queue; it is a cold-store. Anchoring it to the bottom of the conversation list at floor level signals "this is storage below the active workspace." The thick dark border (2px zinc-700/300) creates a clear visual break — operators who've never used the feature won't accidentally stumble into archived threads.

**Why a floating banner, not replacing the composer?**
Archived conversations might still need to receive a new outbound message (to re-engage). Hiding the composer entirely would prevent this. The amber banner makes the archived state unmissable without blocking action.

**Why auto-unarchive on inbound?**
If a customer replies to a message weeks later, they expect a response. Auto-unarchive surfaces the conversation with the existing `onInboundMessage` notification path (sound + favicon badge) and delivers it to operators as a live thread. Manually hunting for it in Archive would create missed response SLA.

**Why campaign-level auto-archive, not workspace-level?**
Different campaigns have different follow-up windows. A transactional OTP campaign needs no follow-up; a marketing campaign might warrant 48h. Workspace-level defaults can be added later as a thin layer on top (read campaign `auto_archive_after_hours ?? workspace_default`).

---

## Risks and open questions

| Risk | Mitigation |
|---|---|
| Infinite scroll + realtime interplay: a new inbound conversation might land at offset-0 after user has scrolled deep, causing a gap | `refreshConversations()` on `onConversationCreated` already merges new ids at the front via `mergeConversations`. Infinite scroll only appends to the end — the two paths don't conflict. |
| Auto-archive sweep double-firing | The `is("archived_at", null)` guard on the DB update is idempotent. The RPC uses `where archived_at is null` — safe against concurrent runs. |
| 500-conversation initial load: SSR latency | The `listConversationsFromSupabase` does N+1 queries (contacts, messages, assignees per batch). With 500 rows the messages sub-query becomes large. Mitigation: add a `LIMIT 3` to the messages sub-select (last 3 per conversation for preview). This reduces response payload from ~2MB to ~300KB. |
| Webhook unarchive race with realtime broadcast | The unarchive DB write happens before the realtime event is emitted. Clients receive `onConversationUpdated` with the updated row (archived_at=null). `mergeConversations` will push it back into the normal list. No race condition. |
| `campaign_id` on conversations: currently optional and not always set | Auto-archive sweep only fires when `campaign_id IS NOT NULL` — safe. Linking conversations to campaigns is a separate concern already tracked. |
