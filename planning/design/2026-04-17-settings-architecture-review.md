# Switchbord Settings IA + UX Audit

Date: 2026-04-17
Author: Hermes subagent (design-only, no code changes)
Branch: `design/settings-architecture`
Status: Proposal — implementation to be prioritized separately

---

## Executive summary

Settings today is a flat list of ten sibling routes that mix *channel config*, *provider credentials*, *platform plumbing* and *policy* at the same level, and credential entry for Meta is duplicated across three surfaces (`/setup`, `/welcome`, `/settings/channel` + `/settings/providers`). We propose a three-bucket IA — **Workspace**, **Integrations** (a list-style hub containing Channels → WhatsApp/Telegram/SMS, AI providers, API keys, webhooks, Developers), and **Data & Access** — with a single canonical credential surface per integration and the onboarding wizard deprecated in favor of a lightweight, resumable checklist embedded in that same surface. The top three benefits: (1) a mental model that scales cleanly when we add Telegram/SMS without IA churn, (2) one place — and one form — to enter Meta credentials so users stop asking "did I already do this?", and (3) a strong reduction in visual noise (badges, alerts, "endpoint catalog" card, duplicate provider-readiness checklists) that currently makes settings feel busy instead of focused.

---

## 1. Current state

### 1.1 Current IA (as rendered in the sidebar)

```
/settings
├── general           → Workspace name / slug / locale / timezone / logo
├── channel           → Meta channel identity + secrets + auto-reply (~1047 LOC)
├── customer-data     → Retention / export / PII / GDPR baseline (legal disclaimer Alert)
├── billing           → Plan / billing email / interval / invoice / PO / tax ID
├── providers         → "WhatsApp provider readiness" checklist + ProviderSecretsPanel
├── developers        → Endpoint catalog + Credential inventory + Integration inventory
├── api-keys          → sk_live_ management
├── access            → Workspace members (owner/admin only)
├── usage             → Messages sent / outbox jobs / alpha plan card
└── ai-providers      → OpenAI / Anthropic / OpenRouter keys + model selection + agent exec
```

Plus these onboarding routes that target the same Meta credentials:

```
/setup               → SetupWizard: checklist header + <ProviderSecretsPanel/> + logo card
/welcome             → WelcomeWizard: 6-step guided (token → phone → verify → recipient → send → delivery)
```

### 1.2 Per-page audit

| Route | One-sentence purpose | Verdict | Key issues found |
|---|---|---|---|
| /settings/general | "Edit workspace identity (name, slug, locale, tz, logo)." | **Keep** | Grid is `lg:grid-cols-2` but only renders one section — empty column on wide screens. No tooltips on locale (BCP-47 jargon) or slug. Logo block uses a sub-divider pattern inconsistent with other pages. |
| /settings/channel | "Configure the WhatsApp (Meta) channel: identity IDs, secrets, validation, auto-reply." | **Keep, rename + nest** | 1047 LOC in one component. Duplicates secret fields that also live in `/settings/providers`. No inline "what is a WABA ID?" help. Placeholder-detection logic leaks into UI. Should become `/settings/integrations/channels/whatsapp`. |
| /settings/providers | "Show WhatsApp provider readiness checklist + the same ProviderSecretsPanel as channel." | **Delete / merge** | 100% overlap with `/settings/channel` secret entry. The "readiness checklist" block is identical to the setup wizard checklist and the developer credential cards. Three views of the same data. |
| /settings/ai-providers | "Enter OpenAI/Anthropic/OpenRouter keys, pick models, see agent executions." | **Keep, rename + nest** | Lives at the top level, parallel to "providers" (which is a totally different meaning of "providers"). Confusing taxonomy. Agent executions list is an operational view, not a setting — belongs in Operations. |
| /settings/developers | "Show endpoints, credential inventory, and integration form." | **Split + mostly delete** | "Endpoint catalog" card is a read-only doc — belongs in the docs app, not settings. "Credential inventory" re-lists what /channel and /providers already show. "Integration inventory" is a separate concept (future connectors) with no real backend. |
| /settings/api-keys | "Create / revoke Switchbord-issued sk_live_ API keys." | **Keep, nest** | Belongs under Integrations → Developer. No inline help about which scope means what. |
| /settings/access | "Invite members / set workspace roles." | **Keep** | Sensible. Missing: role capability matrix as a tooltip or doc link. |
| /settings/usage | "Show outbound message count + outbox job stats + alpha plan." | **Keep, move** | Not really a "setting" — it's telemetry. Either keep as `/settings/usage` or move to Operations. Low priority. |
| /settings/billing | "Store billing identity for invoicing (plan name, email, interval, PO, tax ID)." | **Keep** | Currently alpha / not live — could be marked "coming soon" rather than a full form. |
| /settings/customer-data | "Configure retention, export cadence, PII access, GDPR baseline." | **Keep** | Carries a 6-line legal-disclaimer Alert at top — useful. "Apply GDPR Baseline" button is great. Defaults are synthesized client-side (`privacy@${slug}.local`) — surprising. |
| /setup (wizard) | "First-time Meta credential entry + logo." | **Merge → deprecate** | Duplicate of `/settings/channel` credential entry with a checklist header. Redirects to `/settings/channel` when done — so it IS the channel page, wearing a hat. |
| /welcome (6-step) | "Hand-held 5-minute zero-to-hello_world flow." | **Keep, move** | Genuinely different UX (guided, stateful, localStorage persistence, auto-fetches phone numbers from Meta). Should be the ONE first-run experience. Re-entry point from the channel page. |

