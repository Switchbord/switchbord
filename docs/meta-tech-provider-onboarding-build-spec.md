# Wave 1 Build Spec — Meta Tech Provider Onboarding (Embedded Signup + 3 paths)

Repo: `/root/sb2-vercel-analytics`  Branch: `feat/meta-tech-provider-onboarding`
Package manager: pnpm@10.31.0  Graph version: reference `META_GRAPH_API_VERSION` / `resolveProviderApiVersion()` (currently v25.0) — NEVER hardcode.
Git identity: Max Lenarciak <max@lenarciak.net>.

## Three onboarding paths (the product shape)
- **(a) BYOK / manual token** — existing `/welcome` flow. Operator pastes a System User token. ALWAYS AVAILABLE (esp. self-hosted). Untouched in Wave 1.
- **(b) Onboard-with-us** — Embedded Signup popup creates a NEW WABA+phone owned by the client, shared to our app. We exchange code→token, subscribe app, register phone.
- **(c) Migrate existing WABA** — client already has a WABA; Embedded Signup (or a share flow) attaches their existing WABA+number to our app. Same backend exchange, but phone may already be registered; `register` is idempotent-ish (handle "already registered" gracefully).

Paths (b) and (c) BOTH flow through the same backend exchange route and differ mainly in UI copy + whether we call `addWabaPhoneNumber`/verify (new number) vs just `subscribed_apps`+`register` (existing). Wave 1 builds the shared backend; Wave 2 builds the UI that picks the path.

## Reusable building blocks already in the repo (DO NOT reinvent)
- `@repo/whatsapp` (`packages/whatsapp/`):
  - `registerPhoneNumberForCloudApi({ phoneNumberId, accessToken, pin, apiVersion?, fetchFn? })` — POST {phone}/register.
  - `listWabaPhoneNumbers`, `addWabaPhoneNumber`, `requestPhoneNumberVerificationCode`, `verifyPhoneNumberCode`.
  - `MetaPhoneNumberApiError` (carries httpStatus, code, subcode, fbtraceId, raw) — REUSE this error shape/pattern.
  - `resolveProviderApiVersion(env?)`, `META_GRAPH_API_VERSION`, `validateWabaId`, `validatePhoneNumberId`.
- `@repo/database`:
  - `storeWorkspaceSecret({ workspaceId, actorUserId?, kind, secret })` — kind is `WorkspaceSecretKind` (currently `'meta-access-token' | 'webhook-signing-secret' | 'meta-verify-token'`). Writes Vault + `app_private.workspace_secret_bindings`.
  - `resolveWorkspaceSecret(kind, workspaceId)` / `readWorkspaceSecret`.
  - `updateChannelSettings({ workspaceId, displayName, isActive, phoneNumberId, wabaId, phoneNumberE164?, marketingSendMode?, mmApiMessageActivitySharing? })` — canonical channel upsert. Returns SettingsOverview.
  - `importMetaPhoneNumberForWorkspace({ workspaceId, phoneNumberId, wabaId?, displayName?, channelType?, isActive? })` — already populates provider_accounts + channels (backbone of migrate path).
  - `listWhatsappProviderAccountsForWorkspace(workspaceId)`.
  - `channels` already has `provider_account_id`; `whatsapp_provider_accounts` table exists (migration 20260513000000).
- Auth: `apps/app/lib/settings-auth.ts` → `requireChannelConfigAccess()` returns `{ workspaceId, userId }`; `requireWorkspaceFeatureAccess(feature)`.
- Telemetry: `public.onboarding_events(workspace_id, user_id, step_name, metadata)` — insert via admin client (best-effort, swallow errors), matching `apps/app/app/api/welcome/phones/route.ts` POST.
- Feature flag convention: a `apps/app/lib/<feature>-flags.ts` exporting a `NEXT_PUBLIC_*_ENABLED` constant + resolver reading BOTH server and `NEXT_PUBLIC_` env (see `lib/gb-travio-client-context.ts`, `lib/inbox-flow-response-flags.ts`).

