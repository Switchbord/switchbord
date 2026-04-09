# Handoff: GB WhatsApp Platform (switchbord)

## 1. What This Is

Internal Charles replacement. switchbord is the WhatsApp control plane for GB — it owns
inbound/outbound message flow, the operator inbox, message templates, contacts, campaigns, and
journeys.

The short version: any WhatsApp message that GB sends or receives goes through this system. It
replaces the dependency on the third-party Charles platform, giving GB full ownership of the
messaging layer.

See docs/internal-whatsapp-platform-prd.md for the full product context, feature requirements,
and the reasoning behind why a Charles replacement was built internally.

---

## 2. Current State (as of April 2025)

Honest breakdown of what is done versus what is scaffolded.

### ACTUALLY WORKING

**Monorepo scaffold**
Turborepo 2.x + pnpm 10.31.0 + Biome 2.x. TypeScript strict mode. Node >=24.0.0 enforced in
engines. All packages build cleanly. Root scripts: dev, build, typecheck, lint, test all wired.

**Supabase schema — 8 migration files in supabase/migrations/**
All core entities are defined and migrated:
- workspaces, workspace_members (with auth.users FK and member_role enum)
- channels (with waba_id, phone_number_id, phone_number_e164)
- contacts (with subscriber_status, lifetime_value_cents, external_reference_id)
- conversations, messages, message_events
- templates (with meta_template_id, components, approval lifecycle)
- journeys, campaigns, campaign_recipients
- webhook_events (with dedupe_key, processing_status, dead_letter support)
- outbox_jobs (with priority, scheduled_at, max_attempts, dedupe_key)
- audit_logs
- app_private.workspace_secret_bindings (Vault integration)

RLS policies are in place for all tables (20260322121000_rls.sql). Realtime is configured for
conversations, messages, webhook_events, outbox_jobs, and campaigns
(20260322122000_realtime.sql). The atomic claim_next_outbox_job() SQL function exists
(20260402000000_claim_outbox_job_fn.sql) — uses SELECT FOR UPDATE SKIP LOCKED, grants
execute to service_role.

**packages/domain**
Full typed entity model and Zod schemas. Enums mirror the DB types. JobQueue class for
in-memory queueing. parseControlPlaneEnv() and parseWorkerEnv() for typed env parsing.
Mock data for local development (mock-data.ts with full Contact, Conversation, Template,
Campaign, Journey objects).

**packages/database**
Supabase JS client setup, Vault integration via resolveWorkspaceSecret(), typed repository
functions: ingestMetaWebhook, claimNextOutboxJob, completeOutboxJob, failOutboxJob,
executeOutboxJob, listCampaigns, createCampaign, launchCampaign, pauseCampaign.

**packages/whatsapp**
Meta Cloud API adapter. Full Zod schemas for outbound messages (outboundMessageSchema),
contact updates (contactUpdateSchema), journey triggers (journeyTriggerSchema), and
webhook envelopes (webhookEnvelopeSchema). NormalizedWebhookMessage interface for
normalized inbound events. The adapter is typed and abstract — not coupled to a single
provider at the code level (only the DB has the hard constraint, see section 5).

**packages/auth**
Supabase auth integration. RBAC helpers. OrganizationSwitcher integration referenced.

**packages/design-system**
shadcn/ui component library with WhatsApp-specific components:
ConversationStatusBadge, DeliveryStatusBadge, ServiceWindowBadge, MetricCard.
Storybook app exists as a scaffold for component browsing.

**packages/observability**
Pino-based structured logging via createLogger(). BetterStack and Sentry keys defined.

**apps/control-plane**
Fastify server (server.ts) with:
- GET /health — uptime + version
- GET /runtime — queue stats + env info
- POST /webhooks/meta — HMAC-SHA256 verification via x-hub-signature-256, ingestion to
  webhook_events via ingestMetaWebhook(), job enqueue via JobQueue

Tested with supertest (server.test.ts). Built with tsup. Env parsed with Zod:
CONTROL_PLANE_PORT (default 4000), WEBHOOK_SIGNATURE_SECRET, FEATURE_FLAGS.

**apps/app**
Next.js 15 operator frontend with app router. Real UI pages with shadcn components:
inbox workspace, templates management, campaigns, contacts, journeys, settings/admin panels.
Data mode is configurable: WHATSAPP_PLATFORM_DATA_MODE=mock uses local mock data,
=supabase uses real Supabase client queries.

**apps/api**
Next.js 15 API routes. Endpoints cover: conversations, messages, contacts, templates,
campaigns (with launch/pause actions), journeys, outbox-jobs, webhook-events,
webhook-rejections, audit-logs, internal/runtime. Also has Charles-compatibility endpoints:
PUT /api/v1beta/contact and POST /api/v0/webhooks/incoming/emarsys/custom_external_event.
Env vars: WEBHOOK_SIGNATURE_SECRET, META_WEBHOOK_VERIFY_TOKEN, WHATSAPP_META_ACCESS_TOKEN,
WHATSAPP_PLATFORM_DATA_MODE, INTERNAL_API_KEY.

**Planning artifacts**
planning/linear/ contains BACKLOG.yaml, project brief, and operating model. FU_SCORE file
documents Andreessen-style startup scoring rubric applied to this project.

### SCAFFOLDED / INCOMPLETE

**apps/worker**
The worker exists and the poll loop is wired (runWorkerCycle / startWorker). claimNextOutboxJob()
is called and the retry/backoff logic is implemented. However, executeOutboxJob() is a stub
in packages/database — it doesn't actually dispatch to the WhatsApp API or route job types.
The worker polls but doesn't do meaningful work yet. This is the most critical gap for production.

**Compatibility endpoints**
The route files exist (v1beta/contact, v0/webhooks/incoming/emarsys). The handlers
(handleContactCompatibility, handleEmarsysWebhook) are in apps/api/lib/ but their
internal logic depends on the data mode being live — they are thin wrappers, not tested
against real Charles payloads yet.

**Campaign fan-out**
The campaigns and campaign_recipients tables are fully designed. createCampaign /
launchCampaign / pauseCampaign exist in packages/database. The actual fan-out logic
(enumerate recipients, create outbox_jobs per recipient, dispatch) is not implemented.
launchCampaign sets status to 'running' but does not enqueue jobs.

**Journey runtime**
The journeys table has a definition jsonb column for storing journey graphs. The schema
for journey nodes/steps is not finalized. There is no runtime that walks the journey
definition and fires messages. The journeyTriggerSchema in packages/whatsapp defines
the inbound trigger shape, but nothing processes it end-to-end.

**apps/docs**
Mintlify docs app scaffolded. Package exists (apps/docs/package.json). No pages written.

**apps/storybook**
next.config.ts exists. No stories written.

**apps/web**
Public marketing site scaffold only. No content.

---

## 3. Architecture Decision Record

Key decisions and their rationale:

**Supabase for auth + DB + Realtime**
auth.users FKs exist in workspace_members, conversations (assignee_user_id), journeys
(created_by, updated_by), campaigns (created_by), and workspace_secret_bindings (created_by,
rotated_by). RLS policies use auth.uid() via app.has_workspace_access(). Realtime channels
for inbox updates are configured at the migration level. This is a tight integration — Supabase
Auth is not decorative, it is structural.

**Fastify for control-plane**
apps/control-plane/src/server.ts uses Fastify. It is built with tsup, tested with supertest.
This is the right choice for a Node-based webhook receiver: fast startup, low overhead,
explicit plugin model. The control-plane is not serverless — it needs to run as a persistent
process (webhook delivery requires a stable TCP endpoint).

**Next.js 15 for apps/app and apps/api**
Both use the app router and Server Components. Supabase server client is used for SSR.
apps/app is the operator-facing frontend. apps/api is the internal API layer used by apps/app.

**Supabase Vault for provider secrets**
workspace_secret_bindings table in app_private schema ties Vault secret IDs to workspaces.
Secrets (meta-access-token, webhook-signing-secret, meta-verify-token) are stored in Vault,
never in application code or env vars at the workspace level. resolveWorkspaceSecret() in
packages/database fetches from Vault at runtime.

**pnpm workspaces**
Standard, no friction. pnpm-lock.yaml is the source of truth. All workspace packages use
workspace:* refs.

**Biome for lint/format**
biome.jsonc at root. Single config, single tool for lint and format. No ESLint.

**Vitest for tests**
vitest.config.ts per package. Workspace mode available at root. Currently thin test coverage
but the setup is correct.

---

## 4. Integration Strategy (The Why of This Document)

The question that prompted this handoff document: should we continue investing in switchbord,
or should we rebuild the WhatsApp layer inside gb-switchboard (the parallel project using Clerk
+ Neon + Hono)?

The answer is: keep fu-charles as the canonical WhatsApp infrastructure layer.

Reasons:

fu-charles already has the hardest parts. The control-plane webhook ingestion works. The full
Supabase schema with RLS policies, Realtime config, and Vault integration is in place. The
operator inbox UI is built with real components. The typed WhatsApp adapter exists. This is
2-3 months of foundational work. Throwing it away to start over in gb-switchboard would cost
2-4 weeks to reach the same baseline, and that baseline still wouldn't have the WhatsApp-specific
design system components or the messaging-specific DB schema.

The right integration model: other GB systems (CRM, booking platform, Emarsys, etc.) talk TO
fu-charles via its API. They do not own the WhatsApp layer. fu-charles exposes compatibility
endpoints (/api/v1beta/contact, /api/v0/webhooks/incoming/emarsys) specifically for this
purpose. Upstream callers send contacts and trigger journeys via these endpoints.

Clerk + Neon are valid choices for other GB services that do not have Supabase as their
database. They are not a reason to rebuild fu-charles. The rule: each service owns its own
auth and data layer. fu-charles uses Supabase Auth because that is structurally required by
its schema. A service that starts fresh and doesn't need Supabase Realtime or RLS can use
Clerk + Neon freely. Do not mix auth systems within a single service.

---

## 5. Known Issues and Technical Debt

These are real issues in the current codebase. Be specific when fixing them.

**channels table provider constraint**
The initial schema has: check (provider = 'meta_whatsapp_cloud'). This is a hardcoded CHECK
constraint that prevents adding any second provider (Twilio, 360dialog, Vonage, etc.) without
a migration. The packages/whatsapp adapter is abstract at the code level — only the DB is the
blocker. Write a migration to drop this constraint and replace it with a free-text column
before adding a second provider. See STACK_REVIEW.md for the multi-provider verdict.

**workspace_members auth.users FK**
The workspace_members table has: user_id uuid not null references auth.users(id). Supabase
Auth is structurally load-bearing. If you ever want to use Clerk for this service, you would
need to drop this FK, change user_id to a text column, and rewrite all RLS policies that
reference auth.uid(). That is a significant migration. Recommendation: do not mix auth
systems here. Keep Supabase Auth for fu-charles.

**apps/api vs apps/control-plane dual surfaces**
*(Original handoff note preserved for context; superseded by the ingress ownership decision below.)*
apps/api (Next.js routes) mirrors several control-plane endpoints. This creates two HTTP
surfaces that can drift independently.

**Decision (updated):** `apps/api` on Vercel is the canonical ingress owner for webhook reception and all provider-facing HTTP surfaces. New endpoints should be added to `apps/api`. `apps/control-plane` remains in the repository for future multi-tenant or hosted control-plane use but is not the active ingress surface and is not part of the current deployment contract. See `docs/ALPHA_DEPLOYMENT.md`.

**apps/worker executeOutboxJob is a stub**
The claim loop and retry/backoff logic are well-designed. But executeOutboxJob() in
packages/database does not route by job_type or dispatch actual WhatsApp API calls.
This means the worker runs but doesn't deliver messages. The first production requirement
is implementing a send_message job handler that reads the outbox_jobs payload and calls
the Meta Cloud API.

**No production deployment config**
*(Partially resolved: `apps/worker` now has `Dockerfile.worker` and `railway.worker.json` for Railway deployment. `apps/api` deploys to Vercel. `apps/control-plane` is not part of the current deployment contract.)*
apps/app and apps/api deploy to Vercel. apps/worker runs on Railway as a persistent Node process. See `docs/ALPHA_DEPLOYMENT.md` for the current hosting split.

**No CI/CD pipeline**
GitHub Actions are defined in docs/CICD.md as a spec but not yet implemented as .github/
workflow YAML files. See STACK_REVIEW.md for the CI/CD verdict.

---

## 6. What a Handoff Developer Needs to Do First

Follow these steps in order on day 1:

1. Get Supabase project credentials
   You need: NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY (or
   NEXT_PUBLIC_SUPABASE_ANON_KEY), and SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SECRET_KEY).
   These come from the Supabase project dashboard under Settings > API.

2. Get Meta App credentials
   You need: WEBHOOK_SIGNATURE_SECRET (your app secret for HMAC verification),
   META_WEBHOOK_VERIFY_TOKEN (a token you define when registering the webhook),
   WHATSAPP_META_ACCESS_TOKEN (a long-lived system user token from Meta Business Manager).

3. Set up .env files
   Each app and the database package reads env vars independently. At minimum:
   - packages/database/.env: NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY,
     WHATSAPP_PLATFORM_DATA_MODE=supabase
   - apps/control-plane/.env.local: WEBHOOK_SIGNATURE_SECRET, SUPABASE_URL, SUPABASE_KEY
   - apps/api/.env.local: WHATSAPP_PLATFORM_DATA_MODE, INTERNAL_API_KEY,
     (WEBHOOK_SIGNATURE_SECRET, META_WEBHOOK_VERIFY_TOKEN, WHATSAPP_META_ACCESS_TOKEN
     are optional here — workspace-managed via Vault is preferred),
     NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
   - apps/app/.env.local: NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
   apps/control-plane/src/load-env.ts loads from ../.env.local, ../.env, and
   packages/database/.env in that order.

4. Apply migrations
   Run: supabase db push
   Or apply the SQL files in supabase/migrations/ manually in chronological order.
   The migration filenames are timestamped — apply all 8 in order.

5. Install dependencies
   From the repo root: pnpm install
   This installs all workspace packages in one pass.

6. Start the dev environment
   From the repo root: pnpm dev
   Turborepo starts all apps in parallel. Default ports:
   - apps/app: 3000
   - apps/web: 3001
   - apps/api: 3002
   - apps/control-plane: 4000 (configurable via CONTROL_PLANE_PORT)

7. Register the Meta webhook
   In Meta for Developers, configure the webhook URL to point at:
   https://<your-control-plane-host>/webhooks/meta
   Use the meta-verify-token value from workspace secrets (or the META_WEBHOOK_VERIFY_TOKEN
   env var fallback) as the verify token. Meta will send a GET request to
   verify the endpoint before activating it. The control-plane also supports GET /webhooks/meta
   for this verification challenge.

8. Test with a real message or Meta test mode
   Use Meta's test phone number to send a message. Watch control-plane logs for "Webhook
   accepted". Check the webhook_events table in Supabase for the ingested envelope.

9. Wire upstream callers to the compat endpoints
   The Charles-replacement endpoints are:
   - PUT /api/v1beta/contact — contact upsert
   - POST /api/v0/webhooks/incoming/emarsys/custom_external_event — Emarsys journey trigger
   Point your CRM or booking system at these endpoints with INTERNAL_API_KEY in the header.

---

## 7. Env Var Reference

All vars grouped by their source of truth.

**Supabase / Database (packages/database/keys.ts and packages/auth/keys.ts)**

  NEXT_PUBLIC_SUPABASE_URL
    The Supabase project URL. Required for all apps.
    Default for local dev: http://127.0.0.1:54321

  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
    Supabase anon/publishable key for client-side queries.
    Also accepted as NEXT_PUBLIC_SUPABASE_ANON_KEY (legacy name).

  SUPABASE_SERVICE_ROLE_KEY
    Supabase service role key for server-side and worker queries that bypass RLS.
    Also accepted as SUPABASE_SECRET_KEY.

  SUPABASE_DB_URL
    Direct postgres connection string. Used by packages/database for direct queries if set.

  WHATSAPP_PLATFORM_DATA_MODE
    "mock" (default) or "supabase". Controls whether DB calls go to real Supabase or return
    mock data. Set to "supabase" for any real environment.

  WHATSAPP_META_ACCESS_TOKEN
    Meta system user access token. Used by packages/database and packages/whatsapp for
    outbound API calls. Optional as env var — workspace-managed via Vault is preferred.
    Set through Settings → Provider → Provider secrets in the operator UI.

  WHATSAPP_META_API_VERSION
    Meta Graph API version string (e.g. "v18.0"). Optional, uses a default if not set.

  DEFAULT_WORKSPACE_SLUG
    Slug of the default workspace for seeding and fallback operations. Default: "default"

  DEFAULT_CHANNEL_WABA_ID
    WABA ID for the default channel. Default: "waba-default"

  DEFAULT_CHANNEL_PHONE_NUMBER_ID
    Meta phone number ID for the default channel.

  DEFAULT_CHANNEL_PHONE_E164
    E.164 phone number for the default channel (e.g. "+155****0000").

  DEFAULT_CHANNEL_DISPLAY_NAME
    Display name for the default channel. Default: "Default WhatsApp Number"

**Control Plane (packages/domain/src/env.ts)**

  CONTROL_PLANE_PORT
    Port for the Fastify server. Default: 4000

  WEBHOOK_SIGNATURE_SECRET
    HMAC-SHA256 signing secret for verifying Meta webhook signatures (x-hub-signature-256).
    Must be at least 16 characters. Required for control-plane; optional for apps/api
    where workspace-managed via Vault is preferred.

  FEATURE_FLAGS
    Comma-separated feature flag names. Optional, defaults to empty string.

  NODE_ENV
    "development", "test", or "production". Default: "development"

**Worker (packages/domain/src/env.ts)**

  WORKER_POLL_INTERVAL_MS
    Milliseconds between outbox job poll cycles. Default: 5000

**apps/api (apps/api/env.ts)**

  META_WEBHOOK_VERIFY_TOKEN
    Token used to verify Meta webhook GET challenge requests. Optional as env var —
    workspace-managed via Vault is preferred.

  INTERNAL_API_KEY
    API key required on requests to internal endpoints.

**Observability (packages/observability/keys.ts)**

  BETTERSTACK_API_KEY
    BetterStack logging API key. Optional.

  BETTERSTACK_URL
    BetterStack ingest URL. Optional.

  SENTRY_ORG
    Sentry organization slug. Optional.

  SENTRY_PROJECT
    Sentry project slug. Optional.

  NEXT_PUBLIC_SENTRY_DSN
    Sentry DSN for client-side error reporting. Optional.

**Security (packages/security/keys.ts)**

  ARCJET_KEY
    Arcjet API key for rate limiting. Must start with "ajkey_". Optional.

**App URLs**

  NEXT_PUBLIC_APP_URL     Default: http://localhost:3000
  NEXT_PUBLIC_WEB_URL     Default: http://localhost:3001
  NEXT_PUBLIC_API_URL     Default: http://localhost:3002
  NEXT_PUBLIC_DOCS_URL    Default: http://localhost:3004

---

## 8. Deployment Targets

**apps/app**
Vercel. Next.js 15, next start. Set all NEXT_PUBLIC_* vars as Vercel env vars.
Uses Supabase client for RLS-protected queries. Realtime subscriptions from the browser.

**apps/api**
Vercel or consolidate into control-plane. Currently deployed as a separate Next.js app.
Long-term: eliminate this surface and route all non-UI HTTP through the control-plane.
If kept on Vercel, note the serverless execution model — stateful connections (Supabase
Realtime, long-running jobs) do not belong here.

**apps/control-plane**
Railway, Render, or Fly.io. Must run as a persistent Node process, not serverless.
Webhook delivery from Meta requires a stable, always-on TCP endpoint. The Fastify server
listens on CONTROL_PLANE_PORT (default 4000). Add a Dockerfile or Railway config.

**apps/worker**
Same host as control-plane — long-running Node process. The worker polls outbox_jobs
every WORKER_POLL_INTERVAL_MS. It should not be serverless. Co-locate with control-plane
on the same Railway/Fly service or run as a separate process on the same host.

**Database**
Supabase hosted (supabase.com project). Alternatively, self-hosted via supabase CLI with
supabase start. Migrations are in supabase/migrations/ — apply with supabase db push.

**Supabase Vault**
Vault is a feature of Supabase hosted. For self-hosted Supabase, ensure the vault extension
is enabled. resolveWorkspaceSecret() in packages/database fetches provider credentials from
Vault at runtime — if Vault is not configured, it falls back to env vars.

---

## 9. Open Questions for Next Developer

These need explicit decisions before certain milestones are reached.

**apps/api consolidation**
Do we want to keep apps/api as a separate Next.js app, or consolidate all HTTP into
apps/control-plane? The two surfaces can drift. If the answer is consolidate, the migration
is: port the route.ts handlers to Fastify route handlers, remove apps/api. If the answer is
keep, enforce that all new endpoints go into control-plane only and apps/api proxies them.

**Worker job handler priority**
The worker poll loop is wired. executeOutboxJob() is a stub. What is the first job type
that needs to be real? The most likely answer is a send_message job that reads the outbox_job
payload and calls the Meta Cloud API. Implement that handler first before anything else in
the worker.

**Campaign fan-out timing**
Is campaign fan-out (creating outbox_jobs for all campaign_recipients and dispatching them)
a day-1 requirement or a phase-2 feature? The data model is ready. The implementation gap
is in launchCampaign() — it needs to enumerate contacts matching the campaign audience and
create one outbox_job per recipient. Define the timeline before committing to production
messaging.

**Mintlify docs site**
apps/docs is a Mintlify scaffold with no content. Is this a real requirement or can we use
markdown files in the repo (docs/) as the documentation surface? If Mintlify, someone needs
to write the API reference and integration guides. If not, the apps/docs workspace entry
can be removed.

**Upstream system integrations**
The compat endpoints exist (/api/v1beta/contact and /api/v0/webhooks/incoming/emarsys).
Which upstream system is the first to call them? What is the contract they expect? The
handlers currently accept the request but the internal dispatch logic is thin. Define the
first integration target and test against its real payload format before marking these
endpoints as production-ready.

**Multi-provider readiness**
The channels table currently only allows 'meta_whatsapp_cloud' as a provider. Before any
second provider is added, write the migration to drop the CHECK constraint. What is the
timeline for needing a second provider? That decision drives when to prioritize the migration.
