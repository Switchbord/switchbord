# Stack Review: switchbord

> **Note (2026-04-09):** This is a historical architectural review. `apps/control-plane` has since been removed. `apps/api` (Next.js/Vercel) is now the canonical ingress owner. The Fastify/control-plane sections are retained for historical context only.

Audience: senior developer inheriting this codebase. This document is opinionated. Each
section states the current choice, gives an honest evaluation, and delivers a verdict:
KEEP, UPGRADE, or WATCH.

---

## Package Manager: pnpm 10.31.0

Current: pnpm 10.31.0, declared in package.json "packageManager" field.

Evaluation: pnpm is the right choice for a strict monorepo. The key advantages over
alternatives:

vs Bun-as-package-manager: pnpm's strict phantom dependency prevention catches issues that
Bun installs silently allow. A package that accidentally works because a transitive dep is
hoisted will fail in production when the dep is removed upstream. pnpm catches that at
install time. pnpm-lock.yaml is human-readable and diffable in PRs — bun.lockb was binary
until Bun 1.2 introduced bun.lock (text format), which is still maturing. Turborepo's
turbo prune command, used for Docker layer optimization and per-package deploys, is
battle-tested against pnpm. The Turborepo team validates pnpm lockfile compatibility
explicitly; Bun lockfile support is newer and has edge cases. pnpm's filter syntax
(pnpm --filter @repo/database build) is richer than Bun's workspace equivalents.

vs npm: npm workspaces are slower and the lockfile is noisier. No upside here.

vs Yarn Berry: pnpm is simpler, no PnP complexity, better Turborepo integration.

Revisit when: Bun 1.2+ bun.lock (text lockfile) is stable and Turborepo's CI validates it
without edge cases. Not there yet as of April 2025.

VERDICT: KEEP

---

## Runtime: Node.js >=24.0.0

Current: Node >=24 enforced in package.json engines. All Fastify, Supabase, and Next.js
code targets Node.

Evaluation: Node 24 is the correct production runtime choice.

Full N-API support: native addons (bcrypt, argon2, sharp, node-gyp deps) compile and run
without shims. Bun's N-API support is partial — native addons will silently misbehave or
fail at runtime, which is dangerous in a production messaging system.

OTel and observability SDKs: OpenTelemetry async_hooks context propagation works correctly
on Node 24. On Bun, async_hooks is partially implemented and OTel trace context can leak or
drop between async operations. For a service that will eventually need distributed tracing
(multiple services: control-plane, worker, app, api), broken context propagation is a
hard blocker.

SDK compatibility: Datadog, Sentry, BetterStack, and Supabase all test and ship against
Node LTS. Sentry is already wired in this repo (sentry.server.config.ts, instrumentation.ts
in both apps/app and apps/api). Running on an unsupported runtime risks silent SDK failures.

Next.js 15: Vercel does not officially support Next.js running on the Bun runtime in
production. apps/app and apps/api deploy to Vercel. This is a hard constraint.

The pragmatic hybrid pattern "Bun as package manager, Node as runtime" is widely adopted
for teams that want faster installs without runtime risk. That is a valid future option for
local developer experience but should not affect the production runtime.

Revisit when: Bun 2.0 ships or Vercel officially blesses Next.js + Bun for production
deployments. Also revisit if OTel support reaches parity.

VERDICT: KEEP for production. Evaluate Bun for local dev only.

---

## Monorepo Orchestrator: Turborepo 2.x

Current: turbo 2.8.14 as a devDependency. turbo.json at root (implied by build/dev/test
scripts routing through turbo).

Evaluation: Turborepo is the right tool at this scale.

Rust-based: pipeline execution and hashing is fast. Remote caching (Vercel Remote Cache or
self-hosted) can make CI rebuild times near-zero for unchanged packages.

Zero-config for pnpm workspaces: Turborepo infers workspace package graph from
pnpm-lock.yaml automatically. No separate graph definition file needed.

Right-sized: this repo has 3 apps (app, api, control-plane) + 5 named package workspaces
(auth, database, design-system, domain, observability, security, whatsapp, feature-flags,
next-config, typescript-config). Turborepo handles this without ceremony.

