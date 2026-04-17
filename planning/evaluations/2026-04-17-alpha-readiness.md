# Switchbord Alpha-Readiness Evaluation

Date: 2026-04-17
Version: v0.5.0 (main)

## 1. Project drift

Intent (PROJECT_BRIEF + BACKLOG): webhook-first control plane, durable
runtime, operator inbox, Charles compatibility, typed journey model, OSS
discipline. Reality is solid on ingest/outbox primitives and drifts above it.

Done but superficial:

- `journey_trigger` / `journey.trigger.legacy` outbox handlers are explicit
  stubs (`supabase-adapter.ts` ~line 5853) that log + insert an audit row.
  `journeys-workspace.tsx` is a read-only list — no canvas, node editor, or
  publish flow. BACKLOG "typed journey schema" is unstarted.
- `agent.run` handler can call OpenAI/Anthropic/OpenRouter, but no inbound
  trigger enqueues it — `processStoredWebhookEventInSupabase` never touches
  agents. Margaret is operator-side only. BORD-127/141 unwired.
- Competitive matrix calls broadcasts "🚧 Schema + stub" (P0); in fact
  `dispatchCampaignInSupabase` does a real per-recipient fan-out
  (conversation + message insert, `message.dispatch` enqueue, recipient
  status update). The matrix is stale, not the code. But dispatch has no
  pacing, no pair-rate throttle, no consent gate, no batching, runs
  sequentially inside one outbox job. Fine for dozens, unsafe for thousands.
- Phone-number routing (BORD-157) is real (`phone_number_routing` + lookup
  in `recordWebhookEventRowInSupabase`). When no row matches, code falls
  through to `resolveWorkspaceContext` → `readSingleWorkspace` — the env
  fallback BORD-157 was meant to remove. 20+ adapter sites still use
  `readSingleWorkspace`.

Open but actually implemented: worker retry/backoff (exponential, capped
30m, permanent-fail path); webhook replay with workspace scoping (BORD-45);
API keys, audit logs, account alerts, AI agent execution tables.

Orphaned / stale: `apps/control-plane` still in BACKLOG, removed per
ALPHA_DEPLOYMENT.md. `docs/HANDOFF.md`, `docs/BORD-74-analysis.md` one-shot
dumps. COMPETITIVE_FEATURE_MATRIX.md (dated 2026-04-10) already contradicts
shipped broadcast + template state. `adversarial-review.mdx` unmaintained.

Dead flags / dual paths: Vault + env fallback for Meta token, verify token,
signing secret — production silently prefers env after UI rotation.
`WORKSPACE_ALLOW_FIRST_CLAIM` still live. `formatWebhookModeLabel` ignores
its argument and always returns "Durable runtime" — cosmetic dead flag.

## 2. Missing milestones for alpha

(a) **Broadcast hardening, not existence.** Dispatch works; lacks throughput
    pacing, pair-rate spacing, batch caps, consent gate, resume-on-partial.
    No schedule picker, no analytics beyond counts.
(b) **Phone-number routing seam.** Table exists; single-workspace fallbacks
    still shadow it. A second-WABA customer hits this immediately.
(c) **Inbound AI auto-reply (BORD-127/141).** `agent.run` exists; no
    trigger. Without it Margaret is a demo.
(d) **Journey builder.** No scaffolding whatsoever — not even a JSON runtime
    wired to `journey_trigger`. Either drop from alpha story or ship a
    minimal JSON-defined runner.
(e) **Consent ledger + opt-in.** No `consent_events` / subscriptions table,
    no keyword handler. Ignoring STOP is an Meta-account-ban risk.
(f) **Dead-link audit (BORD-185).** Sidebar references settings routes
    with no CI audit.
(g) **Template Studio (BORD-184).** CRUD exists; preview + variable mapping
    UX + approval flow do not.
(h) **Getting-started checklist (BORD-116).** Setup wizard is a progress
    meter, not a guided send-first-message flow.
(i) **Mobile responsiveness (BORD-118).** Sidebar + inbox three-pane do
    not collapse below md.
