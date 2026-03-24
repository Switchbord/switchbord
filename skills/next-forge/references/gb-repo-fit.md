# GB Repo Fit

Use this reference when applying next-forge conventions inside `gb-fu-charles`.

## What to preserve from next-forge

- app-first monorepo structure with clear deployable surfaces
- shared packages with narrow ownership
- strict typing and explicit runtime configuration
- Storybook as the default workshop for shared UI
- Mintlify as a first-class documentation surface
- root maintenance scripts for dependency and UI updates

## What is different in this repo

This repository is not a vanilla next-forge installation.

Current differences:

- the active `0.0.1` workspace boundary is intentionally narrower than the dormant scaffold surface
- Supabase is the primary data and auth boundary, not the template's default database/auth stack
- Railway is the intended long-running runtime target for `apps/api`, `apps/control-plane`, and `apps/worker`
- Vercel remains the intended frontend/docs deploy target
- feature flags are evolving toward a Supabase-backed operational model rather than a purely app-centric experimentation model
- the repo is compatibility-sensitive because it is replacing Charles in a live stack

## Practical rules

### 1. Respect the active workspace boundary

Do not pull dormant scaffold apps or packages into active work unless the task explicitly broadens the release contract.

Start with:

- `README.md`
- `apps/docs/contributing/architecture.mdx`
- `planning/linear/README.md`

### 2. Prefer one owner per concern

When adding logic:

- app-specific UI belongs in the relevant app first
- shared UI belongs in `packages/design-system`
- provider logic belongs in `packages/whatsapp`
- persistence boundaries belong in `packages/database`
- Supabase auth/session helpers belong in `packages/auth`
- rollout controls belong in `packages/feature-flags`

Avoid parallel helpers with overlapping responsibility.

For database work specifically:

- do not add direct app-level `@supabase/supabase-js` data access for feature work
- keep provider-specific query logic inside `packages/database`
- do not claim a swappable ORM or backend until repository interfaces exist across mock and Supabase adapters
- treat `supabase/migrations` as part of the `@repo/database` contract even though the files are outside the package directory

### 3. Keep docs and navigation in lockstep

When a task adds a new operator flow, runtime behavior, or contributor policy:

- update the Mintlify page
- update `apps/docs/mint.json` if the page should be navigable
- update repo-level markdown in `docs/*.md` when the change affects architecture, CI/CD, migration, operational posture, or persistence ownership

### 4. Treat Storybook as required for shared UI work

If you add or materially change shared components, add or update stories so the component can be reviewed in isolation.

For shadcn-specific work in this repo:

- the active CLI target is `packages/design-system`, not the repo root
- refresh context with `pnpm dlx shadcn@latest info -c packages/design-system --json`
- use `pnpm dlx shadcn@latest docs <component> -c packages/design-system` before composing unfamiliar components
- keep the current preset baseline aligned with `radix-nova`, olive semantic tokens, and Tailwind v4 CSS variables
- if a preset cannot be applied directly because the design-system package is a manual workspace, materialize it in a scratch project and merge the resulting theme/config deliberately instead of force-resetting the repo

### 5. Use the repo-maintenance commands before broad structural work

Prefer:

- `pnpm boundaries`
- `pnpm bump-deps`
- `pnpm bump-ui`

Do not run broad update commands as part of unrelated feature work.

For dependency upkeep in this repo:

- prefer root-level workspace updates over package-by-package churn
- keep Dependabot scoped to the root workspace and grouped into fewer PRs
- use a dedicated maintenance worktree for dependency changes
- run `pnpm install`, `pnpm check`, `pnpm docs:build`, and `pnpm boundaries` when the update touches workspace shape
- use `pnpm build:tracked <target>` and `pnpm typecheck:tracked <target>` when Storybook, Next.js, or validation runs are long enough that you need a durable log and heartbeat
- use `pnpm format` or targeted Biome formatting only when the update actually changes formatting output

### 6. Keep feature flags coherent with the repo strategy

Define flags in `packages/feature-flags`, but do not regress the repo back to a generic toolbar-only or env-only posture. This repo's intended direction is:

- typed catalog in code
- runtime values in Supabase
- workspace-scoped rollout
- kill switches for provider mutations

Read:

- `apps/docs/operations/feature-flags.mdx`

### 7. Prefer truthful incrementalism

This repo is moving from scaffold to real runtime ownership. Keep documentation and skills aligned to the implemented state, not the most ambitious target state.
