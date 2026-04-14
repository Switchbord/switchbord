# Alpha Observability Stack

Switchbord's observability posture for alpha: Sentry (errors), PostHog (product analytics), and Better Stack (log drain).

## PostHog — Product Analytics

**Required env vars** (in `apps/app` and `apps/web` Vercel environments):
```
NEXT_PUBLIC_POSTHOG_KEY=phc_...
NEXT_PUBLIC_POSTHOG_HOST=https://app.posthog.com
```

**Instrumented events** (as of BORD-95):

| Event | Where fired | Properties |
|---|---|---|
| `user_authenticated` | `apps/app/app/auth/callback/route.ts` | — |
| `user_signed_up` | `apps/app/app/auth/callback/route.ts` | — (fires when created_at ≈ last_sign_in_at ±10s) |
| `workspace_created` | `apps/app/app/api/workspaces/route.ts` | `workspaceId`, `workspaceName`, `workspaceSlug` |
| `message_sent` | `apps/app/app/api/inbox/conversations/[id]/messages/route.ts` | `sendMode`, `hasTemplate` |

All events use `analytics?.capture()` — gracefully no-ops when `NEXT_PUBLIC_POSTHOG_KEY` is absent.

### Setup

1. Create a PostHog project at https://app.posthog.com
2. Copy the Project API Key (starts with `phc_`)
3. Add to Vercel: **switchbord-app** > Settings > Environment Variables:
   - `NEXT_PUBLIC_POSTHOG_KEY` = `phc_...`
   - `NEXT_PUBLIC_POSTHOG_HOST` = `https://app.posthog.com` (or your EU endpoint)

---

## Sentry — Error & Performance Monitoring

**Required env vars** (Vercel: switchbord-app, switchbord-api, switchbord-web):
```
NEXT_PUBLIC_SENTRY_DSN=https://...@sentry.io/...
SENTRY_ORG=your-org-slug
SENTRY_PROJECT=switchbord-app   # one per Vercel project
SENTRY_AUTH_TOKEN=sntrys_...    # for source map uploads at build time
```

Sentry is already initialised in `packages/observability/`. When `SENTRY_DSN` is set, errors and traces are captured automatically by the Next.js SDK.

### Setup

1. Create a Sentry project at https://sentry.io (Next.js platform)
2. Copy the DSN from **Project Settings > Client Keys**
3. Create an Auth Token at **User Settings > Auth Tokens** (scope: `project:releases`, `org:read`)
4. Add all four vars to each Vercel project's environment variables

---

## Better Stack — Log Drain

Better Stack ingests Vercel and Railway logs for structured search and alerting.

### Vercel log drain

1. Go to the [Better Stack dashboard](https://logs.betterstack.com) > **Sources** > **Connect source** > **Vercel**
2. Copy the generated HTTPS drain URL
3. In Vercel: **Team Settings** > **Log Drains** > **Add Drain**
   - Format: `JSON`
   - URL: the Better Stack drain URL
   - Projects: switchbord-app, switchbord-api, switchbord-web (all three)
4. Save — logs start flowing immediately

### Railway worker log drain

1. In Better Stack: create a new **HTTP source** for the worker
2. Copy the source token and ingest endpoint
3. In Railway: **Worker service** > **Variables**, add:
   ```
   BETTERSTACK_SOURCE_TOKEN=<token>
   ```
4. Install pino transport (TODO — see `packages/observability/pino-logger.ts`):
   ```bash
   pnpm add @logtail/pino --filter worker
   ```
   Then configure the worker's logger to use the Better Stack transport.

---

## Alert Recommendations

Configure these alerts in Sentry and/or Better Stack:

| Signal | Threshold | Action |
|---|---|---|
| 5xx spike | > 5 errors in 5 min | Page on-call (Sentry alert rule) |
| Webhook signature failures | > 10 `accepted: false` in 1 min | Page on-call (Better Stack alert on log pattern) |
| Auth failures | > 20 in 5 min | Notify (possible credential stuffing) |
| PostHog signup funnel drop | > 20% WoW | Review in PostHog funnel report |

---

## env.example reference

All observability vars are documented in `.env.example` at the repo root. See the `# Observability` section.