### 1.3 Meta credential flows — the duplication

Every surface below ends up calling `POST /api/settings/secrets` with `{ kind: "meta-access-token" | "webhook-signing-secret" | "meta-verify-token", value }` and/or `POST /api/settings/channel-field`.

```
                         POST /api/settings/secrets (3 kinds)
                         POST /api/settings/channel-field (5 fields)
                                    ▲
              ┌─────────────────────┼─────────────────────┐
              │                     │                     │
       /welcome (wizard)     /setup (wizard)     /settings/channel
       ▸ saveToken           ▸ ProviderSecretsPanel       ▸ ConfigField per secret
       ▸ fetchPhones         ▸ WorkspaceLogoUpload        ▸ ConfigField per channel field
       ▸ saveVerifyToken     ▸ checklist header           ▸ ProviderSecretsPanel-style block
       ▸ sendHello                                        ▸ auto-reply toggle (different)
                                    ▲
                                    │
                         /settings/providers
                         ▸ ProviderSecretsPanel (again)
                         ▸ readiness checklist (again)
```

That is **three** routes ( `/setup`, `/welcome`, `/settings/providers` ) and **two** routes ( `/settings/channel`, `/settings/providers` ) that write the same three secrets, with **two** different UIs for the Meta access token.

The setup wizard (`apps/app/app/setup/page.tsx`) even redirects to `/settings/channel` once `phoneNumberId && wabaId` are set, confirming that /setup is a thin wrapper whose only real output is a `ProviderSecretsPanel` + logo upload — both of which already live elsewhere.

### 1.4 Spacing / visual consistency audit

Every settings section component wraps content in:

```
<section className="flex flex-col py-8 first:pt-4 border-b border-border last:border-0 w-full mb-6">
```

…which gives `py-8` (32px) top/bottom and a bottom border. Good baseline. But:

- `/settings/general` wraps that in an outer `grid gap-4 lg:grid-cols-2` that creates a *visual empty column* at ≥lg breakpoints because only one section is rendered.
- `/settings/channel` does NOT use that class — it uses `flex flex-col gap-8 w-full` and a handwritten `<h1>` + `<section className="rounded-lg border p-6 space-y-8">`. Different padding, different border radius, different header size.
- `/settings/developers` uses a two-column `grid xl:grid-cols-[minmax(0,1.2fr)_minmax(0,0.8fr)]` which crams the right column on laptops.
- `/settings/providers` re-implements a card-grid checklist that duplicates the setup-wizard checklist.
- `/settings/ai-providers` is a full-page component that sets its own container padding.

Net: the horizontal indent where "main content" begins varies from 24px (AppShell default) to ~56px (nested card `p-6`) to 0 (channel page `flex flex-col`). Breadcrumbs all use `AppShell` consistently — that's fine. **The inconsistency is INSIDE the page content area.**

### 1.5 AppShell top-bar audit

The header currently shows: `SidebarTrigger | Breadcrumb | Environment badge` (tooltip shows build). It's tight and correct. The only missing affordance for small-business users is that *workspace name* is not surfaced in the header (it lives only in the sidebar). On narrow screens with the sidebar collapsed, the operator has no indication of which workspace they're in.

### 1.6 Noise catalogue — what to remove or consolidate

The following UI elements do not change user behavior and should be considered for removal or demotion:

