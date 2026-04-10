# Competitive Feature Matrix & Backlog

> Generated: 2026-04-10 | Sources: respond.io, Sinch, Superchat research (April 2026)
> Scope: WhatsApp Business API features only

---

## 1. Feature Comparison Matrix

Legend: ✅ Shipped | 🚧 Stub/Partial | ❌ Missing | — Not applicable

| # | Feature | respond.io | Sinch | Superchat | Switchbord Status | Priority |
|---|---------|-----------|-------|-----------|-------------------|----------|
| **INBOX & MESSAGING** | | | | | | |
| 1 | Team inbox (shared) | ✅ | ✅ | ✅ | ✅ Shipped | — |
| 2 | Conversation assignment | ✅ | ✅ | ✅ | ✅ Shipped | — |
| 3 | Conversation status (open/resolved) | ✅ | ✅ | ✅ | ✅ Shipped | — |
| 4 | Internal notes on conversations | ✅ | — | ✅ | ✅ Shipped | — |
| 5 | Contact tags & labels | ✅ | — | ✅ | ✅ Shipped | — |
| 6 | Service window enforcement (24h) | ✅ | ✅ | ✅ | ✅ Shipped | — |
| 7 | Send eligibility checks | ✅ | ✅ | ✅ | ✅ Shipped | — |
| 8 | Rich media messages (image/video/doc) | ✅ | ✅ | ✅ | 🚧 Type defs only | P1 |
| 9 | Interactive messages (buttons/lists) | ✅ | ✅ | ✅ | 🚧 Schema exists, no send | P1 |
| 10 | Contact merge / dedup | ✅ | — | — | ❌ Missing | P3 |
| 11 | Audio-to-text transcription | ✅ | — | — | ❌ Missing | P4 |
| 12 | Attachments browser | ✅ | — | — | ❌ Missing | P4 |
| 13 | Mobile app | ✅ | — | ✅ | ❌ Missing | P4 |
| **TEMPLATES** | | | | | | |
| 14 | Template CRUD + Meta sync | ✅ | ✅ | ✅ | ✅ Shipped (mirror) | — |
| 15 | Template send validation | ✅ | ✅ | ✅ | ✅ Shipped | — |
| 16 | Rich media templates (carousel/video) | ✅ | ✅ | ✅ | ❌ Missing | P2 |
| 17 | Coupon code button templates | ✅ | — | — | ❌ Missing | P3 |
| 18 | Template payload copy (API) | ✅ | — | — | ❌ Missing | P3 |
| **BROADCASTS / CAMPAIGNS** | | | | | | |
| 19 | Broadcast send (bulk templates) | ✅ | ✅ | ✅ | 🚧 Schema + stub | P0 |
| 20 | Audience segmentation for broadcasts | ✅ | ✅ | ✅ | ❌ Missing | P1 |
| 21 | Broadcast scheduling | ✅ | ✅ | ✅ | ❌ Missing | P1 |
| 22 | Broadcast analytics (delivery/read) | ✅ | ✅ | ✅ | ❌ Missing | P1 |
| 23 | Opt-in / newsletter subscription mgmt | ✅ | ✅ | ✅ | ❌ Missing | P2 |
| **AUTOMATION** | | | | | | |
| 24 | Journey / workflow builder (visual) | ✅ | ✅ (Chatlayer) | ✅ | 🚧 DB schema + stub | P1 |
| 25 | AI chatbot / agent | ✅ | ✅ | ✅ | ❌ Missing | P2 |
| 26 | AI reply suggestions | ✅ | ✅ | ✅ | ❌ Missing | P2 |
| 27 | Auto-assignment / routing | ✅ | ✅ | ✅ | ❌ Missing | P2 |
| 28 | CSAT / NPS surveys | ✅ | — | — | ❌ Missing | P3 |
| **WHATSAPP-SPECIFIC** | | | | | | |
| 29 | WhatsApp Flows | — | ✅ | — | ❌ Missing | P2 |
| 30 | WhatsApp Payments | — | ✅ | — | ❌ Missing | P4 |
| 31 | Product catalog in chat | ✅ | — | — | ❌ Missing | P3 |
| 32 | QR code generation | ✅ | — | — | ❌ Missing | P2 |
| 33 | Click-to-chat links | ✅ | ✅ | — | ❌ Missing | P1 |
| 34 | Click-to-WhatsApp ad tracking | ✅ | ✅ | — | ❌ Missing | P2 |
| 35 | Green tick verification support | ✅ | ✅ | ✅ | ❌ Missing | P3 |
| 36 | SMS fallback routing | — | ✅ | — | ❌ Missing | P4 |
| 37 | WhatsApp Business Calling API | ✅ | — | — | ❌ Missing | P4 |
| **API & DEVELOPER** | | | | | | |
| 38 | Public REST API (contacts/messages) | ✅ | ✅ | ❌ | 🚧 Internal only | P0 |
| 39 | API key management (workspace) | ✅ | ✅ | ❌ | ❌ Missing | P0 |
| 40 | Outbound webhooks (push events) | ✅ | ✅ | ❌ | ✅ Shipped (Svix) | — |
| 41 | Inbound webhooks (Meta) | ✅ | ✅ | ✅ | ✅ Shipped | — |
| 42 | Webhook replay / retry | ✅ | — | — | ✅ Shipped | — |
| 43 | Zapier / Make connectors | ✅ | — | ✅ | ❌ Missing | P3 |
| 44 | CRM integrations (HubSpot/Salesforce) | ✅ | ✅ | ✅ | ❌ Missing | P3 |
| **ANALYTICS** | | | | | | |
| 45 | Real-time dashboard | ✅ | — | ✅ | ❌ Missing | P2 |
| 46 | Conversation & agent metrics | ✅ | ✅ | ✅ | ❌ Missing | P2 |
| 47 | Campaign analytics | ✅ | ✅ | ✅ | ❌ Missing (tied to #22) | P2 |
| 48 | Meta CAPI / ad conversion events | ✅ | ✅ | — | ❌ Missing | P3 |
| **WORKSPACE / ADMIN** | | | | | | |
| 49 | Multi-workspace | ✅ | ✅ | ✅ | ❌ Single workspace | P3 |
| 50 | Role-based access control | ✅ | ✅ | ✅ | ✅ Shipped (6 roles) | — |
| 51 | Workspace invites | ✅ | — | — | ✅ Shipped | — |
| 52 | Audit logs | ✅ | — | — | ✅ Shipped | — |
| 53 | SSO / SAML | ✅ (Advanced) | ✅ | — | ❌ Missing | P4 |
| 54 | Review management (Google) | — | — | ✅ | ❌ Missing | P4 |

---

## 2. Gap Analysis: Features 2+ Competitors Have That We Lack

These are features present in at least 2 of 3 competitors (respond.io, Sinch, Superchat) that Switchbord does not yet ship. Ordered by competitive urgency.

### CRITICAL GAPS (all 3 competitors have)

| Gap | respond.io | Sinch | Superchat | Impact |
|-----|-----------|-------|-----------|--------|
| **Broadcast / bulk messaging** | ✅ | ✅ | ✅ | Core revenue feature; every WhatsApp platform has it |
| **Rich media sending** (image/video/doc) | ✅ | ✅ | ✅ | Table stakes for WhatsApp — text-only is insufficient |
| **Interactive messages** (buttons/lists) | ✅ | ✅ | ✅ | Drives engagement; required for product catalogs & flows |
| **Audience segmentation** | ✅ | ✅ | ✅ | Required for targeted broadcasts |
| **Broadcast scheduling** | ✅ | ✅ | ✅ | Basic campaign management need |
| **Broadcast analytics** | ✅ | ✅ | ✅ | Must know delivery/read rates |
| **AI chatbot / agent** | ✅ | ✅ | ✅ | Market expectation in 2026 |
| **AI reply suggestions** | ✅ | ✅ | ✅ | Productivity multiplier |
| **Auto-assignment / routing** | ✅ | ✅ | ✅ | Multi-agent teams need this |
| **Rich media templates** | ✅ | ✅ | ✅ | Carousel/video templates now standard |
| **Opt-in / subscription management** | ✅ | ✅ | ✅ | Legal requirement for marketing |

### HIGH GAPS (2 of 3 competitors have)

| Gap | Who has it | Impact |
|-----|-----------|--------|
| **Public developer API** | respond.io, Sinch | Unlocks integrations; self-serve developer adoption |
| **API key management** | respond.io, Sinch | Prerequisite for public API |
| **Click-to-chat links** | respond.io, Sinch | Zero-friction WhatsApp entry point |
| **Click-to-WhatsApp ad tracking** | respond.io, Sinch | Ties Meta ad spend to conversations |
| **Green tick verification** | respond.io, Sinch, Superchat | Trust signal; all 3 support it |
| **Conversation/agent analytics** | respond.io, Superchat | Required for team management |
| **Real-time dashboard** | respond.io, Superchat | Ops visibility |
| **CRM integrations** (HubSpot) | respond.io, Sinch, Superchat | Pipeline connection |
| **Zapier / Make** | respond.io, Superchat | No-code integration layer |
| **Journey / workflow builder** | respond.io, Sinch, Superchat | Automation is table stakes |

---

## 3. Recommended Next-Build Backlog

Ordered by impact/effort ratio (highest first). Impact considers: competitive parity, revenue enablement, user demand. Effort estimates in T-shirt sizes (S=1-3d, M=3-7d, L=1-3w, XL=3w+).

| Rank | Item | Impact | Effort | Ratio | Depends On |
|------|------|--------|--------|-------|------------|
| **1** | **API key management** (workspace-scoped keys, CRUD, rotation) | 10 | S | ★★★★★ | — |
| **2** | **Public REST API v1** (send message, list contacts, get conversation) | 10 | M | ★★★★★ | #1 |
| **3** | **Broadcast engine** (send template to segment, throttled via outbox) | 10 | L | ★★★★ | — |
| **4** | **Rich media send** (image/video/document via Cloud API) | 9 | S | ★★★★★ | — |
| **5** | **Interactive message send** (button/list replies) | 9 | S | ★★★★★ | — |
| **6** | **Broadcast scheduling + analytics** | 8 | M | ★★★★ | #3 |
| **7** | **Click-to-chat link generator** | 7 | S | ★★★★★ | — |
| **8** | **Audience segmentation** (tag/field-based filters for broadcasts) | 8 | M | ★★★★ | #3 |
| **9** | **Auto-assignment rules** (round-robin, queue-based) | 8 | M | ★★★★ | — |
| **10** | **QR code generation** (wa.me deep-link QR) | 6 | S | ★★★★★ | — |
| 11 | AI reply suggestions (AI package integration) | 8 | M | ★★★★ | — |
| 12 | Rich media templates (carousel/video components) | 7 | M | ★★★ | #4 |
| 13 | Opt-in management (keyword subscribe/unsubscribe) | 7 | M | ★★★ | — |
| 14 | Real-time analytics dashboard | 7 | L | ★★★ | — |
| 15 | Journey builder v1 (trigger → action chain) | 8 | XL | ★★ | — |
| 16 | AI chatbot agent v1 | 9 | XL | ★★ | #15 |
| 17 | CRM integration (HubSpot) | 6 | L | ★★ | #2 |
| 18 | Zapier / Make connector | 5 | M | ★★★ | #2 |
| 19 | Click-to-WhatsApp ad conversion tracking | 6 | M | ★★★ | — |
| 20 | Green tick verification wizard | 5 | S | ★★★★ | — |

---

## 4. API Key Management Specification

### Overview

Workspace-scoped API keys that authenticate calls to the Switchbord public REST API. Keys are managed by workspace admins/developers through the Settings → Developer panel.

### Data Model

```sql
-- Migration: add api_keys table
CREATE TABLE public.api_keys (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  label       text NOT NULL,                    -- human-friendly name, e.g. "Production CRM sync"
  key_prefix  text NOT NULL,                    -- first 8 chars of the key, e.g. "sb_live_"
  key_hash    text NOT NULL,                    -- bcrypt/argon2 hash of the full key
  scopes      text[] NOT NULL DEFAULT '{}',     -- e.g. {"messages:write","contacts:read"}
  expires_at  timestamptz,                      -- NULL = no expiry
  last_used_at timestamptz,
  revoked_at  timestamptz,                      -- soft-delete; NULL = active
  created_by  uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at  timestamptz NOT NULL DEFAULT timezone('utc', now()),
  UNIQUE (workspace_id, key_prefix)
);

CREATE INDEX idx_api_keys_workspace_active
  ON public.api_keys(workspace_id)
  WHERE revoked_at IS NULL;

CREATE INDEX idx_api_keys_lookup
  ON public.api_keys(key_prefix)
  WHERE revoked_at IS NULL;
```

### Key Format

```
sb_live_<32 random hex chars>
sb_test_<32 random hex chars>
```

- Prefix `sb_live_` for production, `sb_test_` for sandbox
- Full key shown ONCE at creation; only `key_prefix` stored in plain text
- Key hash stored using argon2id (via pgcrypto or app-layer)

### Scopes

| Scope | Description |
|-------|-------------|
| `messages:read` | Read messages and conversations |
| `messages:write` | Send messages (freeform + template) |
| `contacts:read` | List and get contacts |
| `contacts:write` | Create and update contacts |
| `templates:read` | List templates |
| `templates:sync` | Trigger template sync from Meta |
| `broadcasts:write` | Create and send broadcasts |
| `webhooks:manage` | CRUD webhook subscriptions |

### API Endpoints

```
POST   /api/v1/keys              – Create a new API key (returns full key once)
GET    /api/v1/keys              – List keys (prefix, label, scopes, last_used_at)
DELETE /api/v1/keys/:id          – Revoke a key (soft delete)
POST   /api/v1/keys/:id/rotate  – Revoke old + create new key with same scopes
```

### Authentication Flow

1. Client sends `Authorization: Bearer sb_live_<hex>` header
2. API extracts prefix (`sb_live_`) and looks up candidate rows
3. Verify full key against stored hash (argon2id)
4. Check `revoked_at IS NULL` and `expires_at > now()` (if set)
5. Check required scope for the endpoint
6. Update `last_used_at` (debounced, max once per minute)
7. Resolve `workspace_id` from the key row → all subsequent queries scoped

### Rate Limiting

| Plan | Requests/min | Burst |
|------|-------------|-------|
| Starter | 60 | 10 |
| Growth | 300 | 50 |
| Enterprise | 1000 | 200 |

Rate limit headers: `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`

### Security Requirements

- Keys MUST be hashed before storage (argon2id preferred, bcrypt acceptable)
- Full key is returned exactly once (POST create response only)
- Revoked keys are never deleted; kept for audit trail
- All key operations logged to `audit_logs` table
- Keys inherit the creating user's role ceiling for scope validation
- Workspace deletion cascades to all keys (hard delete via FK)

### UI Integration

Settings → Developer → API Keys tab:
- Table: Label | Prefix | Scopes | Created | Last Used | Actions (Revoke, Rotate)
- Create dialog: Label, scope checkboxes, optional expiry date
- Post-create modal: shows full key with copy button + "You won't see this again" warning

---

## 5. Implementation Notes

### What We Already Have (No Work Needed)
- Team inbox with conversation management
- Contact CRUD with tags, notes, subscriber status
- Template mirroring from Meta (paginated fetch + sync)
- Send eligibility (opt-out + service window checks)
- Outbox worker with exponential backoff retry
- Webhook ingestion (Meta signature validation, dedup, dead-letter)
- Outbound webhooks via Svix
- Workspace settings (channel, billing, customer data, access)
- Role-based access (owner/admin/agent/analyst/developer/viewer)
- Audit logging

### Schema Already Exists (Needs Backend Logic)
- `campaigns` + `campaign_recipients` tables → broadcast engine
- `journeys` table → workflow builder
- Campaign status enum includes full lifecycle

### Quick Wins (< 1 day each)
- Click-to-chat link generator (pure frontend, wa.me/{phone})
- QR code generation (qrcode lib + wa.me URL)
- API key table migration (SQL above)

---

## Appendix: Competitor Pricing Context

| | respond.io | Sinch | Superchat | Switchbord |
|--|-----------|-------|-----------|------------|
| Entry price | $79/mo | Custom | €0 (free tier) | TBD |
| API access from | $159/mo (Growth) | Included | Not available | TBD |
| Webhooks from | $279/mo (Advanced) | Included | Not available | Included |
| Broadcasts from | $159/mo | Included | €0 (limited) | TBD |
| Pricing model | MACs + per-user | Per-message | Per-plan + add-ons | TBD |

**Key insight**: respond.io gates API and webhooks behind expensive tiers ($159-$279/mo). Switchbord can differentiate by including API access and webhooks at lower tiers, targeting developer-first teams that respond.io prices out.
