---
name: next-forge
description: Expert assistance for next-forge and next-forge-derived monorepos. Use for installation, setup, architecture, packages, customization, deployment, feature flags, Storybook, and workflow questions, especially when adapting next-forge conventions to a repo with a deliberately narrowed active workspace.
---

# next-forge

next-forge is a production-grade Turborepo template for building Next.js SaaS applications. It provides a monorepo structure with multiple apps, shared packages, and integrations for authentication, database, payments, email, CMS, analytics, observability, security, and more.

When working in a next-forge-derived repository, do not assume the entire template surface is active. Read the repo's active workspace contract first. In `gb-fu-charles`, load `references/gb-repo-fit.md` before giving structural guidance.

## Quick Start

Initialize a new project:

```bash
npx next-forge@latest init
```

The CLI prompts for a project name and package manager. Use the repository's configured package manager after installation. In `gb-fu-charles`, that is `pnpm`.

After installation:

1. Set the `DATABASE_URL` in `packages/database/.env` pointing to a PostgreSQL database (Neon recommended).
2. Run database migrations: `bun run migrate`
3. Add any optional integration keys to the appropriate `.env.local` files.
4. Start development with the repository package manager, for example: `pnpm dev`

All integrations besides the database are optional. Missing environment variables gracefully disable features rather than causing errors.

## Architecture Overview

The monorepo contains apps and packages. Apps are deployable applications. Packages are shared libraries imported as `@repo/<package-name>`.

**Apps** (in `/apps/`):

| App | Port | Purpose |
|-----|------|---------|
| `app` | 3000 | Main authenticated SaaS application |
| `web` | 3001 | Marketing website with CMS and SEO |
| `api` | 3002 | Serverless API for webhooks, cron jobs |
| `email` | 3003 | React Email preview server |
| `docs` | 3004 | Documentation site (Mintlify) |
| `storybook` | 6006 | Design system component workshop |
| `studio` | 3005 | Prisma Studio for database editing |

**Core Packages**: `auth`, `database`, `payments`, `email`, `cms`, `design-system`, `analytics`, `observability`, `security`, `storage`, `seo`, `feature-flags`, `internationalization`, `webhooks`, `cron`, `notifications`, `collaboration`, `ai`, `rate-limit`, `next-config`, `typescript-config`.

For detailed structure, see `references/architecture.md`.

## Key Concepts

### Environment Variables

Environment variable files live alongside apps and packages:

- `apps/app/.env.local` — Main app keys (Clerk, Stripe, etc.)
- `apps/web/.env.local` — Marketing site keys
- `apps/api/.env.local` — API keys
- `packages/database/.env` — `DATABASE_URL` (required)
- `packages/cms/.env.local` — BaseHub token
- `packages/internationalization/.env.local` — Languine project ID

Each package has a `keys.ts` file that validates environment variables with Zod via `@t3-oss/env-nextjs`. Type safety is enforced at build time.

### Inter-App URLs

Local URLs are pre-configured:

- `NEXT_PUBLIC_APP_URL=http://localhost:3000`
- `NEXT_PUBLIC_WEB_URL=http://localhost:3001`
- `NEXT_PUBLIC_API_URL=http://localhost:3002`
- `NEXT_PUBLIC_DOCS_URL=http://localhost:3004`

Update these to production domains when deploying (e.g., `app.yourdomain.com`, `www.yourdomain.com`).

### Server Components First

`page.tsx` and `layout.tsx` files are always server components. Client interactivity goes in separate files with `'use client'`. Access databases, secrets, and server-only APIs directly in server components and server actions.

### Graceful Degradation

All integrations beyond the database are optional. Clients use optional chaining (e.g., `stripe?.prices.list()`, `resend?.emails.send()`). If the corresponding environment variable is not set, the feature is silently disabled.

## Guidance For next-forge-Derived Repositories

Use the template as structural guidance, not as permission to expand a repo casually.

Default standards:

- preserve clear app and package ownership instead of adding parallel abstractions
- keep deployable apps self-contained and independently runnable
- keep package boundaries explicit and use the repo boundary check before handoff
- keep app-level runtime configuration close to the app, and shared package validation inside the package that owns it
- treat docs and Storybook as first-class surfaces, not optional afterthoughts
- use the design-system package as the default home for shared UI primitives
- define feature flags in `packages/feature-flags` first, then adapt runtime resolution to the repo's actual rollout model
- prefer the root maintenance commands already provided by the repo such as `pnpm boundaries`, `pnpm bump-deps`, and `pnpm bump-ui`
- prefer `pnpm build:tracked <target>` and `pnpm typecheck:tracked <target>` for long-running Storybook, Next.js, and validation work so progress is logged under `logs/tracked/`

