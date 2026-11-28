# Persistence Migration Plan

This document defines how `switchbord` should align its persistence layer with `next-forge`'s package-boundary philosophy without regressing to a generic Prisma-first template.

## 1. Upstream posture to preserve

`next-forge` defaults to `Neon + Prisma`, but the durable rule is narrower and more useful than that:

- `@repo/database` owns database concerns
- schema and migration behavior stay behind that package boundary
- apps import the database package instead of reaching into provider details
- the database provider or ORM can be replaced without forcing app-level rewrites

That is the part worth preserving in this repo.

## 2. Current repo truth

The current repository is only partially aligned with that model.

What is already good:

- persistence code is centralized in `packages/database`
- Supabase auth/session helpers are centralized in `packages/auth`
- durable SQL migrations exist in `supabase/migrations`
- callers already tend to import from `@repo/database`

What is still weak:

- `packages/database/src/impl.ts` mixes mock state, runtime behavior, and Supabase client creation in one file
- there is no explicit repository interface layer for contacts, conversations, messages, webhooks, and outbox jobs
- the repo cannot honestly claim a swappable ORM or data backend yet
- schema ownership is conceptually split between `packages/database` and `supabase/`
- dormant Prisma-era residue still exists (the `apps/studio` Prisma Studio scaffold was removed in v0.18.222)

## 3. Target state

The target state is not "put Prisma back."

The target state is:

- `packages/database` is the only data-plane boundary
- `packages/auth` remains the only request-scoped/browser auth boundary
- mock and Supabase-backed persistence implement the same repository contracts
- migration and type-generation workflows are explicit and repeatable
- app code does not import raw data clients directly
- future provider or ORM changes happen inside `@repo/database`, not across the monorepo

## 4. Migration sequence

1. **Split contracts from adapters**
   - Define repository interfaces in `packages/database` for the aggregates we already expose:
     - contacts
     - conversations
     - messages
     - templates
     - webhook events and deliveries
     - outbox jobs
     - audit logs
     - runtime and operations snapshots
   - Keep the contracts provider-agnostic.

2. **Separate the mock adapter**
   - Move in-memory mock behavior out of `src/impl.ts` into a dedicated mock adapter.
   - Keep mock mode first-class for local and contract testing, but stop letting it define the shape of the whole database package.

3. **Separate the Supabase adapter**
   - Move Supabase client creation and query code into dedicated Supabase adapter files.
   - Keep provider-specific concerns there:
     - table names
     - query shape
     - RPC usage
     - Realtime topics
     - admin credentials

4. **Make package ownership explicit**
   - `packages/database` should export the stable repository surface.
   - `apps/*` should consume repositories or package-level helper functions, not `@supabase/supabase-js` directly for data work.
   - `packages/auth` may continue to use `@supabase/ssr` for session-scoped auth clients.

5. **Standardize migration ownership**
   - Keep SQL migrations in `supabase/migrations` if that remains the best operational fit.
   - Document clearly that those migrations are part of the `@repo/database` contract, even if the files live under `supabase/`.
   - Add and maintain root scripts for schema apply, reset, and type generation so the workflow is as explicit as upstream `migrate` and `migrate:deploy`.

6. **Eliminate misleading Prisma leftovers**
   - `apps/studio` (a Prisma Studio scaffold pointing at a missing `prisma.config.ts`) was removed in v0.18.222.
   - Remove or replace Prisma-specific residue when the real Supabase-backed developer workflow is ready.

7. **Tighten type ownership**
   - Generated database types, repository DTOs, and domain mapping helpers should live behind `packages/database`.
   - App code should consume typed domain objects or typed repository results, not raw provider responses.

8. **Only then consider an ORM decision**
   - If we later want Drizzle, Kysely, or a different query layer, it should replace the internals of `@repo/database`.
   - That is an implementation change, not a license to bypass the package boundary.

## 5. Go-forward rules

- Do not describe the current repo as ORM-abstracted.
- Do not import `@supabase/supabase-js` directly in apps for data-plane work.
- Do not spread SQL or provider-specific query logic across apps.
- Do not add new persistence behavior straight into a monolithic `impl.ts`.
- Do add repository interfaces before widening the persistence surface.
- Do keep schema, migrations, generated types, and data access docs in sync.

## 6. Non-goals

This plan does not require:

- restoring Prisma just because next-forge uses it by default
- introducing a second database abstraction before the first one is real
- deleting Supabase in favor of a generic template stack
- perfect backend portability before we have a stable durable runtime

## 7. Definition of "done enough"

We can say the repo is aligned with the next-forge database philosophy when:

- app code reaches persistence through `@repo/database`
- `packages/database` exposes stable repository contracts
- mock and Supabase implementations conform to those contracts
- migration/type workflows are explicit and documented
- no one needs to understand provider internals to add a feature outside the database package