vs Nx: Nx is org-scale tooling (code generators, affected graph at thousands of packages,
custom executors). Overkill here. The learning curve and config overhead are not justified.

vs moon: moon (from Moonrepo) adds strict toolchain version pinning per project — useful
if you need to enforce specific Node/pnpm versions per package independently. Not needed
here since all packages share a single Node version constraint. Worth watching if the
monorepo grows significantly or if toolchain drift becomes a problem.

VERDICT: KEEP

---

## HTTP Framework: Fastify 4.x (apps/control-plane)

Current: fastify 4.22.1, fastify-helmet 7.1.0. Fastify is used only in apps/control-plane.
apps/app and apps/api use Next.js route handlers (not Fastify).

Evaluation: Fastify is production-proven, well-typed, and the correct choice for a
Node-based webhook receiver at this point.

Strengths: mature plugin ecosystem, full TypeScript types, JSON schema validation via
ajv, low overhead, tested with supertest, easy to instrument with Pino (already integrated
via @repo/observability).

Weakness: Node-only. Fastify does not run on Bun natively (it works but is untested and
unsupported), and it cannot run on Cloudflare Workers or edge runtimes. If the control-plane
ever needs to move to an edge runtime for low-latency webhook ACK (especially if Meta requires
sub-100ms responses at scale), Fastify would need to be replaced.

The alternative to watch: Hono. Hono is multi-runtime (Node, Bun, Cloudflare Workers,
Deno), TypeScript-first, and has an RPC client (hono/client) that enables type-safe internal
HTTP calls between services. If switchbord ever adds service-to-service communication or
needs runtime portability, Hono is the migration target. The API surface is close enough to
Fastify that migration is not a rewrite — it is a port.

For now: Fastify is fine. The control-plane is not at scale where edge latency matters, and
the codebase is not yet multi-service.

VERDICT: WATCH. Keep Fastify now. Log Hono as the migration target if runtime portability
becomes a requirement.

---

## Database Client: @supabase/supabase-js

Current: Supabase JS client used in packages/database. resolveWorkspaceSecret(), ingestMetaWebhook(),
and the typed repository functions all use the Supabase client.

Evaluation: Use the right tool for each access pattern. There are two distinct patterns here:

Pattern 1 — operator-facing queries (apps/app, apps/api): RLS-protected, uses auth.uid() to
scope data, uses Realtime subscriptions for inbox updates. The Supabase JS client is the
correct and only correct tool here. It passes the Authorization header with the user's JWT,
which activates RLS. postgres.js or Drizzle with a direct connection would bypass RLS and
return data the user should not see.

Pattern 2 — service-internal queries (apps/worker, apps/control-plane): these run as the
service role, bypass RLS by design, and need throughput. The Supabase REST client wraps
every query in an HTTP call to PostgREST. For the worker doing claim_next_outbox_job() in
a tight poll loop, or for campaign fan-out that might insert thousands of outbox_jobs in a
single run, this HTTP overhead is real. postgres.js with a direct connection to the Supabase
DB URL is 2-5x faster for these workloads.

Recommendation: add postgres.js (or the postgres package) as a second DB access path,
scoped exclusively to packages/database internals used by the worker and control-plane.
The Supabase JS client stays as-is for all operator-facing paths. The SUPABASE_DB_URL env
var is already defined in packages/database/keys.ts — the infrastructure for this is in place.

VERDICT: KEEP Supabase JS for RLS/Realtime paths. SUPPLEMENT with postgres.js for heavy
worker and service-internal queries.

---

## ORM / Query Layer: Raw Supabase JS Queries

Current: all DB access goes through direct Supabase JS client method chains
(.from('table').select('*').eq('id', id)).

Evaluation: This is fine for v0.1 but has a ceiling.

Problems at scale: no compile-time query validation, no type inference from query shape
(you must manually cast the result), query logic is scattered across packages/database
functions, no migration management in code (migrations are raw SQL files).

