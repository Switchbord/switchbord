# Switchbord Inbox Realtime PRD (MVP -> V1)

Status: Draft for implementation
Owner: Product + UX
Last updated: 2026-04-12
Scope: apps/app inbox experience, setup -> inbox -> operations/runtime flow, Supabase Realtime behavior

## 1) Problem statement

Switchbord is inbox-first, but the current operator inbox has reliability and UX gaps that make day-to-day support risky:

- Realtime is wired in UI code but was not receiving workspaceId from `/inbox` page, so subscriptions were not active in normal flow.
- Realtime update strategy is expensive and fragile: every `messages` table change triggers a full conversation refetch.
- Optimistic sends are not fully reconciled; success depends on separate realtime events arriving.
- State handling is thin (limited loading/empty/error/reconnect states), reducing operator trust.
- Security model is still transitional: many reads use admin-scoped database access under internal endpoints, while browser calls hit internal routes.
- Multi-tenant routing has improved for onboarding, but parts of data access still rely on default workspace resolution patterns.

Impact:
- Operators can miss timely updates, duplicate sends, or lose confidence in message state.
- As traffic grows, realtime fan-out and refetch patterns will degrade.
- Privacy/compliance posture is harder to defend without stronger route-level authz and telemetry hygiene.

## 2) Current product flow review (setup -> inbox -> runtime/operations)

Observed flow in repo:

1. `/` resolves operator access
   - active membership -> `/inbox` or `/setup` based on onboarding completeness
   - no workspace -> `/create-workspace`
   - pending -> `/pending-access`

2. `/setup`
   - onboarding checklist, provider secret setup, route to inbox for controlled send

3. `/inbox`
   - server fetches conversations/templates/runtime/settings
   - client workspace with queue list, thread, contact drawer, composer
   - optimistic send + realtime refresh logic

4. `/runtime` and `/operations`
   - operational context for queue/webhook/outbox/audit status

What is working:
- Correct high-level app IA and operator navigation model.
- Useful setup readiness framing and operational pages.
- Existing inbox supports quick actions, template/freeform send modes, and contact context.
- Durable backend primitives exist: outbox jobs, status reconciliation, service window checks, audit logs.

Primary gaps to fix in MVP:
- Realtime wiring consistency and connection-health UX.
- Deterministic optimistic-update reconciliation.
- Richer empty/error/loading/accessibility states.
- Cleaner auth/authz path between browser and internal APIs.

## 3) Personas and Jobs-to-be-Done

1. Support Agent (primary)
- JTBD: "When a customer replies, help me see it immediately, reply safely, and know whether my message actually sent."
- Needs: low-latency updates, confidence state, minimal friction, clear error recovery.

2. Support Lead / Ops Manager
- JTBD: "When support volume spikes, help me triage quickly and spot risk (failed sends, template-only windows, backlog)."
- Needs: queue visibility, robust filters, SLA-like indicators, reliable status metrics.

3. Platform Operator / Admin
- JTBD: "When onboarding a workspace, help me validate credentials and transition from setup to live inbox without guesswork."
- Needs: clear readiness gating, safe rollout controls, auditability.

4. Compliance/Security stakeholder (secondary)
- JTBD: "When auditing communications, help me verify access control, event logs, and privacy-safe telemetry."
- Needs: least-privilege data paths, audit coverage, GDPR-aware instrumentation.

## 4) Goals and non-goals

Goals (MVP -> V1):
- Make inbox realtime behavior trustworthy and scalable for operator usage.
- Ensure optimistic sending is deterministic and self-healing.
- Improve core usability and accessibility for high-frequency workflows.
- Add product telemetry that measures operator outcomes (not vanity metrics).
- Strengthen security/privacy posture for inbox reads/writes.

Non-goals (for this PRD scope):
- Omnichannel expansion beyond WhatsApp.
- Full custom no-code workflow builder inside inbox.
- Full mobile-native operator app.
- AI assistant features.

## 5) Scope

### MVP (P0 hardening)
In:
- Fix workspace-scoped realtime subscription activation from inbox route.
- Introduce explicit realtime lifecycle states (connecting, live, reconnecting, offline).
- Improve optimistic send model with ack timeout + rollback/retry behavior.
- Add core list/thread/composer states (loading, empty, error, no results).
- Add foundational inbox analytics events and error instrumentation.
- Basic accessibility pass for keyboard, focus, semantics, live updates.

Out:
- Assignment workflows, bulk actions, advanced macros.
- Presence/avatar-level collaborative editing.

