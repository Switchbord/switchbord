# Switchbord

WhatsApp operations platform for teams — inbox, campaigns, journeys, and AI-assisted replies built on Meta's Cloud API.

---

## Overview

Switchbord is a self-hostable, multi-tenant WhatsApp operations platform. It gives operator teams a production-ready inbox, broadcast engine, journey automation, and REST API — built on the Meta WhatsApp Business Cloud API and Supabase.

The current version (v0.16.04) hardens the public launch path with enforced secret scanning, fail-closed compatibility webhook auth, safer Meta token handling, and a Next.js advisory patch.

---

<!-- TODO: Replace with a screenshot of the operator inbox once stable -->
<!-- ![Switchbord Inbox](docs/assets/inbox-screenshot.png) -->

---

## Features

- **Operator inbox** — dual-sidebar conversation management with real-time updates, assignment/filtering, Flow response cards, and a Groups-only view via Supabase Realtime
- **Broadcast engine** — audience-scoped campaigns with real-time delivery progress, per-campaign attribution, and Meta delivered-template usage/cost monitoring
- **Journey automation** — event-triggered workflows with delay nodes, branch logic, audit trails, and WhatsApp Flow response rendering
- **Template management** — build, submit, and sync WhatsApp message templates from the UI
- **AI assistant (Margaret)** — LLM-powered reply drafting with PII pseudonymization before any prompt reaches an AI provider
- **Multi-tenancy** — fully isolated workspaces with four RBAC roles: owner, admin, developer, operator
- **Webhook durability** — raw envelope retention, HMAC verification, replay-safe deduplication
- **Public REST API** — OpenAPI spec at `/spec` with interactive Scalar explorer
- **Compliance controls** — GDPR data rights endpoints, audit logging, suppression tables, PII redaction
- **LLM provider management** — per-workspace config for OpenAI, Anthropic, OpenRouter, Ollama, and vLLM; API keys stored in Supabase Vault
- **Segment builder** — contact audience filtering for targeted campaigns
- **WhatsApp Groups foundation** — metadata-backed group conversation summaries and inbox filtering for OBA-enabled Groups API pilots
- **Billing operations** — Stripe Billing setup, customer portal routing, and workspace billing profile metadata

---

## Tech Stack

| Layer | Technology |
|---|---|
| App | Next.js 15, React 19, Tailwind v4 |
| API | Next.js Route Handlers (Vercel) |
| Worker | Node.js + BullMQ (Railway) |
| Database | Supabase (Postgres + Auth + Realtime + Vault + Storage) |
| Monorepo | pnpm workspaces + Turborepo |
| UI primitives | shadcn/ui (radix-nova, olive tokens) |
| Observability | Structured JSON logs with request + trace IDs |
| Docs | Mintlify |
| CI | GitHub Actions |

---

## Quick Start (Self-Hosted)

### Prerequisites

- Node.js 20+, pnpm 9+
- Supabase project (or local Supabase via `supabase start`)
- Meta App with WhatsApp Business API enabled

### 1. Clone and install

```bash
git clone https://github.com/Switchbord/switchbord.git
cd switchbord
pnpm install
```

### 2. Configure environment

```bash
cp apps/app/.env.example apps/app/.env.local
cp apps/api/.env.example apps/api/.env.local
cp apps/web/.env.example apps/web/.env.local
```

Minimum required variables:

```bash
# Supabase
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=
SUPABASE_SECRET_KEY=

# Meta (for webhook ingress and sending)
WEBHOOK_SIGNATURE_SECRET=       # Meta App Secret
META_WEBHOOK_VERIFY_TOKEN=      # Your chosen verify token
WHATSAPP_META_ACCESS_TOKEN=     # System User token (never expiry)
```

### 3. Apply database migrations

```bash
cd packages/database
supabase db reset --local --workdir ../..
```

### 4. Start the workspace

```bash
pnpm dev
```

Default local ports:

| App | Port |
|---|---|
| Operator app | `3000` |
| Public web | `3001` |
| API | `3002` |
| Docs | `3004` |
| Storybook | `6006` |

### 5. Connect your WhatsApp number

Follow the [Connect WhatsApp](https://docs.switchbord.ai/platform/connect-whatsapp) guide to wire up your Meta App, WABA ID, phone number, and webhook callback URL.

---

## Architecture

```
Meta Cloud API
      │
      ▼
apps/api  ─── webhook ingress, HMAC verification, envelope storage
      │
      ▼
Supabase ────── Postgres (source of truth), Realtime (operator UI), Vault (secrets)
      │
      ├──── apps/app   ─── operator inbox, campaigns, journeys, settings
      │
      └──── apps/worker ── outbound dispatch, retries, campaign scheduler, journey timers
```

**Three runtime paths:**

- **Inbound:** Meta → `apps/api` → verified envelope → Supabase → `apps/worker` processing
- **Outbound:** Operator/automation → Supabase outbound intent → `apps/worker` → Meta messages API
- **Campaign:** Audience snapshot → dispatcher queue → throttled delivery → Realtime progress

See [Platform Architecture](https://docs.switchbord.ai/platform/architecture) for the full runtime topology.

---

## Monorepo Structure

```
apps/
  app/       Operator and admin frontend (Next.js)
  api/       HTTP API, webhook ingress, compatibility endpoints (Next.js)
  web/       Public marketing site (Next.js)
  worker/    Background processing, outbound dispatch (Node.js + BullMQ)
  docs/      Documentation site (Mintlify)
  storybook/ Component workbench

packages/
  database/        Supabase client, adapters, generated schema types
  auth/            Supabase auth/session helpers
  domain/          Shared domain types and contracts
  design-system/   Shared UI components (shadcn/ui)
  whatsapp/        Meta WhatsApp API client
  observability/   Structured logging
  feature-flags/   Runtime feature flag management
  security/        CORS, secrets, headers
```

---

## Contributing

Contributions are welcome. The working standard:

- Small, focused pull requests
- Update docs for any contract or workflow change
- Include tests for new behavior
- No undocumented deploy flows

Before opening a PR:

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

See [CONTRIBUTING.md](./CONTRIBUTING.md) and the [contributor docs](https://docs.switchbord.ai/contributing) for the full workflow, branching model, and PR etiquette.

---

## License

[MIT](./LICENSE)

---

## Links

- **Docs:** [docs.switchbord.ai](https://docs.switchbord.ai)
- **App:** [app.switchbord.ai](https://app.switchbord.ai)
- **Roadmap:** [docs.switchbord.ai/roadmap](https://docs.switchbord.ai/roadmap)
- **Security:** [SECURITY.md](./SECURITY.md)
