# Switchbord Packages

Shared code consumed by the apps in this monorepo.

Every directory in `packages/` should be declared as a workspace member in
`pnpm-workspace.yaml` at the repo root. Packages not in the workspace are
"orphan" packages that pnpm does not track — their dependencies are not
installed, they cannot be imported via `@repo/<name>`, and their presence
is a source of confusion. The last next-forge orphans (`cms`,
`collaboration`, `internationalization`, `notifications`, `webhooks`, plus
`apps/email` and `apps/studio`) were removed in v0.18.222.

## Active packages

| Package | Purpose |
|---------|---------|
| `@repo/ai` | LLM provider abstraction + prompt helpers. |
| `@repo/analytics` | PostHog + Google Analytics integration. |
| `@repo/auth` | Supabase SSR auth helpers + middleware. |
| `@repo/database` | Typed Supabase client, domain adapters, outbox primitives. |
| `@repo/design-system` | UI primitives, Radix/Tailwind, shared components (inc. PhoneInput). |
| `@repo/domain` | Pure domain types shared across apps and database. |
| `@repo/email` | Transactional email rendering (Resend). |
| `@repo/feature-flags` | Vercel Flags wrapper with Toolbar support. |
| `@repo/next-config` | Shared Next.js config + bundle analyzer wiring. |
| `@repo/observability` | Sentry + BetterStack + structured logger (`log.info/warn/error`). |
| `@repo/realtime` | Supabase Realtime channel helpers. |
| `@repo/security` | Arcjet (Shield, detectBot, tokenBucket) + Nosecone CSP middleware. |
| `@repo/seo` | Shared SEO metadata helpers. |
| `@repo/storage` | S3 / MinIO uploader + signed URLs. |
| `@repo/typescript-config` | Shared `tsconfig.json` presets. |
| `@repo/whatsapp` | Meta Cloud API client + template helpers. |

## Rate limiting — where it lives

Rate limiting in Switchbord is handled entirely by **`@repo/security`**
which wraps [Arcjet](https://arcjet.com). Four distinct security profiles
are exported from `@repo/security`:

| Function | Algorithm | Keyed on | Use |
|----------|-----------|----------|-----|
| `secure()` | Shield WAF + bot detection | `ip.src` | General anti-bot / WAF guard |
| `secureWebhook()` | Shield + fixedWindow(100/60s) | `ip.src` | Inbound webhooks (Meta, Resend) |
| `securePublicApi()` | Shield + detectBot + slidingWindow(60/60s) | `ip.src` | Public `/api/v1/*` reads |
| `secureApiWithWorkspaceLimit()` | tokenBucket (rpm configurable) | `workspaceId` | Authenticated `/api/v1/*` writes |

Every Arcjet deny decision is logged via `@repo/observability/log` so
violations are visible in Sentry and BetterStack.

### Why we deleted `@repo/rate-limit`

The original next-forge template shipped with `@repo/rate-limit`, a thin
wrapper around `@upstash/ratelimit` + `@upstash/redis`. It was never
imported anywhere in this repo and was not a declared workspace member.
Its intended role (durable per-user long-window quotas) is not needed at
our current scale — Arcjet's tokenBucket per-workspace covers burst
protection, and we don't yet have usage-based billing or fair-use quotas
that would require a long-term distributed counter.

### When to revisit

Reintroduce durable Redis-backed quota enforcement if/when:

- Usage-based billing ships (requires enforcing daily/monthly send caps
  per workspace regardless of how many instances serve traffic)
- Plan tiers with hard WhatsApp send limits (e.g. "Free tier: 1,000
  outbound messages/day") — Arcjet's in-memory bucket cannot track
  24-hour windows reliably
- Fair-use policies across multiple dimensions (e.g. per-workspace AND
  per-conversation AND per-template)

When that day comes: either reintroduce a package modeled on the
next-forge reference (`@upstash/ratelimit` sliding window keyed on
workspace_id + metric), or build it into `@repo/security` as
`secureApiWithDurableQuota()`. The latter is probably simpler because
it can reuse the existing Arcjet decision-logging plumbing.
