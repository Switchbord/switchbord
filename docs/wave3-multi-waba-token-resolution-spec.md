# Wave 3 — Multi-WABA Runtime Token Resolution (design + build spec)

Repo: /root/sb2-vercel-analytics  Branch: feat/wave3-multi-waba-token-resolution
Graph version: reference META_GRAPH_API_VERSION / resolveProviderApiVersion() — never hardcode.
Git identity: Max Lenarciak <max@lenarciak.net>. Squash-merge. Release version = ROOT package.json only.

## Problem
Runtime send/template/media/interactive/dispatch paths resolve ONE workspace-level
secret `meta-access-token` (via `readWorkspaceSecret`/`resolveWorkspaceSecret`).
A workspace can now own multiple WABAs (Embedded Signup, Wave 1/2). The onboarding
exchange route writes each newly-connected WABA's token into the SAME
`meta-access-token` binding, so a second WABA overwrites the first — sends for the
first WABA then use the wrong token. Wave 3 makes token resolution per-channel/WABA.

## Chosen design — credential_secret_kind indirection (NO vault cache/RPC changes)
`whatsapp_provider_accounts.credential_secret_kind` already exists (BORD-579) and
points at WHICH secret kind holds that WABA's token. The vault read path is keyed
by `(workspace_id, secret_kind)` — distinct kinds are already fully isolated by the
cache + RPC, so we do NOT touch the vault cache/singleflight/RPC machinery.

- The DEFAULT provider account keeps `credential_secret_kind = 'meta-access-token'`
  → identical behavior to today (single-WABA workspaces unchanged, zero risk).
- ADDITIONAL WABAs in the same workspace get a distinct slot kind
  (`meta-access-token-2` .. `meta-access-token-8`) and their token is stored there.
- Resolution: channel → provider account → credentialSecretKind →
  readWorkspaceSecret({kind: credentialSecretKind}) with fallback to
  'meta-access-token' then env WHATSAPP_META_ACCESS_TOKEN.

8 slots is far beyond realistic per-workspace WABA counts; expandable later.

## Schema / migration  (supabase/migrations/<next_ts>_meta_access_token_waba_slots.sql)
1. Extend `app_private.workspace_secret_bindings.secret_kind` CHECK to add
   'meta-access-token-2'..'meta-access-token-8'. Base the new list on the MOST
   RECENT migration touching `workspace_secret_bindings_secret_kind_check` (grep
   for it; currently the 20260619 meta-phone-pin migration) — include ALL current
   kinds + the 7 new slot kinds. begin;/commit;.
2. After: note `pnpm --filter @repo/database generate:types` in PR body.

## Domain union  (packages/domain/src/types.ts)
Add `'meta-access-token-2' | ... | 'meta-access-token-8'` to `WorkspaceSecretKind`
with a comment. Then fix the exhaustive maps that will break typecheck:
- packages/database/src/vault-store.ts `workspaceSecretNames` (add labels for each).
- apps/app/components/provider-secrets-panel.tsx — TWO `Record<WorkspaceSecretKind,...>`
  useState maps (formValues + credStates). NOTE: the panel renders a row per kind;
  the WABA-slot kinds are internal/not operator-editable, so DON'T add UI rows for
  them — instead change those maps to `Partial<Record<WorkspaceSecretKind,...>>` if
  that's clean, OR add the slot keys with empty/default values but exclude them from
  the rendered credential list (preferred: keep them out of the visible CREDENTIALS
  array; only satisfy the Record type). Verify the panel still renders only the
  operator-facing kinds. Grep `Record<WorkspaceSecretKind` repo-wide for any other map.

## Constants  (packages/database/src/adapters/provider-accounts.ts)
Add:
- `WABA_TOKEN_SLOT_KINDS = ['meta-access-token-2',...,'meta-access-token-8'] as const`
- `DEFAULT_WABA_TOKEN_KIND = 'meta-access-token'` (already WHATSAPP_PROVIDER_ACCOUNT_CREDENTIAL_KIND)
- helper `allocateWabaTokenSlotKind(existingKinds: string[]): WorkspaceSecretKind`
  → returns the first slot kind not already used by another provider account in the
  workspace; throws a clear error if all slots exhausted.