1. **`/settings/providers` — "WhatsApp provider readiness" Badge** (`X/Y complete`). This info is already on the setup wizard, the developer credential inventory, and the channel page header. Three copies.
2. **`/settings/providers` — per-checklist-item Badge ("done" / "pending")**. Replace with a check icon + plain label.
3. **`/settings/developers` — "Endpoint catalog" section**. Static runtime URLs. Belongs in the docs app; at most link to it from Channel.
4. **`/settings/developers` — "Credential inventory" section**. Entirely redundant with the channel page's status pills and the setup wizard's checklist.
5. **`/settings/developers` — "Integration inventory" form**. Empty connector list stored in workspace metadata, no backend behavior. Delete until we actually ship non-Meta connectors; then re-add under Integrations.
6. **`/settings/channel` — the `PLACEHOLDER_IDS` detection UI surface**. Fine as logic, but the UI should show empty inputs, not "Saved" masked values of `12345`.
7. **Setup wizard "Next actions" card** with two sub-cards ("Workspace & channel", "Inbox readiness") each 3 sentences long. Collapse to a single-line "Next:" + link.
8. **Setup wizard "Branding (optional)" card**. Move logo upload into `/settings/general` only. First-run users don't need a logo to send a message.
9. **`/settings/ai-providers` — AgentExecutionsPanel** on the settings page. It's telemetry; move to a new Operations tab, or to a dedicated Agents surface.
10. **Legal disclaimer Alert on `/settings/customer-data`** — keep, but compress to one line + Docs link (currently 6 lines).
11. **Duplicate "Saved" badges** on the Provider Secrets Panel when the Developer Credential Inventory already shows status.

---

## 2. Proposed IA

### 2.1 Mental model (three buckets)

1. **Workspace** — identity, policy, who can access it, how it's billed. Does NOT touch external services.
2. **Integrations** — every external plug: channels (WhatsApp first), AI providers, API keys, webhooks. New channel types slot in here.
3. **Developer** — power-user / audit surface: webhook signing secret, runtime info, API keys, endpoints. One layer down.

### 2.2 Proposed tree

```
/settings
├── /workspace
│   ├── general          (name / slug / locale / timezone / logo)
│   ├── access           (members, roles)
│   ├── data-policy      (retention / export / PII / GDPR — renamed from customer-data)
│   └── billing          (plan / invoice / tax)
│
├── /integrations        (HUB — list view of everything external)
│   ├── index (list)     → shows cards: "WhatsApp channel", "OpenAI", "Anthropic",
│   │                      "OpenRouter", "API keys", "Webhooks (outbound)"
│   ├── channels/
│   │   ├── index        → list of connected channels (WhatsApp today; future Telegram, SMS)
│   │   └── whatsapp     → the current settings-channel page (identity, secrets, auto-reply, validate)
│   ├── ai/
│   │   ├── openai
│   │   ├── anthropic
│   │   └── openrouter   (each is a mini-card; shared panel pattern)
│   ├── api-keys         (sk_live_ management)
│   └── webhooks         (outbound webhook subscriptions — already shipped)
│
├── /operations          (telemetry; not a setting)
│   ├── usage            (moved from /settings/usage)
│   └── agent-runs       (moved from AgentExecutionsPanel)
│
└── /getting-started     (the existing /welcome wizard — promoted to a proper sub-route, resumable)
```

Sidebar renders three groups (Workspace, Integrations, Operations) with labels instead of one flat list of ten routes.

### 2.3 Rationale

- **"Channel" becomes generic.** `/settings/integrations/channels` is the slot where Telegram, SMS, IG, Email plug in. WhatsApp is just the first entry. No IA churn when we add a second channel — we add a row.
- **"Providers" disambiguated.** The word "provider" currently means *WhatsApp provider (Meta)* on one page and *AI model provider* on another. Both get killed: WhatsApp becomes "channels/whatsapp"; AI becomes "integrations/ai/*".
- **One credential entry form per integration.** Meta secrets live only in `/integrations/channels/whatsapp`. The /setup wizard collapses into the same page with a "first run" visual mode. The /welcome 6-step flow is the interactive onboarding — reachable from channel page as "Run setup wizard".
- **Developer surface retires.** Endpoint catalog → docs. Credential inventory → channel page. Integration inventory → integrations list view. API keys → integrations/api-keys.
- **Usage is not a setting.** It's operational data. Moves out.

### 2.4 Proposed sidebar (replaces today's flat `settingsNav`)

```
Workspace
  General
  Access
  Data policy
  Billing
Integrations
  Channels (badge: 1 connected)
  AI providers (badge: X configured)
  API keys
  Webhooks
Operations
  Usage
  Agent runs
```

