# Self-Hosting Switchbord

This guide walks you through running Switchbord on your own infrastructure
using Docker Compose. The setup includes all four services:

| Service  | Role                              | Port |
|----------|-----------------------------------|------|
| **app**  | Main application UI (Next.js)     | 3000 |
| **web**  | Marketing / landing site (Next.js)| 3001 |
| **api**  | API server & webhook ingestion    | 3002 |
| **worker** | Background job processor (Node.js) | —  |

## Prerequisites

- **Docker** >= 24.0 and **Docker Compose** v2
- **Supabase** instance (local or hosted)
- A **Meta / WhatsApp Business Account** with Cloud API access
- **Node.js** >= 20 and **pnpm** >= 10 (only if building locally)

## Quick Start

### 1. Clone the repo

```bash
git clone https://github.com/Switchbord/switchbord.git
cd switchbord
```

### 2. Set up Supabase

**Option A: Local Supabase (recommended for development)**

```bash
# Install the Supabase CLI: https://supabase.com/docs/guides/cli
supabase start
```

This gives you local Postgres, Auth, Storage, and Realtime. The CLI
prints the connection details -- use them in your `.env`.

**Option B: Hosted Supabase**

Create a project at [supabase.com](https://supabase.com) and grab the
URL, anon key, and service role key from Settings > API.

### 3. Configure environment

```bash
cp .env.example .env
```

Edit `.env` and fill in the **REQUIRED** sections:

- `NEXT_PUBLIC_SUPABASE_URL` -- Your Supabase URL
- `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` -- Supabase anon/publishable key
- `SUPABASE_SECRET_KEY` -- Supabase service role key
- `WHATSAPP_META_ACCESS_TOKEN` -- Meta Cloud API token
- `WEBHOOK_SIGNATURE_SECRET` -- Secret for verifying Meta webhook payloads
- `META_WEBHOOK_VERIFY_TOKEN` -- Token for Meta webhook challenge verification
- `INTERNAL_API_KEY` -- Shared secret for inter-service auth (generate with `openssl rand -hex 32`)

### 4. Build and start

```bash
docker compose up --build
```

First build takes a few minutes (pnpm install + Next.js build). After
that, images are cached and restarts are fast.

Services will be available at:

- App: http://localhost:3000
- Web: http://localhost:3001
- API: http://localhost:3002

### 5. Configure Meta webhook

Point your Meta App's webhook URL to:

```
https://your-domain.com:3002/webhooks/meta
```

Or for WhatsApp-specific:

```
https://your-domain.com:3002/webhooks/whatsapp
```

Set the verify token to the value of `META_WEBHOOK_VERIFY_TOKEN` from your `.env`.

> **Note:** Meta requires HTTPS for webhook URLs. For local development,
> use a tunnel like [ngrok](https://ngrok.com) or [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-apps/).

## Architecture

```
┌──────────────┐  ┌──────────────┐  ┌──────────────┐
│   web:3001   │  │   app:3000   │  │   api:3002   │
│  (marketing) │  │  (main app)  │  │ (API+webhooks│
└──────────────┘  └──────┬───────┘  └──────┬───────┘
                         │                 │
                         │  INTERNAL_API_KEY│
                         └────────────┬────┘
                                      │
                              ┌───────┴────────┐
                              │    worker       │
                              │ (job processor) │
                              └───────┬────────┘
                                      │
                              ┌───────┴────────┐
                              │   Supabase     │
                              │ (Postgres,Auth)│
                              └────────────────┘
```

## Environment Variables Reference

See `.env.example` at the repo root for the full list with documentation.

### Required Variables

| Variable | Description |
|----------|-------------|
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Supabase publishable (anon) key |
| `SUPABASE_SECRET_KEY` | Supabase service role key |
| `WHATSAPP_META_ACCESS_TOKEN` | Meta Cloud API access token |
| `WEBHOOK_SIGNATURE_SECRET` | HMAC secret for webhook signature verification |
| `META_WEBHOOK_VERIFY_TOKEN` | Token for Meta webhook challenge |
| `INTERNAL_API_KEY` | Shared secret for service-to-service auth |

### Optional Variables

| Variable | Description |
|----------|-------------|
| `ARCJET_KEY` | Arcjet runtime security (rate limiting, bot protection) |
| `RESEND_TOKEN` | Resend API key for transactional email |
| `STRIPE_SECRET_KEY` | Stripe secret key for payments |
| `BETTERSTACK_API_KEY` | BetterStack logging integration |
| `KNOCK_API_KEY` | Knock notification service |
| `FLAGS_SECRET` | Feature flag encryption secret |

## Customizing Ports

Override host-side ports in `.env`:

```bash
APP_PORT=8080
WEB_PORT=8081
API_PORT=8082
```

## Production Deployment

For production, you should:

1. **Use a reverse proxy** (nginx, Caddy, Traefik) in front of the
   services for TLS termination and routing.

2. **Set proper service URLs** in `.env`:
   ```
   NEXT_PUBLIC_APP_URL=https://app.yourdomain.com
   NEXT_PUBLIC_WEB_URL=https://yourdomain.com
   NEXT_PUBLIC_API_URL=https://api.yourdomain.com
   ```

3. **Enable Arcjet** for runtime security (rate limiting, bot protection,
   WAF). Get a key at [app.arcjet.com](https://app.arcjet.com):
   ```
   ARCJET_KEY=ajkey_...
   ```

4. **Use hosted Supabase** or run a production-grade Supabase deployment.

5. **Set up monitoring** with BetterStack or your preferred observability stack.

## Upgrading

```bash
git pull origin main
docker compose up --build -d
```

The `--build` flag ensures images are rebuilt with the latest code.

## Troubleshooting

### Build fails with OOM

Increase Docker's memory limit to at least 4 GB. Next.js builds can be
memory-intensive in a monorepo.

### Worker not processing jobs

Check that the worker can reach Supabase:

```bash
docker compose logs worker
```

Verify `NEXT_PUBLIC_SUPABASE_URL` is accessible from inside the container.
For local Supabase, use `host.docker.internal:54321` instead of `127.0.0.1`.

### Webhooks not arriving

1. Verify your Meta webhook URL is reachable from the internet (use ngrok for local dev).
2. Check `META_WEBHOOK_VERIFY_TOKEN` matches what's configured in Meta App Dashboard.
3. Check API logs: `docker compose logs -f api`

### Container can't resolve host.docker.internal

On Linux, add this to the service in `docker-compose.yml`:

```yaml
extra_hosts:
  - "host.docker.internal:host-gateway"
```