The natural upgrade: Drizzle ORM. Drizzle gives SQL-like syntax with full TypeScript
inference from the schema definition. It works with Supabase/Neon/any postgres via the
postgres driver. drizzle-kit handles migrations. Query results are typed without manual
casting.

The critical tradeoff: Drizzle with a direct postgres connection bypasses Supabase RLS.
This is fine for service-internal worker paths (where you want to bypass RLS) and wrong
for operator-facing paths (where RLS is required). The architecture is:
- Supabase JS client: operator-facing paths, RLS enforced
- Drizzle + postgres.js: service-internal worker paths, RLS intentionally bypassed

This split is clean and explicit. It is not a hack — it is the intended usage model for
both tools.

Not urgent for v0.1. Plan for v0.2 if the worker becomes the primary data access bottleneck.

VERDICT: UPGRADE CONSIDERATION. Not urgent now. Plan Drizzle for service-internal worker
paths in v0.2.

---

## Testing: Vitest

Current: vitest 4.0.18 as a root devDependency. Per-package vitest.config.ts files.
Test files exist in apps/worker/src/worker.test.ts and apps/control-plane/src/server.test.ts.

Evaluation: Vitest is the correct choice for this stack.

Native ESM support: the repo uses "type": "module" in package.json. Vitest handles ESM
natively. Jest requires significant config to handle ESM in a TypeScript monorepo; Vitest
does not.

Workspace mode: vitest --workspace can run all package tests in a single pass with a root
vitest.workspace.ts config. Coverage merging works across packages.

Component tests: React Testing Library + happy-dom works correctly under Vitest for testing
design-system components without a browser.

Integration tests: integration tests that use the real Supabase JS client run correctly under
the Node runtime that Vitest uses. No shims required.

