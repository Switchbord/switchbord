# Notification Stack Handoff — v0.15.20

> Authored 2026-05-03 after PR #1026 merged.
> Merge commit: `c43dbddc50d5aade9af14e540e88f25a04991a7b`

## Architecture Overview

```
┌─────────────────────────────────────────────────────────────┐
│  /inbox  (inbox-workspace.tsx)                              │
│                                                             │
│  ┌─ useInboxNotifications(selectedId) ─────────────────┐   │
│  │  onInboundMessage(convId, notification)              │   │
│  │    ├─ suppressed if selected + visible + focused     │   │
│  │    ├─ else: increment unread, play sound             │   │
│  │    ├─ if hidden/unfocused → try native notification  │   │
│  │    └─ fallback → in-app popup toast                  │   │
│  └─────────────────────────────────────────────────────┘   │
│                                                             │
│  ┌─ Notification Permission CTA ───────────────────────┐   │
│  │  Shows when:                                         │   │
│  │    popupEnabled + (default permission | no record)   │   │
│  │  onClick → requestPermission (user gesture)          │   │
│  │  Saves device record to localStorage                 │   │
│  └─────────────────────────────────────────────────────┘   │
│                                                             │
│  ┌─ Realtime subscription ─────────────────────────────┐   │
│  │  Supabase channel → processRealtimeMessage()         │   │
│  │    → buildNotificationFromMessageRecord()            │   │
│  │    → onInboundMessage(convId, notification)          │   │
│  └─────────────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────┐
│  /user/settings  (user-settings-form.tsx)                   │
│  ┌─ Notifications card ────────────────────────────────┐   │
│  │  Switch: popupEnabled on/off                         │   │
│  │  On toggle-on → requestPermission (user gesture)     │   │
│  │  Denied warning (hydration-safe, mount-gated)        │   │
│  │  Saves to /api/user/settings PATCH                   │   │
│  └─────────────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────┐
│  Browser Layer                                              │
│  ┌─ browser-message-notifications.ts ──────────────────┐   │
│  │  getBrowserMessageNotificationPermission()           │   │
│  │  requestBrowserMessageNotificationPermission()       │   │
│  │  showBrowserMessageNotification(notification)        │   │
│  │  saveBrowserNotificationDeviceRecord(permission)     │   │
│  │  hasGrantedBrowserNotificationDeviceRecord()         │   │
│  └─────────────────────────────────────────────────────┘   │
│  ┌─ notification-prefs.ts ─────────────────────────────┐   │
│  │  localStorage: switchbord.notifications              │   │
│  │  { soundEnabled, soundVariant, visualEnabled,        │   │
│  │    popupEnabled }                                    │   │
│  └─────────────────────────────────────────────────────┘   │
│  ┌─ notification-sounds.ts ────────────────────────────┐   │
│  │  playNotificationSound(variant)                      │   │
│  │  warmAudioContext()                                   │   │
│  └─────────────────────────────────────────────────────┘   │
│  ┌─ favicon-badge.ts ─────────────────────────────────┐    │
│  │  startFaviconBadge(count) / stopFaviconBadge()      │   │
│  └─────────────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────┐
│  Server / Database                                          │
│  ┌─ user-settings.ts adapter ──────────────────────────┐   │
│  │  normalizeNotificationPreferences()                  │   │
│  │    popupEnabled: raw.popupEnabled !== false           │   │
│  │    → default ON for missing/old rows                 │   │
│  └─────────────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────────────┘
```

## File Index

| File | Role |
|------|------|
| `apps/app/lib/browser-message-notifications.ts` | Browser Notification API wrappers, device record persistence |
| `apps/app/lib/notification-prefs.ts` | Local notification preferences (localStorage) |
| `apps/app/lib/notification-sounds.ts` | Audio playback for notification sounds |
| `apps/app/lib/favicon-badge.ts` | Favicon unread badge |
| `apps/app/lib/msn-popup-notifications.ts` | In-app popup notification builder |
| `apps/app/hooks/use-inbox-notifications.ts` | Core notification decision engine hook |
| `apps/app/hooks/use-inbox-notifications.test.tsx` | Tests for notification hook (11 cases) |
| `apps/app/components/inbox-workspace.tsx` | /inbox CTA, realtime wiring, permission state |
| `apps/app/components/inbox/msn-popup-notification.tsx` | In-app popup card component |
| `apps/app/components/user-settings/user-settings-form.tsx` | User settings notification toggle |
| `packages/database/src/adapters/user-settings.ts` | Server-side preference normalization |
| `apps/app/messages/en.json` | i18n strings (notifications.enableDesktop, notifications.blocked) |

