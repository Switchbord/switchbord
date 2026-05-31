# Inbox popup notifications — rollout notes

Operational reference for the MSN-style popup notification system added in
PR [#868](https://github.com/Switchbord/switchbord/pull/868) and reliability-hardened
through the BORD-501 phase plan (BORD-502 → BORD-507, all merged). Read this
before touching the realtime → notification path or flipping any
notification-related preference defaults.

> **Scope.** This doc covers the **inbox popup** for new inbound messages —
> not Supabase Auth emails (see [`SUPABASE_AUTH_EMAIL.md`](../SUPABASE_AUTH_EMAIL.md)),
> not workspace invite emails (see [`WORKSPACE_INVITE_EMAIL.md`](../WORKSPACE_INVITE_EMAIL.md)),
> and not realtime deploy notifications (`feat(app): realtime deploy notifications…`,
> #1103).

---

## 1. What the popup actually is

Two surfaces, gated by a single eligibility funnel:

1. **Browser-system notification** (the OS-level toast). Used when the operator
   has granted permission AND their browser has stored the consent record for
   this device. The hook prefers this path when the tab is hidden or the window
   is unfocused, because a system notification stays visible after the operator
   refocuses elsewhere.
2. **In-app popup** (the MSN-style sliding card rendered inside the inbox).
   Used when (a) the browser path is unavailable (no permission, no device
   consent, or simply not appropriate), OR (b) the operator is on the tab and
   the message arrived for a non-selected conversation.

Both paths share the same eligibility check and message-build pipeline.

## 2. The visibility/focus gate

| Tab visible | Window focused | Selected conv | Other conv |
|-------------|----------------|---------------|-----------|
| Yes         | Yes            | No popup, no sound, no unread bump | In-app popup + sound + unread |
| Yes         | No             | Browser system notification + sound + unread | Browser system notification + sound + unread |
| No (hidden) | n/a            | Browser system notification + sound + unread | Browser system notification + sound + unread |

The rule is enforced in two places that MUST stay in sync:

- `shouldDisplayMsnPopupNotification({ hasFocus, hidden })` →
  `hidden || !hasFocus` — selects browser-system vs in-app surface.
- `onInboundMessage` in [`use-inbox-notifications.ts`](../../apps/app/hooks/use-inbox-notifications.ts):
  short-circuits the WHOLE pipeline (no popup, no sound, no badge) only when
  the message is for the currently selected conversation AND the tab is
  visible AND focused. If any of those three is false, the operator gets a
  signal.

The intent: the operator already sees the message land in the open thread, so
duplicating that with a popup is noise. Every other combination is a legitimate
"you missed something" signal.

## 3. Eligibility (who gets notified)

Source of truth: `canNotifyOperatorForConversation` in
[`apps/app/lib/msn-popup-notifications.ts`](../../apps/app/lib/msn-popup-notifications.ts).

The rules (evaluated in order):

1. **Falsy conversation → no.** Defensive guard.
2. **Unassigned conversation** (no assignees array, no `assignee.id`, AND
   `assignmentStatus === "unassigned"`) → **yes** for every operator. Anyone
   with inbox access should be alerted so the conversation can be picked up.
3. **Assigned conversation, current operator in the assignee set** → **yes**.
4. **Assigned conversation, current operator NOT in the assignee set** →
   **no**. Other operators' work doesn't surface as popups for you.

The assignee set is the union of `conversation.assignees[*].id` and
`conversation.assignee?.id` (legacy single-assignee field). Both must remain
in sync after assignment mutations or the gate misfires.

## 4. The realtime → notification flow

Single-path-only by design. See [`apps/app/components/inbox-workspace.tsx`](../../apps/app/components/inbox-workspace.tsx)
around lines 2680–2740 for the live subscription.

```
Supabase Broadcast (workspace channel)
        │
        ▼
onMessageNew(payload)
        │
        ├── applyRealtimeRecord(payload)             // merges into local state
        ├── queueConversationRefresh(conversationId) // safety-net hydration
        ▼
buildNotificationForRealtimePayload(payload)
        │
        ├── getInboundNotificationCandidateFromRealtimePayload  // payload → candidate
        ├── lookup conversation in localConversationsRef
        ├── canNotifyOperatorForConversation(conversation, operatorId)
        ▼
onInboundMessage(conversationId, notification)
        │
        ├── if visible+focused+selected → return (no signal)
        ├── setUnreadCount += 1
        ├── if popupEnabled && notification:
        │     try browser-system notification (hidden/unfocused only)
        │     → fall back to in-app popup if denied/unavailable
        └── if soundEnabled → play notification sound
```

### Why broadcast and only broadcast

The original implementation also ran a `postgres_changes` INSERT listener as a
notification source. That dual-path arrangement was the dominant cause of
duplicate popups and was removed in BORD-503 (Phase 1). The `postgres_changes`
listener for the `messages` table is gone; only `message_drafts` keeps a
`postgres_changes` subscription, and that path does NOT touch notifications.

`notifyForInboundMessageRecord` (the legacy fetch-then-decide helper at the top
of `inbox-workspace.tsx`) is still **exported** so external callers can reuse
it, and it's still **invoked** by the internal `_notifyForInboundMessage`
callback (underscored to signal "intentionally unused at the call site, kept
for compatibility"). It's covered by tests via the `notifyForInboundMessageRecord`
export. Don't remove it without first auditing dependents.

### Conversation-not-yet-in-local-state fallback (BORD-504, Phase 2)

`notifyForInboundMessageRecord` is the fallback when a broadcast arrives for a
conversation that isn't in `localConversationsRef` (e.g. a brand-new inbound
from a contact that's never messaged before). It:

1. Looks up `conversationId` in `localConversations`. If found and the operator
   is eligible → builds the notification and dispatches.
2. If not found → fetches `/api/inbox/conversations?ids={conversationId}`,
   hydrates the conversation via the `onConversationFetched` callback (which
   merges into `localConversations`), re-runs the eligibility check, and
   dispatches.
3. If the fetch fails OR the operator is not eligible → returns `null`,
   silently dropping the candidate.

The `queueConversationRefresh` call in the broadcast handler covers the
SAME hydration need from a different angle (it triggers a full refresh on the
next debounce tick), so the fetch fallback is belt-and-braces for the
brand-new-conversation case where the operator must see the popup BEFORE the
next refresh fires.

## 5. Duplicate-avoidance guardrails

These are the load-bearing invariants:

1. **One realtime path emits notifications.** Broadcast only. `postgres_changes`
   no longer subscribes to the `messages` table. Re-introducing that
   subscription will produce duplicate popups.
2. **One in-app popup state slot.** `popupNotification: MsnPopupNotification | null`
   in the hook. A second arriving popup replaces the first (intentional —
   newer messages take precedence; auto-dismiss timer resets).
3. **Browser-system notifications are tagged by conversation id.** The
   `showBrowserMessageNotification` implementation uses a tag so multiple
   messages from the same conversation collapse into one OS toast.
4. **The selected-thread early-return short-circuits BEFORE setUnreadCount.**
   Important: if a regression moves the unread bookkeeping above the
   visible+focused+selected guard, the badge will drift up while no popup
   shows.
5. **Eligibility is checked twice on the fallback path** — once against the
   `localConversation` (cheap, in-memory), once against the freshly fetched
   conversation. Both must agree before dispatch.

If a duplicate popup is reported in production:

- Open DevTools → Application → Service Workers / Notifications. Confirm
  whether the duplicate is a browser-system + in-app pair (a bug — they
  should be mutually exclusive per the visibility gate) or two browser-system
  notifications (a bug in OS-tag collapsing or two tabs both holding focus).
- Check the network panel for the realtime channel. If you see both `messages`
  postgres_changes AND broadcast carrying the same payload, the
  `postgres_changes` regression has crept back in.
- Verify `selectedIdRef.current` is in sync. The ref is updated in a
  `useEffect` on `selectedConversationId` change. A render-vs-effect
  ordering bug here would let stale "selected" state leak through.

## 6. Feature flags / configuration

There is **no env-var feature flag** for the popup system. The behavior is
gated by per-operator preferences stored in localStorage at
`switchbord.notifications`:

| Pref | Default | Effect |
|------|---------|--------|
| `soundEnabled` | `true` | Plays the notification sound on eligible inbound messages. |
| `soundVariant` | `"ding"` | One of `pop` / `ding` / `soft`. |
| `visualEnabled` | `true` | Controls the favicon-badge (unread count). |
| `popupEnabled` | `true` | Controls BOTH the in-app popup AND the browser-system notification. When `false`, the operator still sees unread badges and hears sound (if enabled), but no popup card and no OS toast. |

Per-device by design — they're not synced via Supabase. A future migration to
`operator_preferences` is contemplated in the
[`notification-prefs.ts`](../../apps/app/lib/notification-prefs.ts) header
comment but not implemented.

Operators change the prefs through the user-settings form
([`apps/app/components/user-settings/user-settings-form.tsx`](../../apps/app/components/user-settings/user-settings-form.tsx)).
A diagnostics panel reads the current state at
[`apps/app/components/user-settings/notification-diagnostics.tsx`](../../apps/app/components/user-settings/notification-diagnostics.tsx).

## 7. Browser-system notification consent

The browser-system path is OPTIONAL. The hook gracefully falls back to the
in-app popup when:

- `Notification.permission !== "granted"` for the current origin.
- No device consent record exists in localStorage (operators must explicitly
  opt in per device — implemented by `saveBrowserNotificationDeviceRecord`).
- `showBrowserMessageNotification` returns `false` (notification API not
  available, e.g. private/incognito mode in some browsers).

The opt-in flow lives in the notification-permission components and is
exercised when the operator first interacts with the popup-enabled pref.

## 8. Dependencies and historical context

- **BORD-502 Phase 0 (Done):** added test coverage that reproduced the
  popup-non-display bug in a unit + integration form before any code change.
- **BORD-503 Phase 1 (Done, [#898](https://github.com/Switchbord/switchbord/pull/898)):**
  restored notification candidates for broadcast events. Closed the
  postgres_changes dual-path duplicate-popup hole.
- **BORD-504 Phase 2 (Done, [#897](https://github.com/Switchbord/switchbord/pull/897)):**
  added the fetch-then-decide fallback in `notifyForInboundMessageRecord` so
  brand-new conversations not yet in `localConversations` still get a popup.
- **BORD-505 Phase 3 (Done):** hardened the assignment-eligibility check
  after fixing the assignee-hydration regression on direct-load /
  page-refresh. This is the real fix for what the original ticket referenced
  as "PR #855" — that PR (`fix(inbox): guard conversation unassignment`)
  was **closed without merge**; BORD-505 shipped the actual hardening via a
  different commit path. No outstanding dependency.
- **BORD-507 (Done):** required explicit unassign intent (separate
  reliability fix that prevents a UI-level mis-mutation of the assignee
  set, which would have affected popup eligibility).

## 9. Manual QA checklist

Run before every release that touches `use-inbox-notifications.ts`,
`msn-popup-notifications.ts`, `browser-message-notifications.ts`,
`inbox-workspace.tsx` (realtime subscription or notification-related code),
or `notification-prefs.ts`. Cover at least Chromium; add Safari / Firefox if
the project QA matrix expands.

### Pre-flight

- [ ] `pnpm test --run` passes (in particular
  `apps/app/hooks/use-inbox-notifications.test.tsx`,
  `apps/app/lib/msn-popup-notifications.test.ts`,
  `apps/app/lib/browser-message-notifications.test.ts`).
- [ ] Logged in as an operator with at least one assigned conversation AND
  one unassigned conversation in the workspace.
- [ ] In a separate tab/window/device, prepared to send inbound messages to
  the test workspace (e.g. via the customer-side widget, a WhatsApp test
  number, or a webhook injection script).

### Visibility / focus matrix

| # | Setup | Expected |
|---|-------|----------|
| 1 | Tab visible + focused, selected conversation = thread A. Send inbound to thread A. | No popup. No sound. No unread bump. |
| 2 | Tab visible + focused, selected = A. Send inbound to thread B (eligible). | In-app popup for thread B. Sound. Unread badge +1. |
| 3 | Tab visible + focused, selected = A. Send inbound to thread B (NOT eligible — assigned to other operator). | No popup. No sound. No unread bump. |
| 4 | Tab visible + UNFOCUSED (click another window), selected = A. Send inbound to thread A. | Browser-system notification fires (or in-app fallback if browser path unavailable). Sound. Unread bump. |
| 5 | Tab HIDDEN (switch to another tab), selected = A. Send inbound to any thread. | Browser-system notification fires (or in-app fallback). Sound. Unread bump. |
| 6 | Re-focus the inbox tab after #5. | Favicon badge clears. Unread count resets to 0. |

### Fetch-then-decide fallback

| # | Setup | Expected |
|---|-------|----------|
| 7 | Send an inbound from a contact that has NEVER messaged this workspace before, while the inbox is open in a hidden tab. | Popup fires. The new conversation appears in the inbox list when the operator returns. The `/api/inbox/conversations?ids=…` fetch is visible in DevTools network panel. |
| 8 | Same as #7 but with the conversation assigned to a different operator. | No popup. The conversation still appears in the inbox list (hydration is independent of notification eligibility). |

### Duplicate avoidance

| # | Setup | Expected |
|---|-------|----------|
| 9 | With the inbox open in TWO tabs, send a single inbound message. | Both tabs may show a popup (per-tab state), but neither tab should fire two popups for the same message. |
| 10 | Send two inbound messages to the same thread within 1 second. | Two popups fire in sequence (newer replaces older). Sound plays twice (or once, depending on browser audio policy). |
| 11 | Inspect DevTools network → WS frames. | Only ONE realtime path delivers each message (broadcast). No `postgres_changes` for `messages`. |

### Preferences

| # | Setup | Expected |
|---|-------|----------|
| 12 | Set `popupEnabled = false` via the user-settings form. Send eligible inbound. | No popup card. No browser-system notification. Sound still plays (if `soundEnabled`). Unread badge still updates. |
| 13 | Set `soundEnabled = false`, leave `popupEnabled = true`. Send eligible inbound. | Popup shows. No sound. Unread badge updates. |
| 14 | Refresh the page after toggling either pref. | The pref persists (read from localStorage on mount). |

### Browser support

Run at minimum #1–#11 on:

- [ ] Chromium (Chrome / Edge / Brave latest)
- [ ] Firefox latest
- [ ] Safari latest (macOS)

Browser-system notifications behave differently across browsers (Safari has
stricter focus requirements, Firefox uses a different tag-collapse policy).
The in-app fallback should be identical across all three.

### Rollback path

The popup system has no rollout flag and no kill switch — it ships behind
operator opt-out (`popupEnabled = false` on a per-device basis). If a
post-deploy regression makes popups misbehave, the operational mitigation
is to communicate the workaround to affected operators and ship a fix.

For systemic regressions (e.g. duplicate popups across all operators), the
fastest rollback is a `git revert` of the offending commit pushed to a
hotfix branch.

## 10. Related files

- Hook: [`apps/app/hooks/use-inbox-notifications.ts`](../../apps/app/hooks/use-inbox-notifications.ts)
  (`useInboxNotifications`, `shouldDisplayMsnPopupNotification`)
- Hook tests: [`apps/app/hooks/use-inbox-notifications.test.tsx`](../../apps/app/hooks/use-inbox-notifications.test.tsx)
- Popup component: [`apps/app/components/inbox/msn-popup-notification.tsx`](../../apps/app/components/inbox/msn-popup-notification.tsx)
- Realtime payload → candidate: [`apps/app/lib/msn-popup-notifications.ts`](../../apps/app/lib/msn-popup-notifications.ts)
  (`getInboundNotificationCandidateFromRealtimePayload`, `canNotifyOperatorForConversation`,
  `buildMsnPopupNotification`)
- Realtime → notification dispatch: [`apps/app/components/inbox-workspace.tsx`](../../apps/app/components/inbox-workspace.tsx)
  (search for `onMessageNew`, `buildNotificationForRealtimePayload`, `notifyForInboundMessageRecord`)
- Preferences: [`apps/app/lib/notification-prefs.ts`](../../apps/app/lib/notification-prefs.ts)
  (storage key: `switchbord.notifications`)
- Sounds: [`apps/app/lib/notification-sounds.ts`](../../apps/app/lib/notification-sounds.ts)
- Favicon badge: [`apps/app/lib/favicon-badge.ts`](../../apps/app/lib/favicon-badge.ts)
- Linear: BORD-501 (parent), BORD-502 / BORD-503 / BORD-504 / BORD-505 /
  BORD-506 / BORD-507 (phase children).
