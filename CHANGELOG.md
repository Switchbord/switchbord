# Changelog

All notable repository-level releases are tracked here.

## v0.12.1 — 2026-04-27

Futura campaign flow release — typed segmentation, materialized recipients, personalized template dispatch, button replies, and journey resume routes.

**Highlights:**

- **fix(campaigns):** support typed segment custom fields for Futura audience filters (#745)
- **feat(campaigns):** materialize tagged campaign recipients before dispatch (#741)
- **feat(campaigns):** personalize campaign template dispatch from metadata bindings (#742)
- **feat(webhooks):** normalize campaign button replies and record marketing opt-outs (#743)
- **fix(journeys):** resume waits with button routes and workspace-scoped journey resume (#744)
- **feat(db):** added migration `20260427192000_allow_campaign_button_consent_source.sql`
- **fix(inbox):** mark selected unread conversations read (#747)
- **fix(app):** allow inbox audio media playback
- **feat(inbox):** new message conversation flow (#740)

## v0.12.0 — 2026-04-26

Rich media handling, notifications, and template variable improvements.

**Highlights:**

- **feat(notifications):** audio + visual inbound message alerts (BORD-421)
- **feat(inbox):** file-type icons + PDF inline preview for documents (#708)
- **feat(inbox):** template variable fill + live preview dialog
- **feat(templates):** Android Deep Link button (BORD-364) + Call Permission Request template
- **feat(mm-api):** Marketing Messages API integration (BORD-352, BORD-373)
- **fix(inbox):** modernized bubbles and media rendering
- **fix(hydration):** replaced locale-dependent date strings with deterministic formatting across app components

## v0.11.0 — 2026-04-17

Builder features — template renderer/builder, journey editor, command palette.

**Highlights:**

- **feat(templates):** pixel-accurate WhatsApp template renderer and visual 3-pane builder
- **feat(journeys):** graphical journey editor with React Flow
- **feat(ui):** BORD-204 command palette (⌘K)
- **feat(consent):** BORD-193 consent ledger + STOP/START keyword handler (#306)
- **fix(brand):** updated wordmark, favicon, and landing page copy

## v0.10.0 — 2026-04-17

Alpha UX polish sprint — design tokens, auto-reply, and inbox density.

**Highlights:**

- **feat(design):** tokens + motion + empty-state primitives
- **feat(agent):** auto-trigger agent.run on inbound messages + draft accept/reject API
- **feat(onboarding):** BORD-194 first-run-to-first-message guided wizard
- **feat(inbox):** density pass — 64px rows and unread in title
- **feat(web):** landing polish — mesh gradients and sticky CTA

## v0.9.0 — 2026-04-16

Webhook hardening & audit — workspace-scoped audit logs and Meta account_alerts.

**Highlights:**

- **feat(audit):** BORD-158 workspace-scoped audit logs, usage stats, and rate limiting
- **feat(webhook):** BORD-189 Meta account_alerts handler + operations panel
- **fix(webhook):** multi-tenant Meta webhook verification
- **refactor:** merged inbox-sidebar into operator-sidebar pattern

## v0.8.0 — 2026-04-15

Security & multi-tenancy sprint — auth guards and workspace threading.

**Highlights:**

- **feat(security):** workspace threading (BORD-172/173/176) + self-hosted LLMs + PII redaction
- **feat(compliance):** BORD-165/167 GDPR data retention + session hardening
- **feat(security):** JWT workspace claims + edge middleware (BORD-155/156)
- **feat(storage):** BORD-187 workspace asset storage — S3-compat pipeline
- **feat: BORD-178 API key generation (swb_ prefix)**

## v0.5.0 — 2026-04-14

Rich media, interactive messages, and Margaret agent executor.

**Highlights:**

- **feat(media):** rich media sends (image/video/document/audio) (BORD-86)
- **feat(interactive):** outbound button/list messages (BORD-87)
- **feat(margaret):** agent executor runtime with tool calling and thread persistence
- **feat(broadcasts):** implement campaign dispatch fan-out engine

## v0.4.0 — 2026-04-14

Broadcast engine foundation and Supabase migration sync.

**Highlights:**

- **feat(broadcasts):** create/launch/pause campaigns + v1 API (BORD-85)
- **feat(db):** pushed api_keys and llm_providers migrations to Supabase

## v0.3.0 — 2026-04-14

Major UX and API milestone — public REST API v1 and inbox redesign.

**Highlights:**

- **feat(api):** public REST API v1 — messages, contacts, conversations, templates (#163)
- **feat(docs):** generated OpenAPI 3.1.0 spec with CI drift guard (#165)
- **feat(ui):** inbox dual-sidebar layout (sidebar-09 pattern)
- **feat(settings):** usage tab with monthly volume and job breakdowns

## v0.2.0 — 2026-04-12

Inbox production hardening and Flows planning.

**Highlights:**

- **feat:** added app-local inbox API surface with workspace-access gating
- **fix:** upgraded inbox realtime behavior with batched/debounced refreshes
- **docs:** added WhatsApp Flows reference research and objective maps

## v0.1.0 — 2026-04-11

SecretInput component and token generation.

**Highlights:**

- **feat:** SecretInput component with reveal/copy/generate
- **feat:** token generation endpoint (`/api/settings/secrets/generate`)
- **feat:** provider secrets panel upgrade with one-click Meta verify token generation

## v0.0.1 — 2026-03-23

Initial repository release.

**Highlights:**

- established the `next-forge`-aligned monorepo
- added Mintlify docs for architecture and operations
- established schema baseline and CI posture