## Key Design Decisions

### 1. User preference defaults ON, browser permission is separate

Server-side `normalizeNotificationPreferences()` returns `popupEnabled: true` when the
field is missing or undefined. This means new operators get notifications enabled by
default without a migration.

Browser permission (`Notification.permission`) is checked independently. The app never
assumes granted permission just because the user preference is on.

### 2. Chrome user-gesture requirement

Chrome blocks or quietly ignores `Notification.requestPermission()` calls that are not
triggered by a user gesture. Both prompt paths use explicit button clicks:

- `/inbox` stats bar: "Enable desktop notifications" button
- `/user/settings`: Switch toggle-on event

### 3. Device record in localStorage (not Dexie)

Per-browser/device permission state is stored in localStorage under
`switchbord.notificationDevice`. This was chosen over Dexie to avoid schema migration
risk in a low-risk patch release.

If Dexie persistence is required later, move this record into the existing inbox-cache
Dexie layer with a schema version bump, keeping the same helper API surface.

### 4. Selected-conversation suppression is visibility-gated

Prior behavior suppressed notifications for the selected conversation unconditionally.
Now suppression only applies when `document.hidden === false && document.hasFocus() === true`.

If the operator has a conversation selected but the tab is hidden or window unfocused,
notifications still fire. This prevents missed messages when alt-tabbed.

### 5. Native vs in-app notification routing

| State | Native browser notification | In-app popup |
|-------|---------------------------|--------------|
| Hidden tab + granted permission + device record | Yes | No (native shown) |
| Hidden tab + no permission/record | No | Yes |
| Unfocused window + granted + record | Yes | No |
| Visible + focused + unselected conversation | No | Yes |
| Visible + focused + selected conversation | Suppressed | Suppressed |

### 6. SSR/hydration safety

Both `/inbox` and `/user/settings` initialize notification permission state as
`"unsupported"` with mounted=false, then read the real browser state in `useEffect`.
UI elements that depend on permission state only render after `mounted === true`.

## Current Limitations

1. **No closed-tab/browser notifications.** `new Notification()` requires live page JS.
   True WhatsApp-like closed-tab notifications need Service Worker + Push API + server
   push infrastructure.

2. **Sound/visual prefs are local-only.** Only `popupEnabled` syncs to the server.
   `soundEnabled`, `soundVariant`, `visualEnabled` are per-browser localStorage.

3. **Device record is localStorage.** Clearing site data requires re-enabling
   notifications even if Chrome still has permission granted.

4. **No notification diagnostics UI.** When users report "notifications don't work"
   there is no in-app surface showing permission state, device record, or failure reason.

## Suggested Future Work (Priority Order)

1. **Test coverage hardening** — unit tests for `browser-message-notifications.ts`
   helpers, UI tests for /inbox CTA states, hydration tests for user-settings denied
   warning.

2. **Device record migration to Dexie** — if strict requirement exists. Keep
   localStorage as fallback.

3. **Server-synced notification prefs** — expand beyond `popupEnabled` to include
   sound/visual settings. Decide per-user-global vs per-device split.

4. **Service Worker + Push API** — full closed-tab notification path. Requires:
   service worker registration, PushManager subscription, server-side push subscription
   storage (workspace+user+device scoped), VAPID key management, worker fanout on
   inbound webhook, unsubscribe/retention, and browser lifecycle handling.

5. **Notification center / diagnostics** — settings surface showing: app pref state,
   browser permission, device record, last prompted, last native attempt, skip reason.