(j) Other genuine blockers: `/api/v1` auth hardening + rate limits;
    idempotency keys on POSTs; trace-id propagation ingress→worker; SBOM /
    secret scan in CI; error/empty-state convention across campaigns and
    journeys.

## 3. Adversarial architecture critique

**Data model coherence.** `channels.phone_number_id` and
`phone_number_routing.phone_number_id` are two sources of truth, backfilled
once then maintained independently. `campaigns.channel_id` is dispatched
against directly, bypassing the routing table — a re-routed number sends
through the old channel silently.

**`supabase-adapter.ts` god-file.** 6,745 lines, ~50 exports, covers every
aggregate plus API keys. `import crypto from "node:crypto"` at line 6350
is a "grew here by accident" smell. Largest merge-conflict and review
bottleneck in the repo; should be split per aggregate.

**Service-role bypass surface.** Nearly every exported function takes
`admin: SupabaseClient` and relies on callers to scope. RLS is documented
but the runtime always uses service role, so RLS is theater for that path.
`readSingleWorkspace` is called from `getRuntimeStatus`, `getWorkspaceContext`,
and ~20 other sites — any operator page that lands before the JWT claim
resolves reads the default workspace.

**Realtime strategy drift.** `PLATFORM_ARCHITECTURE.md` mandates Supabase
Broadcast on private channels. `inbox-workspace.tsx` uses `postgres_changes` —
the exact pattern the doc warns against. Works at demo scale; will not
survive a 10-seat team.

**Worker resilience.** Backoff + max-attempts = good. Missing: a named DLQ
table, per-job-type concurrency caps, visible lease/visibility timeout, and
the production ESM packaging break (alpha runs `tsx` in prod — documented
caveat). Single polling loop; stalled-job recovery depends on claim
behavior not surfaced in the snippet.

**Secret management dual paths.** Vault workspace secrets *and* env
fallbacks for the same keys. Rotating in UI does not invalidate env. Needs
a documented resolution order and vault-only mode flag.

**API v1 completeness.** Routes exist for broadcasts/contacts/conversations/
messages/templates/keys. Missing: error envelope spec, cursor pagination,
idempotency keys, rate-limit headers, outbound webhook subscription mgmt.

**Observability.** Sentry wired across client/server/edge/instrumentation
but gated on DSN; without it the helper falls back to `console.error`. No
trace-id propagation webhook→outbox→worker→Meta. Many adapter paths use
`console.info`/`warn` directly instead of `@repo/observability`.

**Testing depth.** ~180 test blocks — heavy on `packages/whatsapp` (70)
and v1 API (35). `supabase-adapter.ts` has no direct integration tests.
Worker has 3. No Playwright / e2e. Zero coverage for campaign dispatch,
journey trigger, phone-number routing.

## 4. Adversarial UX critique

Against Linear / Vercel / Supabase / Stripe / Intercom / Plain:

- **Onboarding.** Setup wizard is a progress meter + checklist, not a
  guided flow. Operator leaves the page to /settings/providers, pastes a
  token, comes back. Plain/Intercom get a test message in <3 min; estimate
  ~15 here.
- **Inbox ergonomics.** No keyboard nav (j/k, e, /). No unread count in
  tab title. No saved views. 816-line `inbox-workspace.tsx` bundles composer,
  thread, sidebar, filters — hard to iterate.
- **Broadcasts UX.** No scheduler, no audience preview count, no dry-run,
  no per-variant preview. Plain form instead of a Stripe-style wizard.
- **Template composer.** `template-studio.tsx` lacks variable-mapping
  preview, sample-payload tester, inline Meta approval status.
- **Settings density.** 10 top-level entries. No search, no grouping.
  Vercel-style grouping + search would halve cognitive load.
- **Empty states.** Journeys list shows filters even when empty; no anchored
  "create your first" CTA. Campaigns/contacts equally thin.
- **Command palette.** Zero `cmdk` / `CommandDialog` usage. 2025 table-stakes.
- **Mobile (375px).** Breadcrumbs past first hide below md, but the inbox
  three-pane does not collapse; no bottom tab bar.
- **Loading/error states.** No skeleton convention, no retry affordance, no
  partial-failure toast pattern.