## Env keys to add (packages/database/keys.ts DatabaseKeys + keys())
Server-only (NEVER NEXT_PUBLIC):
- `META_APP_ID`, `META_APP_SECRET`, `META_CONFIG_ID`, `META_CONFIG_ID_MM` (optional 2nd ES config incl. Marketing Messages).
Browser-safe:
- `NEXT_PUBLIC_META_APP_ID`, `NEXT_PUBLIC_META_CONFIG_ID`, `NEXT_PUBLIC_META_CONFIG_ID_MM` (optional), `NEXT_PUBLIC_META_GRAPH_VERSION` (default to META_GRAPH_API_VERSION), `NEXT_PUBLIC_EMBEDDED_SIGNUP_ENABLED`.
KEY-LEAK RULE: `META_APP_SECRET` must never be sent to the browser, logged, or returned in any API response. Compute `appsecret_proof = HMAC-SHA256(access_token, app_secret)` server-side; attach to Graph calls.

## New module: packages/whatsapp/onboarding.ts  (Wave 1a)
Pure, fetch-injectable, fully unit-tested. Mirror phone-numbers.ts conventions (graphUrl, requestJson, MetaPhoneNumberApiError-style error → call it `MetaOnboardingApiError`).
Functions:
1. `appSecretProof(accessToken, appSecret): string` — node:crypto HMAC-SHA256 hex.
2. `exchangeEmbeddedSignupCode({ code, appId, appSecret, apiVersion?, fetchFn? }): Promise<{ accessToken: string; tokenType?: string; expiresIn?: number }>`
   - GET `/{ver}/oauth/access_token?client_id={appId}&client_secret={appSecret}&code={code}`.
   - Surface Meta error verbatim on failure.
3. `debugToken({ inputToken, appId, appSecret, apiVersion?, fetchFn? }): Promise<DebugTokenResult>`
   - GET `/{ver}/debug_token?input_token={t}&access_token={appId}|{appSecret}`.
   - Return granular_scopes, scopes[], app_id, is_valid, expires_at, data_access_expires_at, and `grantedWabaIds` (parse granular_scopes for whatsapp_business_management target_ids).
4. `getWabaDetails({ wabaId, accessToken, appSecret, apiVersion?, fetchFn? })` — GET `/{waba}?fields=id,name,currency,timezone_id,message_template_namespace,owner_business_info` with appsecret_proof.
5. `subscribeAppToWaba({ wabaId, accessToken, appSecret, overrideCallbackUri?, verifyToken?, apiVersion?, fetchFn? })` — POST `/{waba}/subscribed_apps` (body includes override_callback_uri + verify_token when provided, for per-WABA webhook routing).
6. `listSubscribedApps(...)` — GET `/{waba}/subscribed_apps` (verify our app is subscribed; idempotency check).
All functions: appsecret_proof on every call that takes a user/business token; never log token or secret; throw `MetaOnboardingApiError` with code/subcode/fbtraceId.
Export everything from `packages/whatsapp/index.ts`.
Tests: `packages/whatsapp/onboarding.test.ts` — mock fetch, cover success + Meta-error + scope-mismatch + appsecret_proof determinism.

