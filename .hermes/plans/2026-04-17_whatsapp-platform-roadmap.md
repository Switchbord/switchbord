# Switchbord — WhatsApp Platform Roadmap Plan
_Generated: 2026-04-17 | Status: For Review_

---

## Executive Summary

You've given us six major topic areas. Organized into **5 large projects** with sub-projects and
a recommended order of operations. Two architectural questions (PyWa refactor, multi-channel
test/prod pattern) are addressed separately as strategic decisions before Linear issues are created.

---

## STRATEGIC DECISIONS — Answer Before Ticketing

### D1: PyWa Refactor or Roll-Forward in TypeScript?

**Recommendation: DO NOT port PyWa. Build a first-party `@repo/whatsapp-client` TS package.**

Rationale:
- No maintained official TS SDK exists for Cloud API (Meta archived theirs in 2023)
- Baileys/whatsapp-web.js are unofficial Web protocol clients — categorically different, TOS risk
- PyWa is a Python framework; the cost to port its ~8000 lines would be 4-6 engineer-weeks
- Switchbord already has `packages/whatsapp` with Cloud API primitives — this IS the right
  abstraction layer; it just needs to be extended methodically
- PyWa's value is its _typed DSL_ for templates and flows. We can adopt the same pattern in TS
  without porting the full framework.