The one consideration: bun test (Bun's built-in test runner) is faster for isolated unit
tests — no startup overhead, no module resolution layer. But introducing bun test alongside
Vitest creates a split toolchain where some tests run one way and some run another. The
complexity cost exceeds the speed benefit. Use Vitest for everything.

Coverage is currently thin. The test structure is correct; the coverage just needs to grow.

VERDICT: KEEP

---

## Linting and Formatting: Biome 2.x

Current: @biomejs/biome 2.4.6, configured via biome.jsonc at the repo root. Used for both
lint and format (replaces ESLint + Prettier).

Evaluation: Biome is the right choice for this stack.

Speed: Biome is written in Rust and is 20-100x faster than ESLint + Prettier on large
codebases. At this scale the difference is not dramatic, but it is noticeable in CI.

Single config: one biome.jsonc covers the entire monorepo. No per-package ESLint configs
to maintain.

97%+ Prettier compatibility: formatting output is essentially identical to Prettier for the
rule set used here. No diff noise from switching.

The one gap: Biome has no plugin API yet (the plugin system is planned for 2025). This means
certain rules that require type information are not available:
- eslint-plugin-react-hooks: Biome has built-in rules for hooks ordering but not the full
  exhaustive-deps rule.
- @typescript-eslint/no-floating-promises: this rule requires TypeScript type checking at
  lint time. Biome does not run the TypeScript type checker.

If these rules become important (they will as the codebase grows), the solution is to add a
minimal ESLint config that runs only those specific rules, alongside Biome. Do not replace
Biome with ESLint — add ESLint for the gap rules only.

For now, the Biome-only setup is correct and sufficient.

VERDICT: KEEP. Add a minimal ESLint layer for type-checked rules if needed.

---

## Realtime: Supabase Realtime

Current: Supabase Realtime configured in migration 20260322122000_realtime.sql. Tables added
to the supabase_realtime publication: conversations, messages, webhook_events, outbox_jobs,
campaigns. replica identity full set on all five tables.

Evaluation: Supabase Realtime is the right choice at this scale.

Already integrated: the DB-level config is in place. The apps/app inbox can subscribe to
conversation and message changes via the Supabase JS client's .channel() API without any
additional infrastructure.

Correct scale: Supabase Realtime handles thousands of concurrent connections. This is a
GB-internal operator tool, not a consumer-facing product with millions of users. Scale is
not a concern here.

Self-hosted option: if Supabase Realtime ever becomes a dependency concern (cost, self-
hosting requirements, or Supabase version pinning), Soketi is a Pusher-compatible Realtime
server that can be self-hosted. It is not needed now. The migration path would be: replace
Supabase Realtime with Soketi, update client code to use Pusher JS client instead of
Supabase .channel(). This is a few days of work, not a month.

VERDICT: KEEP

---

## Observability: Pino (packages/observability)

Current: Pino 8.17.0 for structured logging. createLogger() from @repo/observability used
in control-plane and worker. Sentry is wired in apps/app and apps/api via instrumentation.ts.
BetterStack keys are defined but not yet confirmed as active.

Evaluation: Pino is correct for structured logging. The gap is distributed tracing.

This is a multi-process system: control-plane receives webhooks, enqueues jobs, worker
processes jobs, apps/api serves internal HTTP. When a message fails to deliver, you need
to trace the event from webhook ingestion through job creation through worker execution.
Structured logs alone require manual correlation via request/event IDs. Distributed tracing
(spans with parent-child relationships) makes this automatic.

The recommended upgrade: add @opentelemetry/api as a dependency in packages/observability
now, with a no-op SDK (the default when no OTel SDK is initialized). Instrument:
- Fastify routes in control-plane with trace spans
- DB calls in packages/database with spans
- Worker job execution with spans

With a no-op SDK, this has zero runtime cost and zero performance impact. When you are
ready to activate tracing, you add the OTel SDK (e.g. @opentelemetry/sdk-node) and point
it at Grafana Tempo, Honeycomb, or any OTel-compatible collector.

The marginal cost of adding OTel instrumentation stubs now is near-zero. The payoff when
debugging a failed campaign dispatch across control-plane and worker is significant.

The auto-instrumentation packages (@opentelemetry/auto-instrumentations-node) will pick up
Fastify, postgres, and fetch calls automatically on Node 24 — very little manual work.

VERDICT: UPGRADE. Add OTel stubs now. Activate full OTel SDK in v0.2.

---

## Auth: Supabase Auth

Current: Supabase Auth is the auth provider. auth.users is referenced by FKs in
workspace_members, conversations.assignee_user_id, journeys.created_by / updated_by,
campaigns.created_by, workspace_secret_bindings.created_by / rotated_by. RLS policies
call auth.uid() and auth.role() to scope data access.

Evaluation: Supabase Auth is load-bearing for this service. This is not a decorative
integration — removing it requires schema migrations across multiple tables and a complete
rewrite of all RLS policies.

The Clerk question: other GB services that use Clerk for auth are making a valid choice for
their service. Clerk is a better DX for most modern SaaS auth needs (prebuilt components,
organization management, JWT sessions). But Clerk is not a drop-in replacement here without
significant migration work.

If fu-charles ever moves to Clerk: you would need to drop all auth.users FKs, change those
columns to text (storing the Clerk user ID string), rewrite RLS policies to use a custom
auth helper that maps Clerk JWTs to workspace membership, and test that Supabase RLS still
works with Clerk-issued tokens via the Supabase JWT secret configuration. This is possible
but is 1-2 weeks of careful migration work.

Recommendation: do not mix auth systems within this service. Keep Supabase Auth in
fu-charles. Use Clerk in other GB services that start fresh and do not have Supabase as
their DB. The rule is: each service owns its auth layer, and the auth layer should match the
DB (Supabase Auth for Supabase projects, Clerk for Neon/PlanetScale/etc.).

VERDICT: KEEP for this service specifically. Do not migrate to Clerk without a full
schema migration plan.

---

## CI/CD: Not Yet Configured

Current: GitHub Actions not implemented. docs/CICD.md documents the intended workflow
(install, lint, docs lint, typecheck, test, build, migration validation) but no
.github/workflows/ YAML files exist.

Evaluation: this is the most important gap to close before any production traffic.

The risk: without CI, every merge to main is a manual-verify situation. TypeScript
compilation errors, failing tests, broken migrations, or lint violations can all land in
main undetected. In a messaging platform where a broken worker means missed messages,
this is a real operational risk.

What CI needs to do (from CICD.md):
1. pnpm install
2. biome check . (lint)
3. mintlify lint (docs lint, or skip if Mintlify not active yet)
4. turbo typecheck
5. turbo test
6. turbo build
7. supabase db diff --schema public (migration validation, confirm no uncommitted schema changes)

Priority order: get the install + typecheck + test pipeline green first. Build can be added
when the first deployment target is configured. Migration validation is important before
any schema change lands in main.

GitHub Actions recommended config: use pnpm/action-setup for pnpm, supabase/setup-cli for
migration validation, and turbo's built-in remote caching for faster CI runs.

VERDICT: NEEDS WORK. Add GitHub Actions CI before first production deployment. This is the
most urgent infrastructure gap in the repo.

---

## Multi-Provider Rotation

Current: the channels table has a hard CHECK constraint: check (provider = 'meta_whatsapp_cloud').
This is in migration 20260322120000_initial_schema.sql line 45.

Evaluation: this is a deliberate technical debt that needs to be resolved before adding any
second provider.

The packages/whatsapp adapter is already structured for extensibility — it has abstract
schemas (outboundMessageSchema, webhookEnvelopeSchema) that are not tied to Meta specifics.
The Meta-specific logic is isolated. Adding a Twilio or 360dialog adapter is a matter of
writing a new adapter module, not changing the core schema.

The only blocker is the DB constraint. It must be removed before any second provider row is
inserted. The migration is simple: alter table public.channels drop constraint if exists
channels_provider_check, then add whatever new validation is appropriate (an enum or a
looser text check).

Do this migration before adding a second provider, not after. Adding a second provider row
will fail silently or with a confusing constraint error if the migration is not applied first.

VERDICT: MIGRATE schema before v0.2 if a second provider is planned. The migration is
trivial. The constraint is the only blocker.

---

## Overall Verdict Summary

| Category        | Current              | Grade | Action                                            |
|-----------------|----------------------|-------|---------------------------------------------------|
| pnpm            | pnpm 10.31.0         | A     | Keep                                              |
| Runtime         | Node 24              | A     | Keep; explore Bun for local dev only              |
| Orchestrator    | Turborepo 2.x        | A     | Keep                                              |
| HTTP framework  | Fastify 4.x          | B+    | Keep; watch Hono for future runtime portability   |
| DB client       | Supabase JS          | B     | Add postgres.js for worker/service-internal paths |
| Query layer     | Raw Supabase queries | B-    | Consider Drizzle for service-internal paths v0.2  |
| Testing         | Vitest 4.x           | A     | Keep                                              |
| Lint/format     | Biome 2.x            | A-    | Keep; add ESLint for type-checked rules if needed |
| Realtime        | Supabase Realtime    | A     | Keep                                              |
| Observability   | Pino only            | B-    | Add OTel stubs now; activate SDK in v0.2          |
| Auth            | Supabase Auth        | A*    | Keep; do not mix with Clerk in this service       |
| CI/CD           | None                 | D     | Add GitHub Actions immediately                    |
| Multi-provider  | Blocked by DB CHECK  | C     | Write migration before adding second provider     |

*A in context: the grade is for fit-for-purpose, not for general DX. Supabase Auth is the
right choice here given the structural dependencies. It would not be the first choice for a
greenfield service without those constraints.

---

## What to Prioritize

If you are inheriting this codebase and need to triage:

Week 1: CI/CD. Get GitHub Actions running install + typecheck + test. Nothing else matters
if you cannot tell whether main is broken.

Week 2: executeOutboxJob() worker handler. Implement the send_message job type. Without
this, the platform cannot deliver outbound messages in production.

Week 3: Production deployment. Dockerfile and Railway/Fly config for control-plane and
worker. Vercel config for apps/app. Confirm the end-to-end flow works in a staging environment.

Week 4+: Campaign fan-out, journey runtime, OTel stubs, postgres.js for worker, multi-provider
migration. These are the v0.2 milestones.

The schema and core packages are solid. The infrastructure and worker execution are the gaps.
