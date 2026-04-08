# Alpha Deployment

This document describes the current alpha deployment posture for Switchbord.

## Hosting split

Current alpha assumption:

- `apps/web`: Vercel
- `apps/app`: Vercel
- `apps/api`: Vercel
- `apps/worker`: Railway
- Postgres/Auth/Storage/Realtime: Supabase

This is the currently chosen alpha posture even though longer-term ingress ownership is still an open architecture decision.

`apps/control-plane` remains in the repository for local development and future architectural work, but it is not part of the current hosted alpha contract.

## Why the worker is separate

`apps/worker` is a long-running polling/background process.

It is responsible for queue consumption, retries, and durable outbox execution. That makes it a poor fit for serverless-only deployment. Railway is the intended alpha host for the worker.

## Required worker environment

At minimum, the Railway worker must receive:

- `WORKER_POLL_INTERVAL_MS`
- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`
- `SUPABASE_SECRET_KEY`
- `SUPABASE_DB_URL` when direct Postgres/Vault-backed flows are required
- `WHATSAPP_PLATFORM_DATA_MODE=supabase`
- `WHATSAPP_META_ACCESS_TOKEN`
- `WHATSAPP_META_API_VERSION` if overriding the default

## Required Vercel environment

### `apps/web`
- `NEXT_PUBLIC_APP_URL`
- `NEXT_PUBLIC_WEB_URL`
- `NEXT_PUBLIC_API_URL`
- `NEXT_PUBLIC_DOCS_URL`
- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`

### `apps/app`
- `NEXT_PUBLIC_APP_URL`
- `NEXT_PUBLIC_WEB_URL`
- `NEXT_PUBLIC_DOCS_URL`
- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`
- `SUPABASE_SECRET_KEY`
- `SUPABASE_DB_URL` when `/setup` or provider-secret management must persist via Vault
- `WORKSPACE_BOOTSTRAP_ADMIN_EMAILS` if using explicit admin bootstrap
- `WORKSPACE_ALLOW_FIRST_CLAIM=true` only for intentional bootstrap scenarios

### `apps/api`
- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`
- `SUPABASE_SECRET_KEY`
- `SUPABASE_DB_URL` where required
- `WHATSAPP_PLATFORM_DATA_MODE`
- `WHATSAPP_META_ACCESS_TOKEN` where API routes need provider access
- `WHATSAPP_META_API_VERSION`
- `WEBHOOK_SIGNATURE_SECRET`
- `META_WEBHOOK_VERIFY_TOKEN`
- `INTERNAL_API_KEY`

## Railway worker config in repo

The current alpha repo now includes:

- `Dockerfile.worker`
- `railway.worker.json`

These establish the initial committed deploy story for the worker. They should be treated as alpha infrastructure, not final platform architecture.

## Important caveat

The worker currently starts correctly through the TypeScript runtime path (`pnpm --filter worker exec tsx src/worker.ts`) but the built production start path still depends on workspace package resolution that is not yet production-safe. That is an active alpha blocker, not a closed problem.

## Current fork in the road

The chosen alpha posture keeps `apps/api` on Vercel.

However, there is still an open decision about whether long-term webhook ingress should remain in `apps/api` or move behind `apps/control-plane`. When that decision is forced, update this doc, `docs/PLATFORM_ARCHITECTURE.md`, and the Linear alpha project together.
