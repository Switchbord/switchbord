# Meta Tech Provider Onboarding — QA & Go-Live Plan

Branch: `feat/meta-tech-provider-onboarding`
Backend: Wave 1 (commit 51e01ffe) · Client: Wave 2 (commit fb2b3c06)
QA WhatsApp test number: the maintainer's own number (+39 3XX XXX XXXX; not stored in the repo)

## What shipped (code-complete, behind a flag, OFF by default)
- Server route `POST /api/onboarding/meta/exchange` — code→token exchange,
  scope/WABA trust checks, phone register (autogen PIN), per-WABA webhook
  subscription, token persistence, provider-account + channel import. 12 tests.
- `@repo/whatsapp/onboarding.ts` — Graph helpers w/ appsecret_proof. 21 tests.
- New secret kind `meta-phone-pin` (migration 20260619000000).
- Client `EmbeddedSignupCard` + `OnboardingPathChooser` (3 paths) gated by
  `NEXT_PUBLIC_EMBEDDED_SIGNUP_ENABLED`.

## Three onboarding paths (product)
- (a) BYOK token — existing manual wizard. ALWAYS on (incl. self-hosted).
- (b) Onboard with us — Embedded Signup, new WABA+number.
- (c) Migrate existing WABA — Embedded Signup, attach existing number.

## Prerequisites — Meta side (one-time, platform)
Tech Provider status: GRANTED (per Max). Remaining app-review may be needed for
advanced access to scopes. Verify in App Dashboard → App Review → Permissions:
- `whatsapp_business_management` — advanced access
- `whatsapp_business_messaging` — advanced access
- `business_management` — advanced access (to read client businesses/WABAs)
Then create an **Embedded Signup configuration** (App Dashboard → WhatsApp →
Embedded Signup / Configurations) → copy its **config_id**. Create a second
config WITH Marketing Messages enabled if you want path (b/c) to offer it →
that's `META_CONFIG_ID_MM`. Configure the App-level webhook callback to the
API `/webhooks/meta` and subscribe to `messages`, `message_template_status_update`,
`account_update`, `phone_number_quality_update`.

## Env to set (Vercel: app + api projects; never commit secrets)
Server-only (app project, and api where it terminates webhooks):
```
META_APP_ID=<app id>
META_APP_SECRET=<app secret>            # NEVER NEXT_PUBLIC, never logged
META_CONFIG_ID=<embedded signup config id>
META_CONFIG_ID_MM=<config id with Marketing Messages>   # optional
```
Browser-safe (app project):
```
NEXT_PUBLIC_META_APP_ID=<app id>
NEXT_PUBLIC_META_CONFIG_ID=<config id>
NEXT_PUBLIC_META_CONFIG_ID_MM=<mm config id>            # optional
NEXT_PUBLIC_META_GRAPH_VERSION=v25.0                    # MUST match @repo/whatsapp META_GRAPH_API_VERSION
NEXT_PUBLIC_EMBEDDED_SIGNUP_ENABLED=1                   # flip to enable the chooser
```
Note: `NEXT_PUBLIC_META_GRAPH_VERSION` should always be set explicitly to stay
in lockstep with the canonical server version (the client falls back to "v25.0"
only as a default). When the repo bumps META_GRAPH_API_VERSION, bump this too.

## DB migration
Apply `supabase/migrations/20260619000000_meta_phone_pin_secret_kind.sql` to the
target DB, then `pnpm --filter @repo/database generate:types` if types are
checked in. (Adds `meta-phone-pin` to the secret-kind constraint.)

## Pre-deploy verification (already green locally)
```
pnpm --filter @repo/whatsapp test         # 219 pass (21 onboarding)
cd apps/app && pnpm exec vitest run app/api/onboarding/meta/exchange/route.test.ts   # 12 pass
pnpm --filter @repo/whatsapp typecheck && pnpm --filter @repo/database typecheck && pnpm --filter @repo/domain typecheck
pnpm exec biome check <touched files>     # clean
```

## Live QA script (staging first, then prod)
Pre: deploy branch to a preview with the env above + flag ON, migration applied.

1. **Flag-off safety**: with `NEXT_PUBLIC_EMBEDDED_SIGNUP_ENABLED` unset, load
   `/welcome` → confirm ONLY the existing manual wizard renders (no chooser).
   This proves self-hosted/BYOK is unaffected.
2. **Flag-on chooser**: set flag, reload `/welcome` → 3 cards appear.
3. **Path (b) onboard-with-us** (use a NEW test number, NOT the QA test number if
   it's already on a WABA — for a fresh number use a spare SIM/number):
   - Click "Onboard with us" → "Continue with Meta" → Embedded Signup popup.
   - Complete: pick/create business, create WABA, add the number, verify via SMS.
   - Popup closes → card shows "Connecting…" → "Connected" with the WABA id.
   - Verify server-side: a `whatsapp_provider_accounts` row + `channels` row for
     the workspace; `meta-access-token`, `meta-verify-token`, `meta-phone-pin`
     bindings exist in `app_private.workspace_secret_bindings`.
   - Verify webhook: send a WhatsApp message TO the new number from the QA test
     number → confirm a `webhook_events` row (topic `messages`) appears scoped to
     the workspace (the `?w=` override callback is working).
4. **Path (c) migrate** with **the QA test number's** existing WABA (if that
   number is already a registered WhatsApp Business number under a business you
   control): click "Migrate existing WhatsApp account" → Meta popup → select the
   existing WABA + number → expect "Connected". If the number is already
   registered, `phoneRegistered:false` is expected and the UI shows the "finish
   registration in Settings" note — that's correct, not a failure.
5. **Send test**: from the connected channel, send the `hello_world` template (or
   use the existing welcome test-send step) to the QA test number → confirm the
   message arrives on WhatsApp. Reply → confirm inbound lands in `/inbox`.
6. **Error paths** (sanity): replay an expired `code` → expect a clean
   `code_exchange_failed` 502 with Meta's message, no token in the response.

## Security checks to confirm in prod logs
- No `META_APP_SECRET`, business token, PIN, or verify token in any Vercel log,
  Sentry event, or API response body. (Route asserts this; spot-check anyway.)
- `appsecret_proof` is attached on Graph calls (debug via a 1-off Graph call if a
  call returns `(#100)`/proof error).

## Known follow-ups (Wave 3+)
- Multi-WABA runtime token resolution via `channels.provider_account_id` (today
  runtime still uses the single workspace `meta-access-token`; onboarding writes
  the most-recent WABA's token there, so multiple WABAs in one workspace will
  collide on the token until Wave 3).
- Daily `debug_token` revalidation job + rotation UI.
- Coexistence (number already in the WhatsApp consumer/Business app) — open
  question; current migrate path tolerates already-registered but does not run
  the coexistence handshake.
- Wire the Embedded Signup success CTA into the existing test-send step instead
  of just linking to /inbox.