---

## 3. Credential flow — proposed

```mermaid
flowchart LR
    U[User] --> GS[/settings/getting-started/]
    GS -->|6-step guided, stateful| CRED[(workspace secrets + channel row)]
    U --> IC[/settings/integrations/channels/whatsapp/]
    IC -->|per-field save| CRED
    U --> IA[/settings/integrations/ai/openai/]
    IA -->|per-key save| CRED
    CRED --> V[POST /api/settings/secrets/validate]
    V -->|updates| CRED
```

Single write path `POST /api/settings/secrets` remains. What changes: only two surfaces that write to it (getting-started wizard, channel page), not four. `/settings/providers` and `/setup` are deleted (soft-redirect to channel for 30 days).

---

## 4. Multi-channel extensibility

When we add Telegram / SMS:

1. `/settings/integrations/channels` already lists connected channels. New channel type = new card with its own credential shape.
2. The generic `ConfigField` / `SecretInput` components already support per-field saves; a new channel needs:
   - one new `WorkspaceSecretKind` entry per required secret
   - one new page under `/integrations/channels/<slug>/page.tsx`
   - one new validation endpoint (or a generic `provider.validate(channelId)` job)
3. The channels list view should show: channel name, provider, phone/handle, status pill (configured / validating / failing / paused), last event timestamp. Same layout for every channel — the differences live inside the detail page.
4. The conversation routing layer already routes on `phone_number_id` / channel ID; no data-model changes required for multi-channel.

---

## 5. Noise reduction — concrete removals

Implementation tickets should:

- Delete `SettingsProvidersSection` (the "WhatsApp provider readiness" page is redundant).
- Delete the "Endpoint catalog" card from `/settings/developers`. Link to docs instead.
- Delete the "Credential inventory" card from `/settings/developers`.
- Delete the "Integration inventory" form from `/settings/developers` (bring back when we have a real connector).
- Delete the "Next actions" two-card block from `/setup` (replace with single "Next: open inbox" button).
- Delete the "Branding (optional)" logo card from `/setup` (logo lives in `/settings/general`).
- Move `AgentExecutionsPanel` out of `/settings/ai-providers` into `/operations/agent-runs`.
- Remove "X/Y complete" badge + per-item `done|pending` badges; replace with check icons.
- Remove placeholder-id masked "Saved" state on `/settings/channel` (show empty input if placeholder).
- Compress the legal disclaimer Alert on `/settings/customer-data` to one line + docs link.
- Drop the `lg:grid-cols-2` wrapper in `/settings/general` (single column; remove empty column).

---

## 6. UX additions for small-business users

### 6.1 Tooltips (add inline help)

Each of these fields should have a `<FieldInfoTooltip>` with a one-sentence explanation + a "Learn more" link that deep-links to the docs app:

| Field | Tooltip copy | Docs anchor |
|---|---|---|
| Meta Access Token | "A permanent System User token from Meta Business Suite with `whatsapp_business_messaging` scope." | /docs/whatsapp/meta-access-token |
| Meta App Secret | "From Meta App Dashboard → Settings → Basic. Used to validate the signature Meta attaches to every webhook." | /docs/whatsapp/meta-app-secret |
| Webhook verify token | "You choose this. It must match the 'Verify Token' field in Meta's Webhooks config exactly." | /docs/whatsapp/webhook-verify-token |
| Phone number ID | "Numeric ID of the WhatsApp phone number in your WABA (Business Settings → WhatsApp Accounts → [WABA] → Phone numbers)." | /docs/whatsapp/phone-number-id |
| WABA ID | "WhatsApp Business Account ID from Meta Business Suite → Business Settings → Accounts → WhatsApp Accounts." | /docs/whatsapp/waba-id |
| Workspace slug | "Used in URLs and billing references. Lowercase letters, numbers, hyphens." | /docs/workspace/slug |
| Locale | "BCP-47 tag — controls default template language selection. Examples: `en`, `en-GB`, `it-IT`." | /docs/workspace/locale |
| OpenAI API key | "From platform.openai.com → API keys. Stored in Supabase Vault, used for Margaret + customer-facing agents." | /docs/ai/openai |
| Anthropic API key | "From console.anthropic.com. Claude 3.5/4 — best for long-context reasoning." | /docs/ai/anthropic |
| API key scopes | "`management` = admin; `data_read` = list; `data_write` = send; `webhook` = verify signatures. Principle of least privilege." | /docs/api-keys/scopes |
| Retention window | "How long inbound + outbound messages are kept before automatic purge. 90 days for GDPR baseline." | /docs/data-policy/retention |
| PII access | "`standard` = all operators can see full phone numbers; `restricted` = admins only, others see masked." | /docs/data-policy/pii |
| Auto-reply mode | "`off` no AI reply. `draft` operator reviews before sending. `auto_send` sends without review — use with care." | /docs/channel/auto-reply |