**Action**: Expand `packages/whatsapp` with:
1. Full typed template component DSL (matching PyWa's builder pattern, but in TypeScript)
2. Full Flow builder types
3. BSUID-aware user identity types (before Meta rolls it out)
4. Rate limit middleware

This is Project 5 below.

---

### D2: Test-Production Pattern (Multi-Channel)

**Recommendation: Multi-channel is the right model. Design it now, ship incrementally.**

Current state: 1 channel per workspace (single `phone_number_id` row per workspace).
Target: N channels per workspace (test WABA + prod WABA as first use case).

Design:
- `channels` table already exists — it already has `workspace_id` FK
- Multi-channel means routing all message operations through `channel_id` (not just workspace)
- Test channels: lower messaging limits, relaxed review, no payment method required by Meta
- Production channels: full limits, payment method required
- UI: channel picker in Inbox sidebar + channel selector in template/campaign send flow

This is the foundational piece that unlocks everything else. It is Project 1.

---

## PROJECT 1 — Multi-Channel Foundation
_Prerequisite for Test/Prod pattern, Flows, and all send-path features._

### P1-A: Phonebook (Manual Add/Delete)
Priority: URGENT — needed for testing immediately.

Sub-tasks:
- Add contact create/edit form in Contacts view (name, phone, tags)
- Add bulk import (CSV: name, phone) 
- Add delete + soft-delete with confirmation
- Wire to existing `contacts` table (already exists)
- No new DB schema needed — contacts table has name, phone_e164, workspace_id

### P1-B: Multi-Channel Architecture
Priority: HIGH — gates test/prod workflow.

Sub-tasks:
- DB: `channels` table already has rows per workspace — verify `is_test` / `environment` 
  column exists or add it via migration (`channel_type: 'test' | 'production'`)
- API: All send-path functions accept `channelId` (already partially done via `phone_number_id`)
- Worker: `job.channel_id` threading (not just `workspace_id`)
- UI: channel selector in AppShell header (dropdown showing Test / Production)
- Inbox: filter conversations by channel
- Settings: multi-channel list view at `/settings/integrations/channels` (BORD-264)

### P1-C: Test WABA Onboarding Flow
Sub-tasks:
- During workspace setup, offer "Use test phone number" flow (Meta auto-creates test WABA)
- Test channel badge in UI (amber "Test" pill) vs Production (emerald "Live" pill)
- Delete test resources UI (POST to Meta API + remove from DB)
- Docs: explain test vs production limits

---

## PROJECT 2 — Template Management (Full Lifecycle)
_Core product feature. Current state: templates exist but lifecycle is incomplete._

### P2-A: Template CRUD + Sync (Foundation)
Already partially built (template.sync worker job). Needs:
- `POST /<WABA_ID>/message_templates` — create via API (currently only UI builder)
- `GET /<WABA_ID>/message_templates` — paginated list sync (with cursor)
- `POST /<TEMPLATE_ID>` — edit (with 10-edit/30-day limit tracking)
- `DELETE` by name or by ID (hsm_id)
- Status column: `APPROVED | PENDING | REJECTED | PAUSED | DISABLED | ARCHIVED | PENDING_DELETION`
- Quality score column: `GREEN | YELLOW | RED | UNKNOWN`
- Last activity tracking for archival prediction

### P2-B: Template Lifecycle Webhooks
All these webhook fields need to be subscribed AND handled:
- `message_template_status_update` → update status in DB, notify user, block sends if PAUSED
- `message_template_quality_update` → update quality score, alert if RED
- `template_category_update` → update category, surface warning if recategorized
- `message_template_components_update` → re-sync components from Meta

### P2-C: Template Builder — Full Component Support
Current template builder needs:
- Named vs positional parameter format selector
- Media header: Resumable Upload pipeline (GET /upload → POST chunks → get handle)
- Location header (lat/lng/address/name)
- All button types: URL (with variable), Phone, CopyCode, QuickReply, Flow, OTP, LTO
- TTL configuration per category (auth: 30s-15min, utility: 30s-12h)
- Preview rendering (named param substitution)
- Validation against known rejection patterns (malformed vars, character limits)
- Auto-categorization check (`correct_category` field display)

### P2-D: Template Library Integration
- Browse endpoint: `GET /message_template_library?search=&topic=&usecase=&industry=&language=`
- Create from library: `POST /<WABA_ID>/message_templates` with `library_template_name`
- Pre-built templates shipped with app: import on workspace creation (auth OTP + utility order confirmation as defaults)
- Parameter type validation at send time (ADDRESS, DATE, AMOUNT, etc.)

### P2-E: Template Quality & Pausing UI
- Quality badge per template (GREEN/YELLOW/RED/UNKNOWN)
- Unpause button → `POST /<TEMPLATE_ID>/unpause`
- Pause history / 3-strike escalation display
- Archive/unarchive bulk actions
- Archival countdown (X days until inactivity threshold)
- Campaign auto-pause when template hits PAUSED

---

## PROJECT 3 — Business Management API + Analytics
_Operator visibility into their WABA and messaging performance._

### P3-A: Business Phone Number Management
- `GET /<WABA_ID>/phone_numbers` — list registered numbers
- `POST /<PHONE_NUMBER_ID>/deregister` / `POST /<PHONE_NUMBER_ID>/register`
- Display name verification status
- Throughput tier (80 msg/s default; display upgrade path)
- Quality rating per phone number (`phone_number_quality_update` webhook)
- Number name update webhook → surface display name changes in settings

### P3-B: Messaging Analytics
Endpoints from Business Management API:
- `GET /<WABA_ID>/analytics` — messages sent/delivered/read by day/hour
- `GET /<WABA_ID>/conversation_analytics` — conversation counts by category (MARKETING/UTILITY/AUTH/SERVICE)
- `GET /<WABA_ID>/template_analytics` — per-template: sent/delivered/read + button clicks
- Display in `/settings/usage` and new `/operations` route
- Connect to observability design (BORD-215): token spend + message counts segmented by:
  - Margaret (in-app AI) vs customer conversations
  - Template sends vs freeform messages
  - Per-channel (test vs prod)

### P3-C: Rate Limit Visibility
- Display current messaging tier (Tier 1-4 based on verified business)
- Per-user pair rate limit (1 msg/6s) — surface throttling state in Inbox when approaching limit
- API rate limit tracker (200/5000 per hour) — display in `/settings/developers`
- Handle error code 131056 (per-user rate limit) with exponential backoff in worker

### P3-D: Account Event Webhooks
- `account_alerts` → messaging limit changes, OBA status, business profile changes
- `account_review_update` → policy review outcomes
- `account_update` → restrictions, terms violations, offboarding
- `business_capability_update` → messaging limit upgrades/downgrades
- Surface all critical account events as in-app notifications + email

---

## PROJECT 4 — Security Hardening + Landing Page
_Two parts: technical hardening AND marketing content._

### P4-A: Security Posture Review + Hardening
Current posture is reasonably strong (Arcjet, Nosecone headers, API key hashing, CORS, RLS).
Gaps identified:

CRITICAL:
- BSUID migration (D2 above) — phone numbers as primary user ID is soon breaking
- `timing-safe` key comparison (DONE — PR #410 merged)
- Workspace isolation completeness (BORD-153 threading done, but audit needed)

HIGH:
- BSUID: add `bsuid` + `parent_bsuid` columns to contacts/conversations tables NOW (ahead of Meta rollout)
- mTLS support for webhooks (Meta supports it; protects against spoofed webhook IPs)
- Webhook signature verification hardening (already exists but needs test coverage)
- Secrets rotation workflow (currently manual; should have a "rotate token" button)
- Rate limiting on Margaret AI endpoint (currently has no auth/rate limit)

MEDIUM:
- Security.txt at `/.well-known/security.txt`
- Dependency audit automation (Dependabot already configured; add severity gates)
- CSP header refinement (currently broad; tighten for app domain)
- JWT claims hardening (BORD-155 — workspace claim in JWT so edge middleware can enforce)

Signal Protocol note:
- WhatsApp Cloud API messages ARE end-to-end encrypted via Signal protocol at the device level
- Switchbord operates at the Cloud API layer (post-decryption on Meta's servers)
- Honest marketing copy: "Messages are protected by Signal protocol E2EE between users and Meta's
  Cloud API. Switchbord processes decrypted message content on your behalf via the official Cloud API."
- Do NOT claim E2EE for data stored in Switchbord — it's in plaintext in your Supabase DB

### P4-B: /security Landing Page Content
Based on honest posture review, these are credible claims:
- Signal protocol E2EE (accurate: messages are E2EE between users; Switchbord sees decrypted data
  via Cloud API as operator — same as any WABA-based platform)
- TLS in transit for all Switchbord API calls
- Data encrypted at rest (Supabase/Postgres row-level encryption for vault)
- Workspace isolation (multi-tenant DB enforced via RLS + workspace_id threading)
- API key security (timing-safe comparison, SHA-256 hashed, never logged)
- Arcjet bot protection + rate limiting on all API routes
- Nosecone security headers (HSTS, CSP, X-Frame-Options, etc.)
- Open source (auditable codebase)
- GDPR: data residency in EU (Supabase EU region), consent ledger
- Responsible disclosure program (security.txt)

Content NOT to claim yet (gaps):
- SOC 2 (not certified)
- ISO 27001 (not certified)
- mTLS webhooks (not yet implemented)
- Customer data encryption at application layer (data is in plaintext DB beyond vault secrets)

---

## PROJECT 5 — WhatsApp SDK Expansion (`packages/whatsapp`)
_TypeScript-native. Supersedes PyWa assessment — no port, just organic growth._

### P5-A: BSUID Identity Types (URGENT — do before Meta rollout)
- Add `bsuid?: string` and `parentBsuid?: string` to contact/user types
- Update webhook ingestion to extract bsuid from payloads
- DB migration: add `bsuid` column to contacts table with unique index
- Dual-lookup: resolve contact by bsuid OR wa_id (phone)
- Backfill: leave bsuid null for existing contacts until first webhook arrives

### P5-B: Typed Template Component DSL
- Match PyWa's pattern: typed builder classes for each component
- `HeaderText`, `HeaderImage`, `HeaderVideo`, `HeaderDocument`, `HeaderLocation`
- `BodyText` with named/positional param helpers
- All button types with TypeScript discriminated unions
- Zod schemas for runtime validation
- Preview renderer (substitute params into template strings)

### P5-C: WhatsApp Flows Builder
- `FlowJSON` typed builder (matching PyWa's screen/component DSL)
- Flow CRUD API wrappers
- Flow request decryption/encryption (ECDH + AES-GCM)
- Flow completion webhook handling
- UI: drag-and-drop flow builder (extends existing journey-editor)

### P5-D: Rate Limit Middleware
- Per-user pair rate limit enforcer (1 msg/6s per target phone)
- Exponential backoff on 131056 errors
- API rate limit tracker (200/5000 per hour per WABA)
- Campaign throttler respects throughput tier

---

## ORDER OF OPERATIONS

### Phase 0 (THIS SPRINT — No blockers)
1. P1-A: Phonebook manual add/delete (1-2 days, unblocks testing)
2. P4-A: Security posture doc + honest /security page content (1 day)
3. P5-A: BSUID columns added to DB NOW (before Meta rollout) (0.5 day)

### Phase 1 (Next 2 weeks)
4. P1-B: Multi-channel architecture — DB + worker threading (3 days)
5. P2-A: Template CRUD + full status/quality lifecycle (3 days)
6. P2-B: Template lifecycle webhooks subscription (2 days)
7. P3-C: Rate limit handling in worker (131056 backoff) (1 day)

### Phase 2 (Following 2 weeks)
8. P1-C: Test WABA onboarding flow (2 days)
9. P2-C: Template builder — full component support + Resumable Upload (4 days)
10. P2-D: Template library integration + default templates (2 days)
11. P3-A: Phone number management UI (2 days)

### Phase 3 (Month 2)
12. P2-E: Template quality + pausing UI (2 days)
13. P3-B: Messaging analytics dashboard (3 days)
14. P3-D: Account event webhooks (2 days)
15. P4-A: mTLS webhook support + security hardening gaps (3 days)
16. P5-B: Typed template DSL (3 days)

### Phase 4 (Month 3+)
17. P5-C: WhatsApp Flows builder (5-8 days — large)
18. P3-B: Full observability dashboard (BORD-215 implementation)
19. P4-B: /security landing page (1 day, after P4-A review)

---

## LINEAR ISSUE BREAKDOWN (Proposed)

### Project: Contact Management
- BORD-NEW-1: Manual contact add/edit form in Contacts view
- BORD-NEW-2: CSV bulk import (name + phone)
- BORD-NEW-3: Contact delete + soft-delete

### Project: Multi-Channel
- BORD-NEW-4: Add `channel_type` (test/production) + `is_default` to channels table
- BORD-NEW-5: Multi-channel worker threading (channel_id on all outbound jobs)
- BORD-NEW-6: Channel selector UI in AppShell + Inbox filter
- BORD-NEW-7: Test WABA onboarding flow

### Project: Template Lifecycle
- BORD-NEW-8: Template status + quality columns + DB sync
- BORD-NEW-9: Template lifecycle webhooks (status/quality/category/components)
- BORD-NEW-10: Template create via API (POST to Meta from builder)
- BORD-NEW-11: Template edit rate limit tracking (10/30 days)
- BORD-NEW-12: Template delete (by name or hsm_id)
- BORD-NEW-13: Resumable Upload pipeline for media headers
- BORD-NEW-14: All button types in template builder
- BORD-NEW-15: Template TTL configuration
- BORD-NEW-16: Template library browser + create-from-library
- BORD-NEW-17: Default templates on workspace creation (from library)
- BORD-NEW-18: Template quality UI (badge + unpause + history)
- BORD-NEW-19: Template archival UI + countdown

### Project: Business Management API
- BORD-NEW-20: Phone number management (list + throughput display)
- BORD-NEW-21: Messaging analytics dashboard (sent/delivered/read + template analytics)
- BORD-NEW-22: Account event webhooks (account_alerts, account_update, capability_update)
- BORD-NEW-23: Per-user rate limit handling (131056 backoff in worker)

### Project: Security
- BORD-NEW-24: BSUID columns + dual-lookup in contacts/conversations
- BORD-NEW-25: mTLS webhook support
- BORD-NEW-26: JWT workspace claim hardening (BORD-155 re-open)
- BORD-NEW-27: /security landing page (post posture review)
- BORD-NEW-28: security.txt + responsible disclosure page

### Project: WhatsApp SDK
- BORD-NEW-29: Typed template component DSL in packages/whatsapp
- BORD-NEW-30: WhatsApp Flows typed builder + encryption
- BORD-NEW-31: Rate limit middleware (per-user + API limits)

---

## OPEN QUESTIONS FOR YOUR DECISION

1. **BSUID rollout timing**: Meta hasn't announced a date — do you want to add DB columns now
   (safe, additive) or wait for official announcement? Recommendation: add NOW (zero risk).

2. **Flows priority**: WhatsApp Flows builder (P5-C) is large (5-8 days). Should it be
   scheduled in Phase 3, or is it a Phase 1 priority for a specific customer use case?

3. **Template library default templates**: Which templates should we pre-import for new workspaces?
   Suggestion: `order_confirmation` (utility), `otp_verification` (auth), `welcome_message` (marketing).
   Need your sign-off before we hard-code these.

4. **Analytics database**: Should messaging analytics be stored in Supabase (real-time queries)
   or fetched on-demand from Meta's API? Meta's analytics have a 3-day lag. Recommendation:
   hybrid — fetch from Meta for historical, use our own DB for real-time (outbox already tracks this).

5. **Signal protocol marketing copy**: Are you comfortable with the nuanced framing above
   (E2EE between users/Meta, Switchbord sees decrypted content as WABA operator)?
   This is the factually accurate position but it's less punchy than "E2EE".