## Resolver  (new: packages/database/src/adapters/provider-accounts.ts export)
`resolveChannelAccessToken(admin, input: { workspaceId, channelId } | { workspaceId, channel })`
→ Promise<string | undefined>:
  1. Resolve provider account for the channel via resolveWhatsappProviderAccountForChannel
     (already exists; auto-heals provider_account_id). If null → fall back to
     workspace 'meta-access-token'.
  2. kind = providerAccount.credentialSecretKind || 'meta-access-token'.
  3. token = readWorkspaceSecret({ workspaceId, kind, fallbackValue: env.WHATSAPP_META_ACCESS_TOKEN }).
     If kind !== 'meta-access-token' and token missing, FALL BACK to
     readWorkspaceSecret({ kind: 'meta-access-token', ... }) before env — defensive for
     accounts whose slot wasn't populated yet.
  4. Return token (caller handles missing → fail dispatch as today).
Keep it dependency-light; accept an already-loaded channel row to avoid a refetch in
the hot send path (messages.ts already has `channel`).

## Wire-in (replace the workspace-token read with the resolver, preserving fail-loud)
Hot paths that currently do `readWorkspaceSecret({kind:'meta-access-token', fallbackValue: env.WHATSAPP_META_ACCESS_TOKEN})`
and HAVE channel context:
- packages/database/src/adapters/messages.ts (dispatchMessageViaMetaInSupabase — has `channel`)
- packages/database/src/adapters/media-messages.ts
- packages/database/src/adapters/interactive-messages.ts
- packages/database/src/adapters/templates.ts (template send path — confirm channel context)
- campaign dispatch (packages/database/src/adapters/campaigns.ts — uses channel per recipient)
For each: if a channel row is in scope, call resolveChannelAccessToken with it; else
keep the workspace-level read (webhook ingestion, validation, ads, billing, capi,
ctwa-enrichment, mm-api intent do NOT send on behalf of a specific WABA channel or
are workspace-scoped — LEAVE THOSE on the workspace token). Do NOT change:
webhook.ts, meta-ads-credentials.ts, meta-campaign-comparison.ts, meta-capi-dispatch.ts,
ctwa-attribution-enrichment.ts, whatsapp-billing-ingest.ts, validate-ids, mm-api/intent.
(Those are workspace/ads-scoped or read-only enrichment.)

## Onboarding exchange route  (apps/app/app/api/onboarding/meta/exchange/route.ts)
After importing the phone (which ensures the provider account), decide the token kind:
- If this WABA's provider account IS the workspace default (is_default true / first
  account / credential_secret_kind already 'meta-access-token') → store token under
  'meta-access-token' (current behavior).
- Else allocate a slot kind via allocateWabaTokenSlotKind over the workspace's other
  accounts, store the token under that kind, and persist credential_secret_kind on the
  provider account row.
Implement a small adapter `setProviderAccountCredentialKind(admin,{workspaceId,
providerAccountId,kind})` + read the provider account for the imported channel to get
its id/default status. Keep secret-leak invariants (never log/return token).

## Tests
- provider-accounts: resolveChannelAccessToken — default account → 'meta-access-token';
  non-default with slot kind → slot token; missing slot → falls back to workspace token;
  no provider account → workspace token. allocateWabaTokenSlotKind — picks first free,
  throws when exhausted.
- A messages dispatch test asserting the resolver is used with the channel (if existing
  dispatch tests mock readWorkspaceSecret, update them).
- exchange route: second WABA in a workspace stores under a slot kind + sets
  credential_secret_kind; first/default WABA stores under 'meta-access-token'.

## Verify
pnpm --filter @repo/domain typecheck; pnpm --filter @repo/database typecheck + test;
app route test; `pnpm lint` (biome check . from ROOT) before push; squash-merge with
PR title '— vX.Y.Z' (bump ROOT package.json + apps/app to the same next patch + CHANGELOG).
Migration validate: the validate-migrations CI job checks ordering.