### 6.2 Guided examples (one-click "try this")

- **"Send a sample template"** button on the empty-state of `/templates` — creates a `hello_world`-like seed template owned by the workspace.
- **"Launch a sample campaign"** button on the empty-state of `/broadcasts` — creates a dry-run campaign that targets a single self-test contact.
- **"Try a sample journey"** button on `/journeys` — loads a pre-built "welcome → Q&A → handoff" flow into the canvas, editable.
- **"Start my first setup"** button on the settings home — opens `/settings/getting-started`.
- Each of these should be feature-flagged so they can be turned off once the workspace has real assets.

### 6.3 Docs anchors + "Learn more" pattern

Standardize on a `<LearnMore href="...">` component that renders as a subtle muted link under any form group ("Learn more about WABA IDs →"). Every settings section gets at least one anchor.

---

## 7. i18n readiness

Hardcoded strings live in many places; the microcopy sweep captured *some* into `apps/app/lib/microcopy.ts` but the settings surfaces have not been migrated. The new IA helps i18n because:

- Fewer pages = fewer string namespaces to translate.
- Every page has a single one-sentence purpose (the page description prop on `AppShell`) — makes for a clean translation key.
- Tooltip copy is the biggest i18n debt — if we add tooltips in the same PR that introduces them as message keys, we get translation-ready from day one.

Concrete starting moves:

1. Add `apps/app/lib/microcopy-settings.ts` with keys like `settings.workspace.general.title`, `settings.integrations.channels.whatsapp.meta_access_token.tooltip`, etc.
2. Route all settings page headers through that file.
3. Convert the tooltip copy table in §6.1 into keys in that file (English first; future translations replace values, not touch the component).
4. `SettingsOverviewProvider` already has a locale from `overview.workspace.locale` — wire it to a future `<Trans>` component.

---

## 8. Suggested implementation phasing (1-3 day slices)

| # | Slice | Est |
|---|---|---|
| 1 | Delete /settings/providers; redirect to /settings/channel. | 1d |
| 2 | Consolidate credential entry: remove ProviderSecretsPanel from /setup, make /setup a thin redirect to /settings/getting-started. | 1d |
| 3 | Rename /welcome → /settings/getting-started; wire from channel page. | 1d |
| 4 | New IA sidebar grouping (Workspace / Integrations / Operations). | 1-2d |
| 5 | New /settings/integrations list page (hub). | 2d |
| 6 | Move /settings/channel to /settings/integrations/channels/whatsapp with list view at /channels. | 2-3d |
| 7 | Move /settings/ai-providers to /settings/integrations/ai/{openai,anthropic,openrouter} (3 cards on one page). | 2d |
| 8 | Delete developers page's endpoint/credential/integration cards; link to docs. | 1d |
| 9 | Tooltip sweep + Learn-more links on all settings forms (from §6.1 table). | 2-3d |
| 10 | "Use sample template / campaign / journey" one-click onboarding actions. | 2d |
| 11 | Move usage + agent-runs out of settings into /operations. | 1-2d |
| 12 | Noise removal pass (badges, alerts, empty grid columns). | 1d |
| 13 | i18n scaffolding: microcopy-settings.ts, settings page title keys. | 1-2d |

Total: ~20 engineering days distributed across 13 tickets.

---

## 9. Decisions we're deferring (flag explicitly)

- Whether `/settings/billing` should be visibly "coming soon" pre-GA or kept as a full form for alpha customers.
- Whether `/operations` should be a top-level sidebar section or a sub-section of the main inbox shell.
- Whether to expose the guided getting-started wizard at `/welcome` forever (for backward-compat) or remove the route.
- Whether to keep or retire `AgentExecutionsPanel` given the new Agent Builder roadmap (BORD-131+).

---

## 10. Non-goals

- No schema changes proposed. All changes are UI/IA; API routes keep current contracts.
- No new auth/role logic. Access remains owner/admin-gated where it already is.
- No change to how secrets are stored (Supabase Vault remains canonical).
- No change to the Meta webhook contract.