## New route: apps/app/app/api/onboarding/meta/exchange/route.ts  (Wave 1b)
POST. Auth: `requireChannelConfigAccess()` → { workspaceId, userId }.
Gate behind feature flag (server side): if `META_APP_ID`/`META_APP_SECRET` unset OR flag disabled → 404/`{error:"embedded_signup_disabled"}`.
Body zod schema: `{ code: string; wabaId: string; phoneNumberId: string; path: "onboard" | "migrate"; includeMarketingMessages?: boolean }`.
Steps (all server-side, surface Meta errors verbatim, never leak secret):
1. exchangeEmbeddedSignupCode(code) → businessToken.
2. debugToken(businessToken) → confirm is_valid, scopes include whatsapp_business_management + whatsapp_business_messaging. REJECT (403 `{error:"insufficient_scopes", detail}`) if missing.
3. **Trust boundary**: verify client-supplied wabaId is in debugToken.grantedWabaIds. If grantedWabaIds is empty/unavailable, fall back to getWabaDetails(wabaId) succeeding under the token. REJECT (`{error:"waba_not_granted"}`) on mismatch. Do NOT persist client-supplied ids without server confirmation.
4. getWabaDetails(wabaId) → authoritative display name.
5. listWabaPhoneNumbers(wabaId, businessToken) → confirm phoneNumberId belongs to this WABA + get display_phone_number/verified_name. REJECT `{error:"phone_not_in_waba"}` on mismatch.
6. Generate a 6-digit numeric PIN (crypto.randomInt). registerPhoneNumberForCloudApi({ phoneNumberId, accessToken: businessToken, pin }). On Meta "already registered"/2FA-mismatch error in migrate path, capture but DON'T hard-fail if subscription+token succeed (flag `phoneRegistered:false` in response + telemetry). Store PIN as a new secret kind `meta-phone-pin` (see migration below) so re-register works.
7. Build override callback URI: `${API_BASE}/webhooks/meta?w=${workspaceId}` (API_BASE from existing config; check how welcome step 3 builds it). Generate per-workspace verify token (crypto random) — store as `meta-verify-token` via storeWorkspaceSecret. subscribeAppToWaba({ wabaId, accessToken: businessToken, overrideCallbackUri, verifyToken }).
8. storeWorkspaceSecret({ workspaceId, actorUserId: userId, kind: "meta-access-token", secret: businessToken }).
9. importMetaPhoneNumberForWorkspace({ workspaceId, phoneNumberId, wabaId, displayName: verifiedName||wabaName, isActive: true }) OR updateChannelSettings(...) — pick the one that also sets provider_account_id + default channel. Prefer importMetaPhoneNumberForWorkspace (it owns provider_accounts). If marketing messages requested, set marketingSendMode appropriately via updateChannelSettings follow-up.
10. Best-effort onboarding_events insert (step_name: "embedded_signup_completed", metadata: { wabaId, phoneNumberId, path }).
11. Return `{ channelId?, wabaId, phoneNumberId, displayName, phoneRegistered: boolean, marketingMessagesEnabled: boolean }`. NEVER return the token, PIN, secret, or appsecret_proof.
Idempotency: re-running with same (workspaceId, wabaId, phoneNumberId) updates rather than duplicates (provider_accounts unique index + storeWorkspaceSecret upsert already handle this).
Error handling: mirror welcome/phones route (unauthenticated→401, forbidden→403, captureException + 500). Meta errors → 502 with `{error, detail}` (detail = sanitized Meta message, NO token).
Tests: `apps/app/app/api/onboarding/meta/exchange/route.test.ts` — mock @repo/whatsapp + @repo/database, cover: happy onboard, happy migrate, insufficient_scopes, waba_not_granted, phone_not_in_waba, already-registered-migrate, secret never in response.

## Migration: supabase/migrations/<NEXT_TS>_meta_phone_pin_secret_kind.sql  (Wave 1b)
Next timestamp AFTER 20260612120000 — use e.g. `20260619000000_meta_phone_pin_secret_kind.sql`.
ALTER the `app_private.workspace_secret_bindings.secret_kind` CHECK constraint to add `'meta-phone-pin'`. Follow the exact pattern used by `20260523000001_gb_agent_connector_secret_kind.sql` / the LLM secret-kind migrations (drop+recreate check, or add value). Also add `'meta-phone-pin'` to the `WorkspaceSecretKind` TS union in packages/database (find where WorkspaceSecretKind is defined). After migration, note in PR body: run `pnpm --filter @repo/database generate:types`.

## Exact facts confirmed from the codebase
- Callback base: `const apiBase = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3002").replace(/\/$/, ""); const webhookUrl = `${apiBase}/webhooks/meta?w=${workspaceId}`;` (see apps/app/app/welcome/page.tsx:62-65). Use this exact construction for overrideCallbackUri.
- `WorkspaceSecretKind` union lives in `packages/domain/src/types.ts` line ~621. Current members: meta-access-token, webhook-signing-secret, meta-verify-token, openai-api-key, anthropic-api-key, openrouter-api-key, elevenlabs-api-key, groq-api-key, gb-agent-tool-surface-token, widget-identity-secret, meta-ads-token. ADD `"meta-phone-pin"` to this union.
- Secret-kind migration pattern: drop constraint `workspace_secret_bindings_secret_kind_check` then re-add with the FULL list (see 20260523000001). IMPORTANT: the constraint list has drifted from the TS union — your new migration's `secret_kind in (...)` list MUST include ALL current kinds (incl. `meta-ads-token`, `widget-identity-secret`) PLUS `meta-phone-pin`. Grep the latest migration that touched this constraint to get the authoritative current list before writing yours; do not copy the stale 20260523 list verbatim.
- `requireChannelConfigAccess()` is imported from `@/lib/settings-auth` in welcome/phones route.

## Conventions
- TypeScript strict, readonly inputs, no `any`. Match existing file style (tabs).
- Validate with zod where bodies are parsed.
- Run `pnpm --filter <pkg> test` for touched packages; `pnpm --filter @repo/whatsapp lint`. Type-check with `pnpm --filter ... typecheck` if available.
- Do NOT touch the existing /welcome manual flow in Wave 1.
