# Self-Hosting Switchbord

This document covers everything you need to run Switchbord on your own infrastructure.
For the hosted cloud offering see app.switchbord.ai.

---

## Prerequisites

- Node.js 20+ and pnpm 9+
- A Supabase project (cloud at supabase.com, or local via `supabase start`)
- A Meta App with WhatsApp Business API enabled and a verified phone number
- Optionally: Vercel, Railway, or any Node-capable host for deployment

---

## 1. Clone and install

```bash
git clone https://github.com/Switchbord/switchbord.git
cd switchbord
pnpm install
```

---

## 2. Configure environment variables

Each app has its own `.env.example`. Copy and fill in the values:

```bash
cp apps/app/.env.example apps/app/.env.local
cp apps/api/.env.example apps/api/.env.local
cp apps/web/.env.example apps/web/.env.local
```

### Required variables (minimum to boot)

Required for **apps/app** and **apps/api**:

| Variable | Description |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Your Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Supabase anon key (safe to expose) |
| `SUPABASE_SECRET_KEY` | Supabase service-role key (server only, never expose) |

Required for **apps/api** only:

| Variable | Description |
|---|---|
| `WHATSAPP_META_ACCESS_TOKEN` | Meta permanent system-user access token |
| `WEBHOOK_SIGNATURE_SECRET` | HMAC secret for verifying inbound Meta payloads |
| `META_WEBHOOK_VERIFY_TOKEN` | Token registered in Meta App Dashboard |
| `INTERNAL_API_KEY` | Shared secret for service-to-service calls |

### Optional variables

| Variable | App(s) | Description |
|---|---|---|
| `ARCJET_KEY` | app, api, web | Arcjet bot-protection (must start `ajkey_`) |
| `RESEND_API_KEY` | api | Transactional email via Resend |
| `RESEND_WEBHOOK_SECRET` | api | Resend webhook signing secret |
| `BETTERSTACK_API_KEY` | app, api, web | BetterStack uptime monitoring |
| `KNOCK_SECRET_API_KEY` | app | Knock notification feeds (server) |
| `NEXT_PUBLIC_KNOCK_API_KEY` | app | Knock public key |
| `NEXT_PUBLIC_KNOCK_FEED_CHANNEL_ID` | app | Knock feed channel ID |
| `FLAGS_SECRET` | app, web | Vercel Feature Flags / Edge Config |
| `LINEAR_API_KEY` | app | Linear integration for issue creation |
| `OPENAI_API_KEY` | api | OpenAI for AI features (must start `sk-`) |
| `SVIX_TOKEN` | api | Svix outbound webhook delivery |
| `STORAGE_DRIVER` | app | Object storage driver: `s3_compatible` (default), `aws_s3`, or `vercel_blob` (reserved) |
| `STORAGE_ENDPOINT` | app | S3-compatible storage endpoint (MinIO / Supabase S3 / R2) |
| `STORAGE_ACCESS_KEY` | app | S3 access key ID |
| `STORAGE_SECRET_KEY` | app | S3 secret access key |
| `STORAGE_AWS_ROLE_ARN` | app, api | `aws_s3` on Vercel only: IAM role assumed with the deployment's Vercel OIDC token, so no static keys are needed. Wins over the static keys. Ignored outside Vercel. See `infra/aws/README.md` section 7 |
| `STORAGE_AWS_ROLE_SESSION_SECONDS` | app, api | Role session length for `STORAGE_AWS_ROLE_ARN` (default 7200). Must be at least the longest presign TTL + 900 and at most the role's max session |
| `STORAGE_REGION` | app | S3 region (default: eu-central-1) |
| `STORAGE_PUBLIC_URL` | app | Public base URL for assets |
| `STORAGE_FORCE_PATH_STYLE` | app | `true` (default for MinIO/Supabase) or `false` (AWS virtual-hosted) |
| `STORAGE_BUCKET_MEDIA` | app | Logical bucket for message / template-header media (default `message-media`) |
| `STORAGE_BUCKET_ASSETS` | app | Logical bucket for workspace asset library (default `workspace-assets`) |
| `STORAGE_BUCKET_ATTACHMENTS` | app | Logical attachments / fallback bucket (default `workspace-attachments`) |
| `BLOB_READ_WRITE_TOKEN` | app | Vercel Blob token (only when `STORAGE_DRIVER=vercel_blob`) |
| `NEXT_PUBLIC_FINGERPRINT_API_KEY` | app | FingerprintJS Pro public key |
| `FINGERPRINT_SECRET_API_KEY` | app | FingerprintJS Pro secret key |
| `NEXT_PUBLIC_SENTRY_DSN` | app, api, web | Sentry DSN for error reporting |
| `SENTRY_AUTH_TOKEN` | app, api, web | Sentry auth token (CI source-maps upload) |
| `NEXT_PUBLIC_POSTHOG_KEY` | app, web | PostHog analytics key |
| `NEXT_PUBLIC_GA_MEASUREMENT_ID` | web | Google Analytics 4 measurement ID |
| `SELF_HOSTED` | api | Set to `"true"` for self-hosted mode |

