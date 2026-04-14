Alpha Observability Runbook — Switchbord (BORD-95)
==================================================

This document describes how to wire up the three observability layers for a
Switchbord deployment: PostHog product analytics, Sentry error tracking, and
Better Stack log ingestion.  All integrations are optional — the app degrades
gracefully if env vars are absent.


1. PostHog Product Analytics
-----------------------------

Required env vars (Vercel / Railway):

  NEXT_PUBLIC_POSTHOG_KEY   — Project API key, starts with "phc_"
                              (Settings > Project > Project API key)
  NEXT_PUBLIC_POSTHOG_HOST  — Ingest host, e.g. https://eu.i.posthog.com
                              Use a custom reverse-proxy host to avoid ad-blockers.

Instrumented events (server-side, via @repo/analytics/server):

  workspace_created   — fires on POST /api/workspaces after the DB record is
                        created.  Properties: workspaceId, workspaceName,
                        workspaceSlug.

  message_sent        — fires on POST /api/inbox/conversations/:id/messages after
                        the outbound message is appended.  Properties: sendMode,
                        hasTemplate (boolean).

  user_authenticated  — fires on GET /auth/callback after a successful Supabase
                        code exchange.  Properties: provider.

  user_signed_up      — fires on GET /auth/callback when the session timestamps
                        indicate a brand-new account (created_at == last_sign_in_at
                        within a 10-second window).  Properties: provider.

Setup steps:
  1. Create a PostHog project at https://posthog.com (or self-host).
  2. Copy the Project API key and ingest host.
  3. Add the two env vars to Vercel (or your Railway app service).
  4. Redeploy — events will appear in PostHog Live Events within seconds.


2. Sentry Error Tracking
--------------------------

Required env vars:

  NEXT_PUBLIC_SENTRY_DSN  — DSN from Sentry project Settings > Client Keys
  SENTRY_ORG              — Sentry organisation slug (for source-map uploads)
  SENTRY_PROJECT          — Sentry project slug
  SENTRY_AUTH_TOKEN       — Internal integration token with project:releases
                            and org:read scopes (used by @sentry/nextjs webpack
                            plugin at build time to upload source maps)

Setup steps:
  1. Create a Sentry project (Platform: Next.js).
  2. Copy the DSN from Settings > Client Keys > DSN.
  3. Generate an Auth Token at https://sentry.io/settings/auth-tokens/ with
     the scopes listed above.
  4. Add all four vars to Vercel (plain vars, mark SENTRY_AUTH_TOKEN as secret).
  5. Redeploy — Sentry will capture unhandled exceptions and Next.js server
     errors automatically via the onRequestError hook in instrumentation.ts.

Verify:
  Trigger a deliberate runtime error in a dev deployment and confirm it appears
  in Sentry Issues within ~30 seconds.


3. Better Stack Log Drains
----------------------------

Better Stack ingests structured JSON log lines produced by the pino logger
exported from packages/observability/pino-logger.ts.

3a. Vercel Log Drain
  1. Go to Vercel Dashboard > (your project) > Settings > Log Drains.
  2. Click "Add Drain".
  3. Select source: "All" (or limit to Production).
  4. Delivery format: "JSON".
  5. Endpoint URL: paste your Better Stack HTTP source URL
     (Sources > Create source > Node.js / JSON > copy the ingest URL).
  6. Click "Add Drain" to save.

  No additional env var is needed for the Vercel drain — Vercel pushes all
  stdout/stderr to the drain endpoint automatically.

3b. Railway Worker Log Drain
  1. In Better Stack, create a new Source (type: Docker / Railway).
  2. Copy the Source Token shown after creation.
  3. In Railway, open the worker service > Variables:
       BETTERSTACK_SOURCE_TOKEN = <paste token>
       BETTERSTACK_URL          = https://in.logs.betterstack.com  (default ingest)
  4. Railway does not have a native log drain UI yet.  Instead, configure the
     pino transport in packages/observability/pino-logger.ts (see the TODO
     comment in that file) once @logtail/pino is installed:

       pnpm add --filter @repo/observability @logtail/pino

     Then redeploy the worker — logs will be forwarded to Better Stack in real
     time via the pino transport.

3c. Enable the @logtail/pino transport (TODO — BORD-95 follow-up)
  Currently packages/observability/pino-logger.ts contains the transport config
  but falls back to stdout when @logtail/pino is not installed.  To activate:

    1. pnpm add --filter @repo/observability @logtail/pino
    2. Ensure BETTERSTACK_SOURCE_TOKEN and BETTERSTACK_URL are set in Railway.
    3. Uncomment / verify the transport block in pino-logger.ts.
    4. Redeploy.


4. Recommended Alerts
-----------------------

Configure the following alerts in Better Stack (Alerts > Create alert) or
Sentry (Alerts > New Alert Rule):

  5xx spike
    Condition : HTTP status >= 500 count > 5 in any 5-minute window
    Channel   : PagerDuty / Slack #incidents
    Rationale : Catches regressions in API routes and webhook handlers early.

  Webhook signature failures
    Condition : log message matches "signature_verification_failed" count > 10
                in any 1-minute window
    Channel   : Slack #security
    Rationale : High rate of bad signatures may indicate a replay attack or a
                misconfigured third-party integration.

  Auth failures
    Condition : log message matches "auth_callback_failed" OR Sentry event
                "unauthenticated" count > 20 in any 5-minute window
    Channel   : Slack #ops
    Rationale : Sustained auth failures can indicate a bot-driven credential
                stuffing attack or a broken auth configuration.

  PostHog funnel drop (product)
    In PostHog: Funnels > user_signed_up → workspace_created → message_sent
    Alert when conversion rate drops > 20% week-over-week.
    Rationale : Early signal that onboarding or core messaging UX is broken.


5. Local development
---------------------

You do NOT need PostHog, Sentry, or Better Stack credentials for local dev.
All three integrations check for their env vars and skip initialisation when
absent.  To test locally with real credentials, copy .env.example to .env.local
and fill in the relevant keys.  Never commit real credentials.
