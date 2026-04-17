# Alpha Deployment

This document describes the current alpha deployment posture for Switchbord.

## Hosting split

Current alpha assumption:

- `apps/web`: Vercel
- `apps/app`: Vercel
- `apps/api`: Vercel
- `apps/worker`: Railway
- Postgres/Auth/Storage/Realtime: Supabase

This is the canonical deployment posture. `apps/api` is the decided ingress owner for webhook reception and all HTTP surfaces.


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
- `WHATSAPP_META_ACCESS_TOKEN` _(optional — workspace-managed via Vault preferred)_
- `WHATSAPP_META_API_VERSION` if overriding the default
- `STORAGE_ENDPOINT` — S3-compatible endpoint for asset storage (inbound media download)
- `STORAGE_ACCESS_KEY` — access key for asset storage backend
- `STORAGE_SECRET_KEY` — secret key for asset storage backend
- `STORAGE_REGION` — region for asset storage
- `STORAGE_PUBLIC_URL` — public URL for stored assets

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
- `STORAGE_ENDPOINT` — S3-compatible endpoint for asset storage (e.g. `https://minio.example.com`)
- `STORAGE_ACCESS_KEY` — access key for asset storage backend
- `STORAGE_SECRET_KEY` — secret key for asset storage backend
- `STORAGE_REGION` — region for asset storage (e.g. `us-east-1`; defaults to `auto` for MinIO)
- `STORAGE_PUBLIC_URL` — publicly accessible base URL for stored assets (e.g. `https://assets.switchbord.example`)

### `apps/api`
- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`
- `SUPABASE_SECRET_KEY`
- `SUPABASE_DB_URL` where required
- `WHATSAPP_META_ACCESS_TOKEN` _(optional — workspace-managed via Vault preferred)_
- `WHATSAPP_META_API_VERSION`
- `WEBHOOK_SIGNATURE_SECRET` _(optional — workspace-managed via Vault preferred)_
- `META_WEBHOOK_VERIFY_TOKEN` _(optional — workspace-managed via Vault preferred)_
- `INTERNAL_API_KEY`
- `STORAGE_ENDPOINT` — S3-compatible endpoint for asset upload API
- `STORAGE_ACCESS_KEY` — access key for asset storage backend
- `STORAGE_SECRET_KEY` — secret key for asset storage backend
- `STORAGE_REGION` — region for asset storage
- `STORAGE_PUBLIC_URL` — public URL for stored assets

## Meta Graph API version

The platform currently targets **Meta Graph API v25**. All outbound calls to `graph.facebook.com` use this version unless `WHATSAPP_META_API_VERSION` is explicitly overridden. The version was bumped from v23 during the Apr 15–17 sprint to align with Meta's latest stable release.

## Railway worker config in repo

The current alpha repo now includes:

- `Dockerfile.worker`
- `railway.worker.json`

These establish the initial committed deploy story for the worker. They should be treated as alpha infrastructure, not final platform architecture.

## Important caveat

For alpha, the committed Railway worker path now intentionally runs through the TypeScript runtime entrypoint (`pnpm start` -> `tsx src/worker.ts`) instead of the built `dist/worker.js` artifact.

This is a deliberate alpha trade-off:

- it restores a working long-running worker path more quickly
- it avoids the current workspace ESM packaging break in the built production start flow
- it currently relies on the safe subset of database exports that boot cleanly for worker usage
- it should be treated as an alpha expedient, not the final production packaging model

The longer-term hardening task is to restore a clean built-runtime worker artifact once package export/build boundaries are corrected and the currently deferred campaign/template sync database paths are reintroduced safely.

## Ingress ownership decision

**Decided:** `apps/api` is the canonical ingress owner for webhook reception and all provider-facing HTTP surfaces. It runs on Vercel.

`apps/api` is the canonical ingress owner. `apps/control-plane` has been removed from the repository.