Full placeholder values are in the per-app example files:
- [`apps/app/.env.example`](apps/app/.env.example)
- [`apps/api/.env.example`](apps/api/.env.example)
- [`apps/web/.env.example`](apps/web/.env.example)

---

## 3. Apply database migrations

```bash
# Using a local Supabase instance
supabase db reset --workdir .

# Or push to a remote project
supabase db push
```

---

## 4. Start the development workspace

```bash
pnpm dev
```

Default local ports:

| App | Port |
|---|---|
| Operator app (`apps/app`) | 3000 |
| Public web (`apps/web`) | 3001 |
| API (`apps/api`) | 3002 |
| Docs (`apps/docs`) | 3004 |
| Storybook | 6006 |

---

## 5. Connect your WhatsApp number

Follow the [Connect WhatsApp](https://docs.switchbord.ai/platform/connect-whatsapp) guide
to wire up your Meta App, WABA ID, phone number ID, and webhook callback URL.

Webhook callback URL format:
```
https://<your-api-domain>/api/webhooks/meta
```

Set `META_WEBHOOK_VERIFY_TOKEN` to the same value you enter in the Meta developer console.

---

## 6. Production deployment

Switchbord is a standard Next.js monorepo. Each app deploys independently.

**Vercel** — import the monorepo, set the root directory to `apps/app` (or `apps/api` /
`apps/web`), and add env vars from the corresponding `.env.example`.

**Railway / Render / Fly.io** — build with `pnpm build --filter=api`, then run the
compiled output.

**Docker** — per-app Dockerfiles are not yet included; contributions welcome.

Set `SELF_HOSTED=true` in `apps/api` to disable cloud-only features.

`SELF_HOSTED=true` is a single-tenant mode. With it, the environment
credentials (`WHATSAPP_META_ACCESS_TOKEN`, `WEBHOOK_SIGNATURE_SECRET`) stand in
for a workspace's own Vault credentials, and webhook discovery may create the
channel for a new phone number. To stay fail safe, these relaxations apply only
to one tenant:

- If `SELF_HOSTED_WORKSPACE_ID` is set, they apply only to that workspace. This
  is the recommended setting.
- Otherwise, they apply only while **at most one workspace has members**. The
  `default` workspace that the first migration creates has no members, so it is
  not counted.

When the relaxations don't apply, the deployment behaves as hosted:

- Every workspace must store its own credentials in Vault.
- A webhook never creates a channel or a route.
- A phone number is connected only after Meta confirms, with the workspace's
  own token, that its WhatsApp Business Account owns the number.
- `deployment_mode.self_hosted_refused` is logged on every decision.
- Webhook deliveries that can't be verified are answered with `503`. Meta keeps
  retrying them, so none are lost while you fix the configuration.

A failed count is never cached; a successful one is cached for 5 seconds.

---

## Vault configuration

Supabase Vault encrypts per-workspace secrets at the database level.
See [Vault Configuration](apps/docs/operations/vault-configuration.mdx) for setup
instructions, especially if running a self-hosted Supabase instance.

---

## Troubleshooting

**App fails to start with "Invalid environment variables"**
Check which variable is missing by inspecting the error message from `@t3-oss/env-nextjs`.
Every required variable is listed in the corresponding `.env.example`.

**Meta webhook verification fails**
Make sure `META_WEBHOOK_VERIFY_TOKEN` in `apps/api/.env.local` matches the token
you entered in Meta App Dashboard > WhatsApp > Configuration > Webhook.

**Supabase Realtime not working**
Confirm `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`
(or legacy `NEXT_PUBLIC_SUPABASE_ANON_KEY`) are set in `apps/app/.env.local`.

---

## Links

- Docs: [docs.switchbord.ai](https://docs.switchbord.ai)
- App: [app.switchbord.ai](https://app.switchbord.ai)
- Security: [SECURITY.md](./SECURITY.md)
