# Switchbord

`switchbord` is a monorepo for an internal-first, open-source-ready replacement for Charles.

## Service overview

This service is a WhatsApp operating layer for GB. It is intended to replace the external Charles dependency with an internal control plane that owns inbox workflows, webhook intake and replay, contact sync, journey triggers, outbound dispatch, delivery-state reconciliation, operational visibility, and the compatibility endpoints needed by Twenty CRM and adjacent systems.

The repo is structured so the operator surface, API surface, docs, worker processes, and shared typed packages can evolve together while preserving Charles-era contracts during migration.

## Origin

The original vendor dependency failed the reliability and ownership bar, so this replacement was built from scratch. The initial repo shape and implementation were produced in three prompts using GPT-5.4 on Codev `0.1.115`, then iterated inside the repository with typed contracts, tests, docs, and CI.

## Why this repo exists

The purpose of this repository is to own the WhatsApp control plane directly instead of outsourcing inbox operations, template-aware sending, webhook durability, and automation behavior to a vendor layer.

The platform is designed to own:

- inbound webhook ingestion
- outbound message dispatch
- delivery-state reconciliation
- operator inbox workflows
- templates and send validation
- contacts and subscriber state
- event-triggered automations
- campaign and journey execution
- auditability, replay, and operational visibility

## Monorepo shape

It is built around:

- `apps/app` for the operator and admin application
- `apps/web` for the public product and documentation-adjacent web surface
- `apps/api` for HTTP control-plane endpoints and compatibility APIs
- `apps/docs` for Mintlify-ready product and developer documentation
- `apps/storybook` for shared UI components and operator-facing interface primitives
- shared packages for domain contracts, observability, feature flags, auth, storage, realtime, and provider adapters

```text
apps/
  app/         operator and admin frontend
  web/         public-facing website
  api/         control-plane HTTP surface
  docs/        Mintlify docs
  storybook/   component workbench
packages/
  ...          shared packages
docs/
  ...          durable technical reference docs
```

## Active workspace boundary

`0.1.x` intentionally verifies and ships a narrowed active workspace:

Current hosted alpha contract:
- `apps/web`: Vercel
- `apps/app`: Vercel
- `apps/api`: Vercel
- `apps/worker`: Railway
- Supabase: Postgres/Auth/Storage/Realtime
- `apps/control-plane` remains in the repository, but is not part of the current hosted alpha contract while ingress ownership remains open

- `apps/app`
- `apps/api`
- `apps/control-plane`
- `apps/docs`
- `apps/storybook`
- `apps/web`
- `apps/worker`
- `packages/auth`
- `packages/database`
- `packages/design-system`
- `packages/domain`
- `packages/feature-flags`
- `packages/next-config`
- `packages/observability`
- `packages/security`
- `packages/typescript-config`
- `packages/whatsapp`

The repository still contains additional `next-forge`-derived apps and packages as scaffold material for later activation. Those dormant surfaces are kept `private`, but they are not part of the default `0.1.x` verification or runtime contract yet.

## Runtime surfaces

Core HTTP and operator surfaces currently modeled in the repo:

- `GET /health`
- `GET /ready`
- `GET /internal/runtime`
- `GET /internal/operations`
- `GET /internal/conversations`
- `GET /internal/webhooks`
- `POST /webhooks/meta`
- `POST /webhooks/whatsapp`
- `POST /compat/contact`
- `POST /compat/journey-trigger/{legacyPath}`
- `PUT /api/v1beta/contact/`
- `POST /webhooks/v0/rest-trigger/organization/{org}/flow/{flow}/trigger/`
- `POST /webhooks/v0/rest-trigger/organization/{org}/flow/{flow}/trigger/{triggerId}/`
- `POST /api/v0/webhooks/incoming/emarsys/custom_external_event`

The operator app is inbox-first and currently exposes:

- `/pending-access`
- `/setup`
- `/inbox`
- `/runtime`
- `/operations`
- `/contacts`
- `/templates`
- `/campaigns`
- `/journeys`
- `/settings`

## Engineering standards

- fully typed TypeScript
- explicit runtime config and environment validation
- repo-driven CI/CD
- adversarial review notes kept in the repo
- feature work shipped in narrow pull requests with tests and docs

## Contributing

The repo is being prepared for public contribution. The working standard is:

- small pull requests
- direct docs updates for any contract or workflow change
- explicit testing notes
- explicit rollout or rollback notes when runtime behavior changes
- no undocumented local-only deploy flow

Top-level contributor and trust files now live at the repo root:

- `CONTRIBUTING.md`
- `SECURITY.md`
- `CODE_OF_CONDUCT.md`

Contributor-facing docs live in `apps/docs` and start with:

- `contributing`
- `contributing/workflow`
- `contributing/versioning`
- `contributing/worktrees`

## Local development

Install and validate the workspace:

```bash
pnpm install
cp apps/app/.env.example apps/app/.env.local
cp apps/api/.env.example apps/api/.env.local
cp apps/web/.env.example apps/web/.env.local
pnpm lint
pnpm docs:lint
pnpm typecheck
pnpm test
```

If you need the worker or control-plane runtimes for dedicated webhook and queue testing, use `apps/worker/.env.example` and `apps/control-plane/.env.example` as the starting point for those processes.

Start the full workspace:

```bash
pnpm dev
```

Default local ports:

- app: `3000`
- web: `3001`
- api: `3002`
- docs: `3004`
- storybook: `6006`

Minimum Supabase variables for active development:

- `NEXT_PUBLIC_SUPABASE_URL` for every runtime that creates a Supabase client
- `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` for browser and request-scoped clients
- `SUPABASE_SECRET_KEY` for server-only runtimes that need admin access
- `SUPABASE_DB_URL` for the in-product setup flow and any path that needs direct Postgres access (e.g. Supabase Vault operations); typically `postgresql://postgres:***@127.0.0.1:54322/postgres` for local dev
- `WORKSPACE_BOOTSTRAP_ADMIN_EMAILS` for any non-local environment where the first privileged operator should not rely on invite-only provisioning
- `WHATSAPP_PLATFORM_DATA_MODE=supabase` only when you want to leave the mock store and hit Supabase-backed data paths

Database type generation lives in `packages/database`:

- start local Supabase and apply migrations with `supabase db reset --local --workdir ../..` from `packages/database`, or run the equivalent command from the repo root with the repo path as the workdir
- regenerate schema types with `pnpm database:generate` or `pnpm --filter @repo/database generate:types`
- committed generated output lives at `packages/database/types.generated.ts`
- `packages/database/types.ts` stays the stable import boundary for `@repo/database/types`

Minimum Meta variables for a real webhook and send loop:

- `WHATSAPP_META_ACCESS_TOKEN` for worker-side message dispatch
- `WEBHOOK_SIGNATURE_SECRET` for signed inbound webhook validation
- `META_WEBHOOK_VERIFY_TOKEN` if you want explicit webhook challenge verification
- `SUPABASE_DB_URL` if you want the in-product setup flow to store workspace-managed provider secrets in Supabase Vault
- `WHATSAPP_META_API_VERSION` only if you need to override the default Graph API version (`v23.0` at time of writing)
  - legacy fallback: `WHATSAPP_PROVIDER_API_VERSION` (deprecated; kept for compatibility)

The optional legacy aliases `NEXT_PUBLIC_SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` are still accepted during the transition, but the repo now treats the publishable key and secret key as the primary inputs.

Shared UI work should go through `packages/design-system`. Before adding or changing shared UI with the shadcn CLI, refresh project context with:

```bash
pnpm dlx shadcn@latest info -c packages/design-system --json
```

The current design-system baseline is `radix-nova` with an olive token set and Tailwind v4 CSS variables.

## CI/CD posture

This repo follows the same operational posture as `gb-travio-webhooks`, adapted for a monorepo:

- GitHub Actions is the source of truth for verification
- pull requests are the delivery unit
- semver tags gate intentional releases
- docs lint runs alongside code lint
- Vercel is the intended deploy path for `apps/web`, `apps/app`, and `apps/api` in the current alpha posture
- Railway is the intended deploy path for `apps/worker`
- Supabase changes must remain in-repo and migration-driven
- build identity should be visible through `/health`, `/ready`, and runtime/admin pages
- `docs/ALPHA_DEPLOYMENT.md` is the current hosted deployment reference for alpha

## Build versioning

This repo follows the same basic split as `gb-travio-webhooks`:

- `package.json` semver is for intentional releases
- `buildVersion` is the deployment identity exposed at runtime
- semver tags must match `package.json`

While the project is pre-1.0:

- `0.1.x` is used for the current pre-1.0 intentional releases
- patch releases are for fixes, contract corrections, and hygiene-only releases
- minor releases are for meaningful feature slices or compatibility/runtime expansions
- major releases should be reserved for deliberate contract-breaking milestones once the platform stabilizes

Example release flow:

1. update `package.json` intentionally in a normal pull request
2. merge to `main`
3. run `pnpm release:tag` or `pnpm release:tag:push`
4. let `.github/workflows/release.yml` verify the tag and create the GitHub release

This keeps semver meaningful while still allowing deployment identity to move independently through commit and environment metadata.

## Verification contract

The default repository contract is:

- `pnpm lint`
- `pnpm docs:lint`
- `pnpm typecheck`
- `pnpm test`
- `pnpm build`

For long-running build and validation work, use the tracked wrappers so progress and the latest stage are written to a log file under `logs/tracked/`:

- `pnpm build:tracked repo`
- `pnpm build:tracked storybook`
- `pnpm build:tracked app`
- `pnpm typecheck:tracked repo`
- `pnpm typecheck:tracked app`

Each tracked run prints the log path up front and emits a periodic heartbeat so slow Storybook and Next.js phases are easier to distinguish from a real hang.
The runner also maintains a `logs/tracked/latest-<task>-<target>.log` pointer so you can `tail -f` the newest run without looking up the timestamped filename first.

## Current state

This repository started from a `next-forge`-aligned baseline and is being adapted to a Supabase-backed, WhatsApp-first control plane.

Execution planning now lives in `planning/linear/*`.

The root `docs/` directory is reserved for longer-lived technical/reference material:

- `docs/internal-whatsapp-platform-prd.md`
- `docs/CHARLES_FEATURE_MATRIX.md`
- `docs/PLATFORM_ARCHITECTURE.md`
- `docs/PERSISTENCE_MIGRATION_PLAN.md`
- `docs/WEBHOOK_SPEC.md`
- `docs/INTERNAL_API_SPEC.md`
- `docs/CICD.md`

Persistence follows a package-owned boundary:

- `packages/database` owns the data plane and committed generated schema types
- `packages/auth` owns Supabase auth/session helpers
- `supabase/migrations` remains the migration source of truth

The repo is Supabase-first and typed, but it is not yet a fully swappable ORM-backed system. Treat backend portability as a target state that still requires explicit repository contracts and adapter separation.
