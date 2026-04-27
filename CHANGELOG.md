# Changelog

All notable repository-level releases are tracked here.

This file stays intentionally short:

## v0.12.1 — 2026-04-27

Futura campaign flow release — typed segmentation, materialized recipients, personalized template dispatch, button replies, and journey resume routes.

Highlights:

- fix(campaigns): support typed segment custom fields for Futura audience filters (#745)
- feat(campaigns): materialize tagged campaign recipients before dispatch (#741)
- feat(campaigns): personalize campaign template dispatch from metadata bindings (#742)
- feat(webhooks): normalize campaign button replies and record marketing opt-outs with `campaign_button` consent source (#743)
- fix(journeys): resume waits with button routes and workspace-scoped journey resume (#744)
- feat(db): add Supabase migration `20260427192000_allow_campaign_button_consent_source.sql` for `campaign_button` consent events

## v0.11.0 — 2026-04-17

Builder features — template renderer/builder, journey editor, command palette.

Highlights:

- feat(templates): pixel-accurate WhatsApp template renderer — phone frame, full button types, rich formatting
- feat(templates): visual WhatsApp template builder (3-pane)
- feat(journeys): graphical journey editor with React Flow
- feat(ui): BORD-204 command palette (⌘K)
- fix(brand): update wordmark to transparent, favicon to black-background logo, landing page buttons (nowrap + 'Get started'), 'GDPR-compliant EU cloud' copy

## v0.10.0 — 2026-04-17

Alpha UX polish sprint — design tokens, auto-reply, onboarding wizard, inbox density, landing polish.

Highlights:

- feat(design): tokens + motion + empty-state + skeleton primitives
- feat(ui): BORD-192 auto-trigger agent.run on inbound messages + draft accept/reject API
- feat(ui): BORD-192 follow-up — settings auto-reply toggle + inbox draft banner
- feat(onboarding): BORD-194 first-run-to-first-message guided wizard
- feat(ci): BORD-209 dead-link + dead-flag audit
- feat(inbox): density pass — 64px rows, emerald rail active state, Settings collapse, unread in title
- chore(ui): microcopy sweep — legacy name, jargon purge, error clarity, titles
- feat(web): landing polish — hero mockup, feature depth, mesh gradient, sticky CTA

## v0.9.0 — 2026-04-16

Webhook hardening & audit — workspace-scoped audit logs, Meta account_alerts, verification fixes.

Highlights:

- feat(audit): BORD-158 workspace-scoped audit logs, usage stats, and rate limiting
- feat(webhook): BORD-189 Meta account_alerts handler + operations panel
- fix(webhook): multi-tenant Meta webhook verification
- feat(settings): restore Meta verify token generation for customer orgs
- refactor: merge inbox-sidebar into operator-sidebar (sidebar-09 pattern)
- feat: make secret validation flow verbose — store and display Meta error details
- fix(validation): resolve channel by activeChannelId in token validation

## v0.8.0 — 2026-04-15

Security & multi-tenancy sprint — auth guards, workspace threading, PII redaction, GDPR retention, asset storage.

Highlights:

- feat(security): BORD-149 auth guard on /api/ai-assistant
- fix(security): BORD-150/169 env secret fallback + open redirect
- fix(security): BORD-151/163/160/161 security fixes
- feat(security): BORD-152 Phase 1 resolveCallerWorkspace + Phase 2 workspace threading (BORD-172/173/176) + self-hosted LLMs + PII redaction
- feat(compliance): BORD-165/167 GDPR data retention + session hardening
- feat(security): BORD-153 workspace_id from API key into v1 queries
- feat(security): BORD-154 add workspace_id filter to all ID-based DB queries
- feat(security): BORD-155 JWT workspace claims + BORD-156 edge middleware
- feat(security): BORD-157 webhook routing + BORD-162 workspace rate limiting
- feat: BORD-164 PII redaction end-to-end + BORD-182 template studio
- feat(storage): BORD-187 workspace asset storage — S3-compat pipeline
- feat(ui): BORD-188 sidebar sub-menus + route-based settings pages
- feat: BORD-178 API key generation (swb_ prefix) + BORD-177 Scalar spec at /spec
- feat(ux): BORD-180 Zustand draft persistence + settings dirty state
- feat: BORD-179/116 Meta setup UX + getting-started checklist
- feat(channel): redesign settings/channel — per-field saves, masked values
- fix(channel): resolve target channel by activeChannelId instead of phone_number_id lookup
- fix(settings): update SettingsOverview context after save — prevent form reverting
- feat(web): product/solutions pages + correct auth links
- fix(storage): add sharp as apps/app dependency for Vercel serverless
- fix(build): remove middleware.ts — proxy.ts already handles auth + security headers
- chore(whatsapp): bump Meta Graph API default v23 → v25

## v0.7.0 — 2026-04-17

Consent ledger and STOP/START keyword handling for alpha compliance.

Highlights:

- feat(consent): BORD-193 consent ledger — `consent_events` table with AFTER-INSERT trigger denormalizing `contacts.consent_state`, STOP/START keyword detection in packages/whatsapp (en/it/pt/es), campaign dispatch opt-out gate (skipped with `error_code='skipped_opt_out'`), and `/api/v1/contacts/:id/consent` GET+POST endpoints.

## v0.6.0 - 2026-04-17

Meta webhook hardening, account-level operations visibility, alpha-readiness evaluation artifacts.

Highlights:

- feat(webhook): BORD-189 Meta `account_alerts` webhook field — end-to-end handler in packages/whatsapp, DB schema + impl in packages/database (migration 20260416170000_account_alerts.sql), operator UI panel on apps/app/operations
- chore(evals): alpha-readiness + Meta surface audit artifacts under planning/evaluations/
- chore(assets): additional transparent wordmark variants

## v0.5.0 - 2026-04-14

Rich media, interactive messages, click-to-chat, campaign dispatch engine, and Margaret agent executor.

Highlights:

- feat(media): rich media sends — image/video/document/audio outbound messages via Meta WhatsApp API (BORD-86)
- feat(interactive): outbound button/list messages via Meta WhatsApp API (BORD-87)
- feat(utilities): click-to-chat link generator page (BORD-88)
- feat(broadcasts): implement campaign dispatch fan-out engine — worker fans out messages to campaign recipients
- feat(margaret): agent executor runtime — execute AI agents with tool calling, thread persistence, execution history (BORD-140..143)
- feat(ui): sidebar-09 collapsible groups, settings sub-nav, breadcrumbs
- test(api): harden compatibility endpoint tests with negative/edge cases (BORD-18)
- docs: remove remaining control-plane and WHATSAPP_PLATFORM_DATA_MODE references

## v0.4.0 - 2026-04-14

Supabase migrations shipped, broadcast engine foundation, and doc hygiene sprint.

Highlights:

- feat(broadcasts): broadcast engine — create/launch/pause campaigns + v1 API endpoints (BORD-85)
- feat(db): pushed api_keys and llm_providers_and_ai_agents migrations to Supabase
- docs: remove stale control-plane and WHATSAPP_PLATFORM_DATA_MODE references from all docs


## v0.3.0 - 2026-04-14

Major UX and API milestone — inbox dual-sidebar, setup redesign, observability baseline, and public REST API v1.

Highlights:

- feat(api): public REST API v1 — messages, contacts, conversations, templates with API-key auth (BORD-84) (#163)
- feat(observability): PostHog baseline events (user_authenticated, workspace_created, message_sent) + Better Stack ops guide (BORD-95)
- feat(docs): generated OpenAPI 3.1.0 spec for all /api/v1/ endpoints + CI drift guard (BORD-98) (#165)
- feat(ui): inbox dual-sidebar layout (shadcn sidebar-09 pattern) + sidebar mist theme + logo fixes (#173)
- feat(setup): individual credential saves per field + improved readiness progress bar (BORD-96) (#174)
- feat(inbox): designed empty states + WhatsApp channel badge + unread dot on conversation rows (BORD-114, BORD-120) (#175)
- feat(settings): Usage tab — monthly message volume + outbox job breakdown (BORD-119) (#176)
- chore(deps): production + development dependency bumps, Node 22 CI upgrade (#159, #160, #162)
- fix(types): supabase-js 2.103 RejectExcessProperties compatibility (#161)



Automated release notes generated from commit history.

Highlights:

- fix(lint): apply biome auto-format fixes across codebase (#156)
- docs: add web sitemap analysis research doc
- feat(settings): UX tooltips, provenance badges and GDPR baseline profile for customer data (BORD-109)
- feat(ui): phase 3 settings and operations flats (BORD-111)
- feat(inbox): remove Card in favor of 3-pane flats layout
- feat: implement shell, sidebar, breadcrumbs and theme
- fix(runtime): unify Meta API version source-of-truth across runtime/settings/docs (BORD-108)
- fix(app): handle missing api_keys table in settings API keys (BORD-113)
- feat(inbox): ship realtime hardening and flows planning foundation (#132)
- fix(setup): clarify Meta secret semantics and surface DB URL runtime signal (#128)
- fix(setup): harden provider credentials workflow and endpoint rendering (#127)
- fix(settings): resolve false 403 on secrets generate route (#125)

- GitHub Releases carry the full autogenerated notes
- this changelog records the important repository milestones
- release tags must match the root `package.json` version

## v0.2.0 - 2026-04-12

Inbox production hardening and Flows planning foundations.

Highlights:

- bumped root repository version from `0.1.8` to `0.2.0`
- added app-local inbox API surface (`/api/inbox/conversations`, `/api/inbox/conversations/[conversationId]`, `/api/inbox/conversations/[conversationId]/messages`) with auth and workspace-access gating
- hardened `/inbox` route access checks and wired workspace-scoped realtime context end-to-end
- upgraded inbox realtime behavior with batched/debounced refreshes, safer optimistic send reconciliation, and stale-response/race mitigation
- replaced remaining mock-driven inbox dashboard usage path with a deprecated placeholder so active inbox runtime stays real-data-only
- added PM/UX PRD for inbox realtime evolution (`docs/prd/inbox-realtime-prd.md`)
- added WhatsApp Flows reference research artifact (`docs/research/whatsapp-flows-reference-patterns.md`)
- added detailed Flows Builder objective map with acceptance criteria (`docs/prd/whatsapp-flows-builder-objectives.md`)

## v0.1.8 - 2026-04-12

Setup semantics and runtime status clarity for Meta webhook onboarding.

Highlights:

- bumped root repository version from `0.1.7` to `0.1.8`
- relabeled webhook signing secret field to **Meta App Secret** with explicit App Dashboard sourcing guidance
- clarified verify token field copy to emphasize shared value between Switchbord and Meta webhook configuration
- updated setup recommended-flow copy to distinguish App Secret vs verify token responsibilities
- added platform runtime signal for missing `SUPABASE_DB_URL` (`supabase-db-url`) in settings overview metadata
- surfaced a prominent Runtime status warning in setup/settings when `SUPABASE_DB_URL` is absent (workspace-managed secret saves unavailable)

## v0.1.7 - 2026-04-12

Setup UX hardening for provider credentials and webhook onboarding.

Highlights:

- bumped root repository version from `0.1.6` to `0.1.7`
- fixed webhook callback endpoint rendering to trim whitespace from `NEXT_PUBLIC_*` URLs before composing `/webhooks/meta`
- mapped `supabase_db_url_missing` to `workspace_secret_store_unavailable` (`503`) on provider secret save route for clearer operational diagnostics
- upgraded setup save/validate UX with user-friendly error translations instead of raw backend error codes
- clarified validate success copy to point explicitly to the Runtime status panel
- added a Runtime status fallback message when no workspace-managed credential badges are available yet
- added route tests for `/api/settings/secrets` error mapping

## v0.1.6 - 2026-04-12

Settings auth hardening for workspace-scoped secret operations.

Highlights:

- bumped root repository version from `0.1.5` to `0.1.6`
- fixed false 403 responses on `/api/settings/secrets/generate` by aligning settings authorization with `resolveOperatorWorkspaceAccess(...).role`
- removed mixed auth-path role resolution that incorrectly depended on default-workspace lookups
- added targeted tests in `apps/app/lib/settings-auth.test.ts` covering unauthenticated, allowed-role, missing-role, and access-management role gates

## v0.1.5 - 2026-04-12

Analytics dependency wiring for hosted surfaces and post-hygiene stability follow-through.

Highlights:

- bumped root repository version from `0.1.4` to `0.1.5`
- added `@vercel/analytics` dependency to `apps/web` and `apps/api`
- regenerated lockfile entries for analytics dependency updates on mainline after CI stabilization work
- confirmed app/api/web preview checks pass with canonical Vercel project routing while root duplicate project remains non-canonical noise

## v0.1.4 - 2026-04-12

Alpha polish, legal-page hardening, and docs-automation hygiene.

Highlights:

- bumped root repository version from `0.1.3` to `0.1.4`
- updated root package description to `An open-source Whatsapp operations platform.`
- fixed landing-page footer legal links to use live routes (`/legal/privacy`, `/legal/terms`)
- replaced legal placeholders with alpha-ready Privacy Policy and Terms of Service content + page metadata
- updated sign-up copy to reflect the current workspace-creation onboarding flow (removed legacy bootstrap/invite phrasing)
- added docs hygiene scaffolding: markdown + spelling checks, SEO audit script, OpenAPI sync script, changelog sync script, and pending-doc-updates tracker
- added new docs automation workflows for hygiene, changelog sync, OpenAPI sync, and merged-PR docs follow-up tracking
- enabled automatic branch deletion on merge and cleaned stale PR backlog to reduce branch sprawl

## v0.1.3 - 2026-04-11

Dependabot policy and dependency update hygiene improvements.

Highlights:

- bumped root repository version from `0.1.2` to `0.1.3`
- switched Dependabot cadence from monthly to weekly for faster security and maintenance response
- added grouped update policy for GitHub Actions and npm workspace dependencies
- added Docker ecosystem updates for root Dockerfiles
- added labels and conventional commit prefixes to improve triage and release-note hygiene
- deferred major updates for `next`, `react`, and `react-dom` to reduce surprise framework jumps

## v0.1.2 - 2026-04-11

CI workflow hygiene improvements and reliability cleanup.

Highlights:

- bumped root repository version from `0.1.1` to `0.1.2`
- aligned GitHub Actions Node runtime to `20` in verify/release workflows to match repo engines baseline
- narrowed dependency review trigger scope to `main` pull requests
- made secret scan workflow resilient when `GITLEAKS_LICENSE` is not configured by adding an explicit skip path with guidance

## v0.1.1 - 2026-04-11

Semver hygiene and release-line consistency update.

Highlights:

- bumped root repository version from `0.1.0` to `0.1.1`
- aligned versioning docs from stale `0.0.x` language to current `0.1.x` pre-1.0 line
- updated release-process examples and references to reflect current semver/tag policy
- clarified that release tags must continue matching root `package.json` version

## v0.1.0 - 2026-04-11

SecretInput component and token generation for WhatsApp provider setup.

Highlights:

- **SecretInput component** in design-system: InputGroup-based secret field with eye toggle (reveal/hide), copy-to-clipboard with checkmark feedback, and optional generate button
- **useClipboard hook** in design-system: shared clipboard hook replacing inline duplications
- **Token generation endpoint** (`/api/settings/secrets/generate`): auth-gated, generates `swb_`-prefixed cryptographically secure tokens (32 bytes base64url)
- **Provider secrets panel upgraded**: all credential fields now use SecretInput; Meta verify token field has one-click generation for the WhatsApp webhook callback setup flow

## v0.0.1 - 2026-03-23

Initial repository release.

Highlights:

- established the `next-forge`-aligned monorepo for the internal WhatsApp control plane
- added Mintlify docs for architecture, operations, compatibility, and contributor workflow
- added Charles-style compatibility endpoints and typed runtime surfaces
- wired Supabase env handling, schema baseline, and release/CI posture
- prepared the repository for OSS-grade contribution and tag-driven releases
