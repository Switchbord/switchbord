# Insights Page Build-Out Plan

Status: Draft for review
Author: Hermes (chief of staff)
Date: 2026-06-08
Scope: `app.switchbord.ai/insights` (`apps/app/app/insights/page.tsx` + `apps/app/components/insights-workspace.tsx`)

---

## 1. Where we are today (BORD-215 Phase 1 MVP)

The `/insights` page already exists and ships four tabs:

| Tab | Source helper | What it shows |
| --- | --- | --- |
| Overview | `getMessagingFunnel` / `getMessagingTrend` / `getLlmSpend*` / `getCtwaAttribution` | 5 tiles + 14d line chart |
| Messaging | `getMessagingFunnel` (7d) + `getMessagingTrend` (14d) | funnel counts + line chart |
| Meta ads | `getCtwaAttributionBySource` (30d) | first-touch CTWA table keyed by `sourceType:sourceId` |
| AI spend | `getLlmSpendBy{Model,Source}` (7d) | two bar charts + token table |

Hard limitations of the current page:

1. **No channel selector.** All queries are `workspace_id`-scoped only. A workspace with multiple WhatsApp numbers (channels) cannot drill into one. The user explicitly wants a per-channel dropdown with a settable default (e.g. GB's WhatsApp number).
2. **Fixed windows** (7d / 14d / 30d hardcoded). No date range / calendar selector.
3. **No billing/charges breakdown.** The "Approximate Total Charges / Marketing / Utility / Service / Free" matrix the user pasted (Meta's WhatsApp Manager Insights) does not exist anywhere. We have raw `messaging_events` but no pricing-category rollup.
4. **CTWA "Meta ads" tab is opaque.** It shows `sourceId` (an opaque Meta referral id) + URL/headline. It does NOT resolve `meta_ad_name` / `meta_campaign_name`, does NOT break down by day, and does NOT let you compare aggregate numbers across Meta campaigns. The richer `conversation_attributions` table (with `meta_campaign_id/name`, `meta_adset_id/name`, `meta_ad_id/name`) and `campaign_mm_metrics` table both EXIST but are not read by this page and not enriched.
5. **No "source of conversation" view at all.** The user's #1 ask — organic inbound vs campaign response vs Meta ad — has no surface. The data to derive it exists (`conversations.campaign_id`, `conversation_attributions`, message referral payloads) but is uncombined.

---

## 2. What the data model already gives us (no new ingestion needed)

These are confirmed present in the repo / DB:

- **`channels`** — one row per WhatsApp number per workspace: `id`, `phone_number_e164`, `display_name`, `is_active`, `channel_type` (`test`/`production`). This is the dropdown source.
- **`conversations.campaign_id`** (nullable FK to `campaigns`) — set when a conversation originated from / is tied to a campaign. Indexed: `conversations_workspace_campaign_idx`. This is the "campaign response" source signal.
- **`conversation_attributions`** (BORD-404) — normalized first-touch CTWA: `source_type`, `source_id`, `source_url`, `utm_*`, `fbclid`, AND the enrichment columns `meta_campaign_id/name`, `meta_adset_id/name`, `meta_ad_id/name`, `creative_id/name`, `enrichment_status`. This is the "Meta ad" source signal AND the per-ad / per-campaign comparison backbone. Indexed by `(workspace_id, provider, source_type, source_id, first_seen_at)`.
- **`messages`** — `channel_id`, `direction`, `mm_ad_id`, and `payload.ctwaReferral` / `payload.referral`. Carries channel + ad linkage at message grain.
- **`messaging_events`** — `event_type`, `payload`, `campaign_id`, `created_at` (the funnel/trend source). Note: NO pricing category yet.
- **`campaign_mm_metrics`** (BORD-356) — daily per-campaign `sent/delivered/read_count/clicked` from Meta MM Insights API. Table exists; **the polling cron that fills it is NOT wired up** (it returns empty today).
- **`getCampaignComparison` (V2, BORD-133)** — already computes per-campaign `totalSent/Delivered/Read/Replied/Failed` + rates, with sort + optional id filter, plus `getCampaignTimeSeries` for daily points. Powers the existing campaign comparison API. We can reuse this engine for the campaign-source view.

What is genuinely missing data-wise:
- **Pricing categories + charges** (Marketing/Utility/Authentication/Service, free vs paid, EUR amounts). Meta exposes this via the WhatsApp Business Account **conversation analytics / pricing analytics** Graph API (`analytics` / `conversation_analytics` / `pricing_analytics` fields on the WABA node). We do not ingest it.
- **Marketing API enrichment of `source_id` -> ad/adset/campaign names** is stubbed (`enrichment_status='pending'`); no resolver runs.
- **Meta MM Insights polling cron** for `campaign_mm_metrics`.

---

## 3. Target experience (what the user asked for)

1. **Channel selector** at the top of `/insights`: a dropdown of the workspace's active WhatsApp channels (`display_name (+phone_e164)`), plus an "All channels" option. Allow setting a **workspace default channel** (persisted) so GB lands on its WhatsApp number automatically.
2. **Date range selector** (calendar): presets (7d/14d/30d/90d/MTD) + custom range. Drives every query.
3. **Billing / charges tab** mirroring Meta's WhatsApp Manager Insights matrix: Messages sent/delivered/received; Delivered split by category (Marketing, Utility, Authentication, Service, AI Provider, Marketing-lite, Auth-international); Free vs Paid delivered; Approximate Total Charges in workspace currency with per-category EUR breakdown; Call insights block (all/business/user-initiated counts, avg duration, charges).
4. **"Conversation sources" view** (the headline feature): for the selected channel + range, classify every started conversation into a source:
   - Organic inbound (no campaign, no CTWA referral)
   - Campaign response (`conversations.campaign_id` set)
   - Meta ad / CTWA (`conversation_attributions` row exists)
   - (future: website widget, other channels)
   Render as a **stacked bar chart by day** + a breakdown list. Daily calendar selector scopes it.
5. **Drill-downs:**
   - Click a source -> see which **campaigns** generated conversations per day (campaign source), or which **Meta ads** generated conversations per day (Meta source).
   - **Meta ad detail:** show the precise ad (ad name, adset, campaign) that generated each conversation.
   - **Meta campaign comparison:** aggregate numbers per Meta campaign, comparable side by side (conversations started, leads, replies, delivery/read/click where MM Insights is available).

---

## 4. Phased implementation

The work splits cleanly into UI/query plumbing we can ship now against existing data, and two Meta-API ingestion tracks that unlock enrichment + charges. Ship the former first; it delivers the bulk of the user's ask using data we already have.

### Phase A — Channel selector + date range + default channel  (ship first, no new ingestion)
**Goal:** every existing query becomes channel- and range-aware, and the page remembers a default channel.

- DB: add `workspaces.default_insights_channel_id uuid references channels(id) on delete set null` (or store under existing `user_settings`/workspace settings JSON — prefer a typed column for clarity). Migration is additive, online-safe.
- API: new `GET /api/insights/channels` returning active channels for the workspace (id, display_name, phone_e164, is_default). New `PATCH` to set the default.
- Query layer: thread an optional `channelId` + `from`/`to` (or `sinceDays`) through `getMessagingFunnel`, `getMessagingTrend`, `getCtwaAttributionBySource`, `getLlmSpendBy*`. For message-grained queries add `.eq("channel_id", channelId)` when present. `messaging_events` may need a `channel_id` column check — verify; if absent, join via `message_id`/`conversation_id` or add it (see Phase B note).
- UI: add a `ChannelSelect` + `DateRangePicker` to `InsightsWorkspace` header; pass selection to a client-side refetch (convert the server-fetched props to a `/api/insights/*` client fetch, or keep SSR with searchParams `?channel=&from=&to=`). SSR-with-searchParams is simpler and keeps the fail-open server helpers.
- i18n: add keys to all 7 locale files (`en,it,fr,de,es,pt,zh`).
- Tests: query helpers with/without channel filter; default-channel persistence; selector render.

**Pitfall:** `messaging_events` does not currently carry `channel_id` in the funnel/trend helpers' selects. Confirm the column exists (`20260419000022_messaging_events_enhancements.sql` added `campaign_id` + `operator_user_id`; check for `channel_id`). If missing, either backfill from `messages.channel_id` via `message_id`, or add `channel_id` to the event writer + a backfill migration. This is the one schema dependency that gates per-channel funnel accuracy.

### Phase B — Conversation Sources view  (headline feature, mostly existing data)
**Goal:** stacked-bar-by-day + list of conversation origins, with campaign and Meta drill-downs.

- New query helper `getConversationSourcesByDay(workspaceId, { channelId, from, to })`:
  - Pull conversations in range/channel (`conversations` filtered by `created_at`, optional `channel_id` via a join on first message or a denormalized column — `conversations` has `channel_id`? verify; if not, derive from first inbound message).
  - Classify each: `campaign_id != null` -> `campaign`; else exists in `conversation_attributions` -> `meta_ad`; else `organic`. (Order matters: a CTWA conversation should classify as `meta_ad` even if later linked to a campaign — decide precedence with the user; default proposal: Meta ad > campaign > organic for *first-touch* source.)
  - Bucket counts per day per source.
- New query helper `getConversationSourceBreakdown(source, ...)`:
  - For `campaign`: group by `campaign_id` -> reuse `getCampaignComparison`/names for labels + daily counts.
  - For `meta_ad`: group by `conversation_attributions.meta_campaign_id` (fallback `source_id`) and `meta_ad_id`, daily counts + first/last seen.
- API: `GET /api/insights/sources` (+ `?source=&groupBy=`), workspace-scoped via `requireOperationsAccess`.
- UI: new "Sources" tab. Recharts stacked `BarChart` (one stack per day, segments = sources). Below it, a list/table; clicking a source row expands the per-campaign or per-ad daily breakdown. Add a day/range calendar already from Phase A.
- Meta campaign comparison sub-view: a table of Meta campaigns (`meta_campaign_name`) with aggregate conversations/leads/replies, plus MM Insights columns (sent/delivered/read/clicked) when `campaign_mm_metrics` is populated (Phase D). Until then show conversation-derived columns and a "Meta metrics pending API link" note.
- Tests: classification precedence; daily bucketing; empty windows; channel scoping; drill-down grouping.

### Phase C — Billing / Charges tab  (needs Meta WABA analytics ingestion)
**Goal:** reproduce the Meta WhatsApp Manager Insights matrix (categories, free/paid, EUR charges, call insights).

- Decision fork for the user: **(i)** ingest from Meta's WABA analytics Graph API (authoritative, matches invoices-ish, the note the user pasted is literally Meta's wording) vs **(ii)** derive approximate categories from our own `messages` (we know template category at send time for some sends). Recommendation: **(i)** — pull `conversation_analytics` + `pricing_analytics` (and `template_analytics` for category) from the WABA node on a daily cron into a new `whatsapp_billing_daily` table (workspace_id, channel_id/waba_id, date, category, country, is_free, message_count, charge_amount, currency). Call analytics into `whatsapp_call_metrics_daily`.
- New cron (worker or Vercel cron) using the channel's stored Meta credentials (via `sb_read_workspace_secret` RPC; the worker has no `SUPABASE_DB_URL` so use the API/admin client path) to poll per WABA per day, idempotent upsert keyed `(waba_id, date, category, country)`.
- Query helper `getBillingMatrix(workspaceId, { channelId, from, to })` -> the exact tile structure the user pasted.
- UI: "Billing" tab rendering the matrix with the approximate-data disclaimer copied verbatim ("All insights data is approximate and may differ from what's shown on your invoices...").
- Currency: store native (EUR for GB) on the row; format with `Intl.NumberFormat` guarded (fail-closed per the design-system PII/format rules).
- Security: WABA credentials never leave the server; charges are workspace-scoped; RLS on the new tables (service-role write, workspace-member read via workspace_id join).

### Phase D — Meta ad/campaign enrichment + MM Insights polling  (unlocks names + comparison columns)
**Goal:** turn opaque `source_id` into readable ad/adset/campaign names, and fill `campaign_mm_metrics`.

- Enrichment resolver: cron that takes `conversation_attributions` rows with `enrichment_status='pending'`, calls the Meta Marketing API (`/{ad_id}?fields=name,adset{name,campaign{name}}` etc.) using the workspace's ad-account token, writes `meta_ad_name/adset_name/campaign_name`, flips status to `enriched`/`failed`/`unavailable`. Requires the workspace to have linked Marketing API access — gate behind a per-workspace setting; degrade gracefully (the page already says "names populate after Marketing API access is linked").
- Wire the existing `campaign_mm_metrics` polling cron (`fetchCampaignMmMetrics` already reads the table) — poll Meta MM Insights per campaign with `mm_ad_id` handles, daily upsert.
- UI: Meta ads tab + Sources/Meta-comparison sub-view now render real campaign/ad names and MM Insights columns. Side-by-side aggregate comparison across Meta campaigns becomes fully populated.

---

## 5. Suggested ticket / PR breakdown (small, isolated worktrees per repo conventions)

1. **BORD-xxx Insights: channel + date-range selectors + default channel** (Phase A). Migration + API + query threading + UI + i18n + tests. Ships value immediately.
2. **BORD-xxx Insights: messaging_events.channel_id backfill** (only if Phase A verification shows the column is missing). Standalone DB-ops PR.
3. **BORD-xxx Insights: Conversation Sources view (stacked bar + drill-down)** (Phase B). Largest UI PR; depends on #1.
4. **BORD-xxx Insights: WhatsApp billing/charges ingestion + tab** (Phase C). Cron + tables + matrix UI. Decision fork ticket first.
5. **BORD-xxx Insights: Meta ad/campaign enrichment + MM Insights polling** (Phase D). Two crons; degrade-gracefully gating.

---

## 6. Decisions (LOCKED 2026-06-08)

1. **Source precedence: FIRST TOUCH WINS.** A conversation that arrived via a Meta ad click (CTWA) classifies as `meta_ad` even if later linked to a campaign. Order: meta_ad (first-touch) > campaign > organic. Campaign shown as a secondary tag, never double-counted in the stacked bar.
2. **Billing source: ingest Meta WABA analytics API** (authoritative). New `whatsapp_billing_daily` + `whatsapp_call_metrics_daily` tables, daily cron, workspace currency native.
3. **Default-channel storage: per-workspace** — typed `workspaces.default_insights_channel_id` column.
4. **Marketing API credentials: store in channel settings, wired to Vault.** See section 8 — the enrichment plumbing already exists and works; the gap is a UI/storage path for a Marketing-API-capable token + ad-account id, and using campaigns directly from the ad account (not only enriched-from-inbound rows).
5. **Rendering: SSR with `searchParams`** (`?channel=&from=&to=`). Preserves the fail-open server helpers.

---

## 7. CORRECTED as-built findings (verified 2026-06-08)

Two findings change the plan materially:

### 7a. `messaging_events` has NO `channel_id` (per-number) column
It has a generic `channel text default 'whatsapp'` (channel *type*, not the WhatsApp-number FK), plus `conversation_id`, `contact_id`, `campaign_id`, `template_id`, `operator_user_id`, `occurred_at`. So per-channel funnel/trend accuracy (Phase A) requires either:
- adding `channel_id uuid` to `messaging_events` + backfilling from `messages.channel_id` via `message_id`, and setting it in the event writer; OR
- joining funnel/trend through `conversations.channel_id` (verify conversations carries channel_id) at query time.
Recommendation: add `channel_id` to `messaging_events` (cleanest, indexable) as a standalone DB-ops PR (ticket #2).

### 7b. Meta ad/campaign ENRICHMENT IS ALREADY BUILT (BORD-405)
`packages/database/src/adapters/ctwa-attribution-enrichment.ts` already:
- reads the workspace `meta-access-token` from Vault (`readWorkspaceSecret`, kind `meta-access-token`),
- calls Graph API `/{ad_id}?fields=id,name,adset_id,campaign_id,creative{...}` then resolves adset + campaign names,
- writes `meta_ad_name/adset_name/campaign_name/creative_*` back to `conversation_attributions`, flips `enrichment_status` to `enriched`/`failed`/`unavailable`,
- has an outbox job type `ctwa.attribution.enrich` (priority 20, max 10 attempts) queued on every CTWA inbound, plus a manual "Aggiorna da Meta" refresh endpoint.
The Vault binding table `app_private.workspace_secret_bindings` already supports `secret_kind = 'meta-access-token'`.

Implication: the **per-ad name resolution** half of the old "Phase D" is DONE. What remains for the Meta comparison feature is (i) a storage/UI path for a Marketing-API-capable token + ad-account id (the WhatsApp send token may differ from the ads token — see §8), (ii) aggregation queries over the already-enriched `conversation_attributions` for per-campaign comparison, and (iii) the separate `campaign_mm_metrics` MM-Insights polling cron (still unwired).

### 7c. Verified Marketing API reach with the supplied example token
The example token is a Meta **SYSTEM_USER** token (app "Switchbord", app_id 2209531039803105) with scopes `ads_management, ads_read, public_profile`, non-expiring. It reaches one ad account: `act_474265269673453` ("GB Viaggi"). It successfully:
- lists campaigns (`/act_.../campaigns`) — e.g. "GB CTWA quote retarget no status3 2026", "GB Viaggi Contatti whatsapp aprile 2026", objectives OUTCOME_ENGAGEMENT/TRAFFIC/SALES;
- resolves ads with `adset{name,id}` + `campaign{name,objective,id}`.
So GB's campaigns are visible directly from the ad account — we do NOT need to wait for inbound-driven enrichment to populate the campaign comparison list; we can list+aggregate campaigns from the ad account directly.
NOTE: `/me/businesses` returned (#100) Missing Permission — the token lacks `business_management`. Not required for campaign/ad reads; only matters if we later need BM-level objects.

---

## 8. Marketing API credential storage design (decision #4 detail)

Goal: store a Marketing-API-capable Meta token + ad-account id per channel/workspace, in Vault, and let `/insights` (and enrichment) read campaigns from the ad account.

Key nuance: the existing `meta-access-token` Vault kind is used for WhatsApp Cloud send/enrichment. The ads token may be the SAME system-user token (the supplied example has both `ads_*` scopes AND is the Switchbord app's system user) OR a separate one. Design for separation but allow reuse:

1. **New Vault secret kind `meta-ads-token`** (extend the `secret_kind` CHECK on `app_private.workspace_secret_bindings`). If a workspace's `meta-access-token` already has `ads_read`, allow "reuse WhatsApp token" as an option rather than forcing re-entry.
2. **Ad-account id storage**: non-secret, store on the channel or workspace. Proposal: `channels.meta_ad_account_id text` (nullable) since ads link to a WABA/number context; fall back to a workspace-level setting if multiple channels share one ad account. Validate format `^act_[0-9]+$`.
3. **Channel settings UI**: extend the existing secrets/provider panel (`apps/app/components/provider-secrets-panel.tsx` + `app/api/settings/meta/validate-ids/route.ts`) with a "Meta Ads / Marketing API" section: paste token (stored via Vault write RPC, masked hint kept), enter/select ad-account id, "Validate" button that calls `debug_token` + `/act_.../campaigns?limit=1` server-side and records `validation_status`.
4. **Server-only reads**: token read via `readWorkspaceSecret({ kind: 'meta-ads-token' })` (with `meta-access-token` fallback if "reuse" chosen). Never sent to the client; Authorization header only, never in URL (matches the existing enrichment adapter's BORD-405 security fix).
5. **Campaign list/aggregation source**: a new server helper `listMetaCampaignsForWorkspace(workspaceId)` that reads `meta_ad_account_id` + ads token and calls `/act_.../campaigns` (+ insights edge for spend/results if we want cost-per-conversation later). Join these campaign ids against enriched `conversation_attributions.meta_campaign_id` to produce the comparison table: per Meta campaign -> conversations started, leads, replies (from our DB) alongside campaign objective/name (from ads API), and optionally spend/CPL (from `/insights` edge).

Security checklist for the credential PR: extend CHECK constraint additively; service-role-only access to `app_private`; token validation server-side; masked hint only to client; never log the token; redact in any error surface.

---

## 7. Verification posture (per repo ops governance)

- Workspace isolation on every new query/table (RLS service-role write, member read via workspace_id join).
- WABA/Marketing credentials stay server-side; never in client bundles or outbound payloads.
- i18n keys land in all 7 locale files for every new surface.
- New slow tests get explicit per-test Vitest timeouts (Vercel concurrent build pitfall).
- Each PR: security review + code review + `pnpm lint` + targeted typecheck/test, then app/api/web Vercel green before merge.