- **Theming.** Design-system supports dark mode; no theme switcher in shell.
- **Microcopy.** Operator chrome still reads engineer-y ("Durable runtime",
  "Build abc1234"). Landing copy is fine.

## 5. Top 15 proposed Linear issues

**1. Harden campaign dispatch for real throughput** (P1)
- Per-phone-number token bucket honoring Meta tier.
- Batch recipients into 500-per-job sub-jobs.
- Consent/opt-out + service-window gate before enqueue.
- Resume cursor safe across retries.
- Progress via Broadcast, not postgres_changes.

**2. Remove `readSingleWorkspace` fallback from runtime paths** (P1)
- Require explicit workspaceId at every adapter entrypoint.
- Quarantine `readSingleWorkspace` to bootstrap-only.
- CI lint forbids new callers.
- Audit log every admin-role read lacking workspace context.

**3. Auto-trigger `agent.run` on inbound messages** (P1)
- Hook into `processStoredWebhookEventInSupabase`.
- Per-workspace + per-channel toggle.
- Draft-suggest vs auto-send mode.
- Escalation threshold to human.
- Ledger of AI vs human replies.

**4. Split `supabase-adapter.ts` into domain modules** (P2)
- One file per aggregate; barrel preserves imports.
- Max 800 lines enforced via Biome rule.
- Focused integration tests per module.
- Extract API-key crypto to `@repo/security`.

**5. Consent ledger + STOP/START handler** (P1)
- `consent_events` table, workspace-scoped, actor metadata.
- Inbound keyword handler in webhook processing.
- Campaign dispatch reads consent/opt-out state.
- Per-contact consent history UI.
- GDPR SAR export.

**6. Realtime migration: postgres_changes → Broadcast** (P2)
- Publisher helpers for conversation + campaign topics.
- Private channel auth via RLS claims.
- Inbox / campaigns / operations subscribe via Broadcast.
- Feature-flagged rollout with parity diff tool.

**7. Command palette (cmdk)** (P2)
- `⌘K` global in app shell.
- Navigate, create conversation, open template, search.
- Workspace-scoped recents.
- Keyboard-only flow documented.

**8. Inbox keyboard + saved views** (P2)
- `j/k/e/r/a` and `/` bindings.
- `inbox_views` table, URL-sharable params.
- Unread count in `document.title`.
- Documented shortcut cheatsheet.

**9. First-run-to-first-message guided wizard** (P1)
- Inline token paste → verify → test send to operator's own number.
- <5 min target with telemetry.
- Sandbox mock-Meta fallback for demos.
- Completion writes to `onboarding_events`.

**10. Minimal journey runtime (JSON-defined)** (P2)
- Typed schema: trigger / condition / wait / send_template / tag / end.
- Validator in `@repo/domain`.
- Executor replaces existing `journey_trigger` stub.
- Step trace per run in audit log.
- Decouples alpha from visual builder blocker.

**11. Trace-id propagation webhook→outbox→worker→Meta** (P3)
- UUID at ingress, stamped on webhook_events, outbox_jobs, messages, audit.
- Structured logger emits it on every line.
- Sentry + logs searchable by trace-id.
- Surfaced in `/internal/webhooks/:id`.

**12. Broadcast UI: audience preview + scheduler** (P2)
- Live segment preview count.
- Timezone-aware schedule picker.
- Per-variant preview against sample contact.
- Dry-run renders templates without dispatch.

**13. Settings IA redesign + search** (P3)
- Group into Workspace / Channel / Developers / Billing.
- In-page search across settings.
- Density aligns with Vercel/Linear defaults.
- Deep links unchanged.

**14. Mobile three-pane collapse for inbox** (P3)
- List → thread → panel stack with back nav below md.
- Bottom tab bar for Inbox / Contacts / Campaigns.
- Composer reachable without keyboard-obscuring layout.
- Tested at 375 + 390px.

**15. CI dead-link + dead-flag audit** (P3)
- Crawl sidebar + docs links; fail on 404.
- Scan for referenced-but-unread env vars.
- Report orphan files in `apps/` and `packages/`.
- Runs on PRs touching routing / nav / docs.