If the repository is `gb-fu-charles`, also follow these rules:

- do not activate dormant scaffold apps or packages unless the task explicitly expands the active workspace contract
- do not revert the repo to generic next-forge providers when the repo has already replaced them with Supabase, Railway, or other domain-specific runtime choices
- treat `@repo/database` as the only supported data-plane boundary and `@repo/auth` as the only supported Supabase auth/session boundary
- do not claim the repo already has a swappable ORM or backend unless shared repository interfaces actually exist across adapters
- do not introduce direct app-level `@supabase/supabase-js` data access for feature work; put persistence changes behind `@repo/database`
- keep `supabase/migrations` and the `@repo/database` contract aligned whenever schema or persistence behavior changes
- keep Mintlify navigation updated when adding docs pages
- add stories for custom design-system components or non-trivial shared UI
- treat feature-flag guidance in this repo as Supabase-first operational control, not generic PostHog-only experimentation
- keep the repo truthful: document current behavior, not just target architecture
- treat `packages/design-system` as the only supported shadcn CLI target in this repo; do not run root-level `shadcn init`
- refresh shadcn context with `pnpm dlx shadcn@latest info -c packages/design-system --json` before shared UI work
- use `pnpm dlx shadcn@latest docs <component> -c packages/design-system` before composing unfamiliar shared UI
- keep the current shadcn baseline aligned with `radix-nova`, olive tokens, Tailwind v4, and semantic colors in `packages/design-system/styles/globals.css`
- if a preset cannot be applied directly because the design-system package is a manual workspace, materialize it in a scratch project and merge the resulting theme/config intentionally instead of force-resetting the repo

## Common Tasks

### Running Development

```bash
pnpm dev                     # All apps
pnpm --filter app dev        # Single app (port 3000)
pnpm --filter web dev        # Marketing site (port 3001)
```

### Database Migrations

After changing `packages/database/prisma/schema.prisma`:

Use the migration command exposed by the current repository. In upstream next-forge that may be a Prisma-based migrate script; in `gb-fu-charles`, follow the repo-specific Supabase flow instead of assuming Prisma.

For `gb-fu-charles`, also apply these persistence rules:

- schema and migration work may live physically under `supabase/`, but the owning boundary is still `@repo/database`
- keep mock and Supabase adapters explicit rather than expanding a single monolithic implementation file
- update contributor docs when the database contract changes

### Adding shadcn/ui Components

```bash
npx shadcn@latest add [component] -c packages/design-system
```

Update existing components:

```bash
pnpm bump-ui
```

### Adding a New Package

Create a new directory in `/packages/` with a `package.json` using the `@repo/<name>` naming convention. Add it as a dependency in consuming apps.

### Linting and Formatting

```bash
pnpm lint                    # Check code style
pnpm format                  # Fix code style
```

### Dependency and template upkeep

Prefer centralized maintenance over ad hoc package bumps:

```bash
npx next-forge@latest update # bring template-owned files forward
pnpm bump-deps               # update repo dependencies in one slice
pnpm bump-ui                 # refresh shadcn/ui design-system components
```

Use these only in dedicated maintenance work, not inside unrelated feature branches.

For `gb-fu-charles`, follow the maintenance pass with:

```bash
pnpm install
pnpm lint
pnpm docs:lint
pnpm typecheck
pnpm test
pnpm build
```

If the change is structural or package-boundary-sensitive, also run:

```bash
pnpm boundaries
```

If the update is pushed, inspect GitHub Actions with `gh run list` / `gh run view` and read out any failures with a proposed remediation.

### Testing

```bash
pnpm test                    # Run tests across monorepo
```

### Building

```bash
pnpm build                   # Build all apps and packages
pnpm build:tracked repo      # Build with timestamps, heartbeat, and log file
pnpm build:tracked storybook # Track Storybook progress specifically
pnpm typecheck:tracked repo  # Track long-running type/runtime validation
pnpm analyze                 # Bundle analysis
```

### Deployment

Deploy to Vercel by creating separate projects for `app`, `web`, and `api` — each pointing to its respective root directory under `/apps/`. Add environment variables per project or use Vercel Team Environment Variables.

For detailed setup and customization instructions, see:

- `references/setup.md` — Installation, prerequisites, environment variables, database and Stripe CLI setup
- `references/packages.md` — Detailed documentation for every package
- `references/customization.md` — Swapping providers, extending features, deployment configuration
- `references/architecture.md` — Full monorepo structure, Turborepo pipeline, scripts
- `references/gb-repo-fit.md` — How to apply next-forge conventions inside `gb-fu-charles`