### V1 (P1 enhancement)
In:
- Structured event model (Broadcast-first for conversation/message events where appropriate).
- Advanced filtering and triage (unread, status, service-window, assignee/queue).
- Keyboard shortcuts and power-user navigation.
- Improved reconciliation contract (client_message_id-based idempotent merge).
- Deeper runtime integration surfaces (contextual warnings and direct drilldowns).

Out:
- Multi-channel inbox unification.
- Fully custom analytics suite; external BI remains source for deep reporting.

## 6) UX information architecture and interaction model

Target IA (desktop-first):

A) Header band
- Workspace context, environment/build badge, connectivity indicator, high-level counters.

B) 3-pane workspace
- Left: Queue list + search + filters + saved views (MVP: basic filters; V1: configurable views)
- Center: Conversation timeline + composer + quick actions
- Right: Contact context drawer (profile, tags, notes, subscriber state, commerce signals)

C) Contextual status rail
- Service-window state, template eligibility, send errors, runtime warning links.

Core interaction model:
- Selecting a conversation updates center/right panes without full page reload.
- New inbound messages update timeline and list ordering in near realtime.
- Send actions:
  - freeform send (if eligible)
  - template send (always allowed per provider rules if template approved)
- If send fails, operator gets inline reason + one-click retry.
- If realtime disconnects, operator sees non-blocking banner and auto-retry behavior.

## 7) Realtime behavior model

### 7.1 Event sources

MVP:
- Continue Postgres changes subscription on `public.messages` filtered by workspace.
- Trigger targeted conversation refresh, but batch/debounce refreshes per conversation.

V1:
- Move to a hybrid model:
  - Broadcast channels for UX-focused events (`conversation.updated`, `message.appended`, `message.status_changed`)
  - Postgres changes retained as safety net and backfill trigger
- Prefer private channels + explicit authorization policies.

### 7.2 Subscription topology

Recommended channel naming:
- `workspace:{workspaceId}:inbox`
- Optional V1 split:
  - `workspace:{workspaceId}:conversations`
  - `workspace:{workspaceId}:messages`

Rules:
- One active workspace channel per user session.
- Subscribe once per workspace; cleanly remove on unmount or workspace switch.
- Handle lifecycle statuses and expose to UI:
  - SUBSCRIBED -> live
  - CHANNEL_ERROR/TIMED_OUT/CLOSED -> reconnecting/offline state

### 7.3 Optimistic updates

On send:
1. Create local optimistic message with:
   - temporary `id` (`local-*`)
   - generated `client_message_id` (uuid)
   - status `queued`
2. Insert message immediately in timeline.
3. POST send request including `client_message_id`.
4. Mark optimistic item as acknowledged when server/realtime returns canonical row.

### 7.4 Reconciliation

Deterministic merge order:
1. Match by `client_message_id` (primary)
2. Fallback by provider message id if available
3. Fallback by `(direction, body hash, createdAt proximity)` only as emergency

Timeout behavior:
- If no ack within 8-10s:
  - show "Waiting for confirmation" state
  - trigger single conversation refetch
- If still unresolved after retry window:
  - mark as failed/pending review, show retry CTA

De-duplication:
- Ensure optimistic and canonical rows collapse into one item.
- Ignore out-of-order older status transitions.

### 7.5 Supabase Realtime best practices

- Use authenticated browser client from shared auth package (`@repo/auth/client`) for consistent session/JWT behavior.
- Avoid wildcard handlers where possible; subscribe to needed events only.
- Debounce refetches and coalesce multiple row changes into one refresh tick.
- Keep payloads lean; avoid forcing large row payload fan-out for every visual update.
- Prefer Broadcast for high-fanout UX events at scale; keep Postgres changes for correctness/backstop.
- Track and instrument subscription health and reconnect rates.

## 8) States, empty/error/loading, accessibility

Required states (MVP):

Queue/list states
- Initial loading (`Skeleton` list rows)
- Empty workspace (`Empty` with setup CTA)
- No search results (`Empty` with "clear filters")
- Error loading queue (`Alert` with retry)

Thread states
- No conversation selected
- Loading conversation
- Message-send in progress (button loading/spinner)
- Send failure inline banner + retry

Realtime states
- Connecting
- Live
- Reconnecting
- Offline fallback (manual refresh available)

Accessibility requirements
- Keyboard-first navigation (queue list, composer actions).
- `aria-selected` and visible focus states on queue rows.
- Proper label association for form fields.
- `aria-live="polite"` region for new inbound message announcements.
- Color contrast compliance for status badges and error text.

## 9) shadcn component guidance (concrete)

Use current design-system shadcn primitives consistently:

Layout and navigation
- `ResizablePanelGroup` + `ResizablePanel` + `ResizableHandle` for 3-pane inbox
- `Tabs` for high-level queue filters (All/Open/Pending/Template-only/Resolved)
- `Command` for quick search and jump-to-conversation

Feedback and state
- `Skeleton` for list/thread loading placeholders
- `Empty` for zero states
- `Alert` for error/system warnings
- `Sonner` toast for ephemeral success/failure notices
- `Badge` for status chips

Composer and actions
- Replace native `<select>` with shadcn `Select`
- Use `Textarea`, `Button`, `Tooltip`, `DropdownMenu` for send affordances
- Optional V1: `Dialog` for confirm-destructive actions, `Sheet` for mobile contact drawer

Data presentation
- `ScrollArea` for queue/thread panes
- `Avatar` for participant cues
- `Kbd` in shortcut hints (V1)

## 10) Analytics and telemetry

Principles:
- Track operator outcomes and reliability, not just clicks.
- No raw message body in analytics events.
- Use stable event names + versioned schema.

MVP event taxonomy:
- `inbox_view_loaded`
- `inbox_conversation_opened`
- `inbox_message_send_attempted`
- `inbox_message_send_succeeded`
- `inbox_message_send_failed`
- `inbox_realtime_connected`
- `inbox_realtime_disconnected`
- `inbox_realtime_reconnected`
- `inbox_service_window_block_shown`

Key properties:
- workspace_id
- conversation_id
- send_mode
- service_window_state
- latency_ms (action -> visible confirmation)
- error_code (normalized)

Operational dashboards:
- Send success rate by mode
- Realtime disconnect/reconnect rate
- Ack latency p50/p95
- Manual refresh fallback usage

## 11) Security and privacy considerations

- Browser should not depend on shared internal API key flows.
- Move toward user-authenticated BFF-style app routes for inbox reads/writes (server enforces membership + role).
- Reduce admin-client exposure for operator paths; preserve service-role usage for worker/runtime internals.
- Enforce workspace-scoped authorization on all inbox endpoints.
- Preserve audit logs for outbound send actions and sensitive state changes.
- Keep PII and message content out of analytics payloads.
- Align with GDPR guidance: minimization, retention controls, auditable opt-out and subscriber-state enforcement.

## 12) Rollout plan

Phase 0 (done in this branch)
- Wire workspaceId from `/inbox` page into inbox workspace component to activate intended workspace realtime subscription.

Phase 1 (MVP hardening)
- Add realtime lifecycle UI + instrumentation.
- Add deterministic optimistic reconciliation and retry UX.
- Add loading/empty/error/accessibility baseline.
- Feature-flag rollout (`inboxDrafting`, `realtimePresence`, add dedicated inboxRealtimeV2 flag).

Phase 2 (V1)
- Introduce Broadcast event path + coalesced update model.
- Advanced filters/saved views + keyboard shortcuts.
- Strengthen authz path for browser-initiated inbox APIs.

Rollout strategy
- Internal canary workspace(s) first.
- Monitor reliability metrics for 1 week.
- Expand to all active workspaces after thresholds met.

Rollback strategy
- Keep legacy refresh path behind flag.
- If realtime path regresses, disable new realtime flag and fall back to polling/refetch mode.

## 13) Success metrics

Primary (must hit)
- Realtime message visibility latency p95 <= 2.0s
- Send acknowledgment latency p95 <= 3.0s
- Message send success rate >= 99%
- Optimistic reconciliation mismatch rate <= 0.5%

Secondary
- Operator manual refresh usage down >= 40%
- Inbox error banner exposure rate <= 2% of sessions
- Time-to-first-reply median improved by >= 20%

Quality/Safety
- 0 cross-workspace data exposure incidents
- 0 PII leakage in analytics events

## 14) Open risks and dependencies

- Current workspace resolution in some backend adapters still uses single-tenant defaults; this can conflict with strict multi-tenant inbox expectations.
- Internal API middleware and browser call patterns need consolidation to avoid insecure/key-leaky integrations.
- Broadcast channel auth policy design must be tested for join latency and correctness.

## 15) Implementation notes for engineering kickoff

P0 checklist:
- [x] Pass workspaceId into InboxWorkspace from `/inbox` page.
- [ ] Replace direct ad-hoc supabase browser client creation with shared auth browser client.
- [ ] Add connection status state machine and UI indicator.
- [ ] Add client_message_id to send payload + reconciliation logic.
- [ ] Add inbox telemetry events and Sentry tagging for send/realtime failures.
- [ ] Add a11y pass (aria-selected, aria-live, keyboard nav).

This PRD intentionally focuses on operationally reliable inbox behavior before adding broad feature surface.
