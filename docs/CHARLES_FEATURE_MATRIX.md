# Charles Feature Matrix

This document maps the externally visible Charles product and help-center functionality into internal replacement requirements.

It is intended to answer one question:

What do we actually need to build to replace Charles in a credible way?

## Sources Reviewed

- Charles product page
- Charles help center material previously surfaced through Context7
- Charles integration and service pages

## Rating Scale

- `P0`: mandatory for continuity and early testing
- `P1`: required for realistic Charles parity
- `P2`: useful but can follow after operational continuity

Migration relevance:

- `Drop-in`: preserves an existing Charles-facing surface or team workflow
- `Operator-critical`: required for support, sales, or marketing teams to function
- `Back-office`: required for admin, governance, or reporting
- `Optional`: can follow after initial cutover

## 1. Platform Core

| Module | Charles surface | Like-for-like subfeatures | Priority | Migration relevance | Internal replacement notes |
| --- | --- | --- | --- | --- | --- |
| Unified customer profiles | "Unify customer profiles and orchestrate journeys" | contact record, external IDs, phone/email identities, properties, tags, opt-in state, channel profile, audience membership | P0 | Drop-in, Operator-critical | Use Supabase as source of truth; keep event provenance and profile-change audit |
| API & webhooks | "Use the Charles API and webhooks to automate flows and journeys integrated with your custom software" | inbound webhooks, outbound status webhooks, trigger endpoints, contact mutation endpoints, replay-safe ingestion | P0 | Drop-in | Must be first-class because Twenty CRM integration is custom and webhook-heavy |
| Import & export | "Import and export data between charles and your other tools" | CSV import, segment import, contact export, scheduled sync, external system sync metadata | P1 | Drop-in, Back-office | Forward-only migration is acceptable, but import/export is still needed for ops |
| Channels | WhatsApp, Instagram, Messenger, Webchat | channel registry, channel configuration, future expansion points | P1 | Back-office | Initial implementation should be WhatsApp-first, but keep channel model extensible |

## 2. Inbox / Operator Workspace

| Module | Charles surface | Like-for-like subfeatures | Priority | Migration relevance | Internal replacement notes |
| --- | --- | --- | --- | --- | --- |
| Inbox overview | "Handle incoming chats with your team and AI agents" | conversation list, thread view, composer, status pills, unread, search, filters | P0 | Operator-critical | Must be fully fleshed out in first serious testing cycle |
| Collaboration | "Assign incoming messages to your service team with one click" | assignment, ownership, notes, tags, statuses, audit, queue filters | P0 | Operator-critical | Include per-queue views and explicit operator action logging |
| Templates in inbox | "Create pre-defined messages in Studios and craft shared replies" | quick replies, saved replies, approved template picker, variable preview, template usage tracking | P0 | Operator-critical | Shared replies and provider templates must both exist |
| Carting | "Assemble carts with your products ... and send customers a checkout link" | cart snapshot, checkout link generation, quote-like send flow, product selection shortcuts | P1 | Operator-critical | Can start with link-based carting tied to external catalog sources |
| Human/AI handoff | "Seamless handoffs for white-glove support" | manual takeover, AI assist/off, takeover markers, escalation notes | P1 | Operator-critical | Even if AI is delayed, human/automation handoff states must exist |
| Read state | implicit in provider and inbox behavior | mark read, read receipts, last inbound time, send eligibility explanation | P0 | Operator-critical | Needed for operator trust and 24-hour window behavior |

## 3. Audiences / Contacts / Subscribers

| Module | Charles surface | Like-for-like subfeatures | Priority | Migration relevance | Internal replacement notes |
| --- | --- | --- | --- | --- | --- |
| Subscriber collection | "click-to-chat, popups, QR codes, and more" | opt-in capture, inbound keyword opt-in, landing widgets, QR flow tracking, source attribution | P1 | Drop-in | Support web-based collection and webhook-based sync into Twenty CRM |
| Zero & first-party data | "preferences, contact info, and purchase behavior" | custom properties, profile fields, event-derived traits, profile enrichment, consent provenance | P0 | Drop-in | Strong schema plus flexible custom attributes |
| Segments & lists | "Use tags, properties, and behavioral data" | static lists, dynamic segments, preview counts, snapshots for campaigns, segment export | P1 | Operator-critical | Segment engine should be explicit and testable |
| Import & export | audience-specific sync | import contacts, import list membership, export segments, scheduled feeds | P1 | Back-office | Important for CRM reconciliation |
| Audience A/B testing | "Duplicate your segments and test campaigns on multiple audiences" | list duplication, randomized splits, experiment metadata | P2 | Optional | Can follow after campaigns are stable |

## 4. Campaigns

| Module | Charles surface | Like-for-like subfeatures | Priority | Migration relevance | Internal replacement notes |
| --- | --- | --- | --- | --- | --- |
| Campaigns overview | "Send timed campaigns that boost revenue" | campaign creation, audience selection, launch review, status dashboard | P1 | Operator-critical | Depends on templates, audience snapshots, and dispatcher |
| Scheduling & recurring campaigns | one-time and recurring sends | schedule, recurring cadence, timezone handling, pause/resume/cancel | P1 | Operator-critical | Requires durable scheduler and safe pause semantics |
| Campaign A/B tests | duplicate and test variations | variant config, holdouts, winner tagging, reporting | P2 | Optional | Useful after initial stability |
| Template builder | reusable campaign templates | campaign drafts, saved payload presets, copy reuse | P1 | Operator-critical | Separate from provider templates, but linked |
| Carousels | multimedia campaigns | carousel content blocks, media staging, CTA validation | P2 | Optional | Should be modeled after provider interactive/media capability |

## 5. Journeys / Automations

| Module | Charles surface | Like-for-like subfeatures | Priority | Migration relevance | Internal replacement notes |
| --- | --- | --- | --- | --- | --- |
| Triggers | "recover carts, suggest products, request feedback automatically" | event triggers, manual triggers, CRM/webhook triggers, schedule triggers | P0 | Drop-in | The webhook and compatibility layer will feed this |
| Conversation trees | drag-and-drop nodes | branching, message nodes, wait nodes, action nodes, versioning, publish/unpublish | P1 | Drop-in | Start with structured runtime + basic editor, not polished builder |
| Opt-in collection | flow-based opt-in capture | consent node, source capture, opt-in policy enforcement | P1 | Drop-in | Important for compliance |
| Opt-out | quick replies and STOP handling | global opt-out keywords, template-safe unsubscribe, suppression update | P0 | Drop-in | Must work before production sending |
| Customer profiles in flows | save data from interactions | profile writes, custom properties, zero-party data capture | P0 | Drop-in | Required for personalization and segmentation |
| Tags & custom properties | flow-driven updates | tagging nodes, property writes, conditional branching inputs | P0 | Drop-in | Core building block |
| Conditions | action-based routing | conditions on profile, tags, segment, last purchase, interaction history | P1 | Drop-in | Needed for practical flow parity |
| Waits & delays | delayed follow-up | timers, cool-downs, follow-ups, resume after wait | P1 | Drop-in | Requires durable timer execution |
| A/B tests in journeys | split nodes and ratios | path split, ratio config, experiment labels | P2 | Optional | Can follow once runtime is stable |
| Integrations & webhooks nodes | no-code integrations | outbound webhook node, inbound trigger node, custom payload mapping | P1 | Drop-in | Important for Twenty CRM and partner workflows |
| Dynamic personalization | static and dynamic variables | variable interpolation, last purchase data, profile data, event data | P0 | Drop-in | Fundamental for all operator and automation sends |
| Journey analytics | revenue and exit analysis | run metrics, drop-off points, attributed revenue, error counts | P1 | Back-office | Can begin with simple run reporting and expand later |

## 6. Templates / Studios

| Module | Charles surface | Like-for-like subfeatures | Priority | Migration relevance | Internal replacement notes |
| --- | --- | --- | --- | --- | --- |
| Provider templates | WhatsApp-approved templates | sync, approval state, locale, categories, variables, components, button actions | P0 | Drop-in | Provider mirror must be local and queryable |
| Shared replies | team-wide predefined replies | canned responses, team scopes, usage shortcuts, search | P0 | Operator-critical | Separate model from provider templates |
| Template builder | reusable message assembly | preview, test send, common presets, validation | P1 | Operator-critical | Internal builder around approved provider assets |
| Compliance aids | 24-hour window, template gating | send eligibility checks, warnings, allowed send-mode explanation | P0 | Operator-critical | Must be visible in inbox and campaigns |

## 7. Analytics

| Module | Charles surface | Like-for-like subfeatures | Priority | Migration relevance | Internal replacement notes |
| --- | --- | --- | --- | --- | --- |
| Analytics overview | campaign and flow performance | dashboard, summary cards, filters, date windows | P1 | Back-office | Start with operator-facing essentials |
| Read & click-rates | engagement metrics | opens, clicks, CTR, click source | P1 | Back-office | Subject to provider/webhook availability and link tracking |
| Revenue attribution | journey and AI revenue | attributed orders/revenue, assisted conversion reporting | P1 | Back-office | Depends on Twenty CRM/order integration |
| Discount codes | track code usage | generated codes, redeemed codes, revenue linked to code | P2 | Optional | Useful for campaigns, not day-one blocker |
| Google Analytics | external analytics sync | GA event mapping, UTM policy, campaign correlation | P2 | Optional | Follow after core telemetry works |
| Subscriber stats | collection trends and quality rating | opt-in rate, quality rating, growth trends, source performance | P1 | Back-office | Include quality/eligibility health surfaces |
| AI analytics | conversation quality and AI performance | deflection, assist rate, takeover rate, revenue assist | P2 | Optional | Follow after AI is in scope |

## 8. Integrations

| Module | Charles surface | Like-for-like subfeatures | Priority | Migration relevance | Internal replacement notes |
| --- | --- | --- | --- | --- | --- |
| Shop / CRM / service integrations | "Integrate shop, CRM/CDP and service tools" | connector config, sync jobs, field mapping, webhook mapping, health | P0 | Drop-in | Twenty CRM is the primary custom integration target |
| API & webhooks | custom software integration | signed inbound webhooks, outbound webhooks, replay, retries, schema docs | P0 | Drop-in | First-class object in our architecture |
| Import / export | fixed schedule and real time | export jobs, incremental sync, snapshots | P1 | Drop-in | Needed for ops and reconciliation |
| Service desk integrations | Zendesk/Gorgias-style inbox bridge | ticket links, sync snippets, ticket context | P2 | Optional | Not critical if we own the inbox directly |
| Booking integrations | appointment booking AI/service | calendar or booking API connectors | P2 | Optional | Modularize for later |

## 9. AI / Support Surfaces

| Module | Charles surface | Like-for-like subfeatures | Priority | Migration relevance | Internal replacement notes |
| --- | --- | --- | --- | --- | --- |
| Product recommendation agent | AI-guided conversion | FAQ/product feed knowledge, recommendation prompts, CTA handoff | P2 | Optional | Keep architecture ready; not first-wave blocker |
| Insights gathering | zero-party data capture | profile updates from free text, structured extraction, operator review | P1 | Operator-critical | Can start rules-based before LLM-heavy implementation |
| Customer assistance | FAQ automation | AI or rule-based replies, escalation, confidence gating | P1 | Operator-critical | Even if AI is delayed, automation hooks must exist |
| Appointment booking | system-integrated scheduling | booking connector, reschedule flow, reminders | P2 | Optional | Nice-to-have outside first continuity release |
| Knowledge source | uploads and retrieval | FAQ docs, product feed sync, policy docs, retrieval metadata | P2 | Optional | Needed before serious AI rollout |
| Agent personality / safeguards | brand-safe AI | prompt/personality, safety layers, escalation guardrails | P2 | Optional | Keep explicit config model |
| Human in the loop | AI-to-human escalation | takeover markers, live monitoring, manual intervention | P1 | Operator-critical | Required if any AI enters testing |

## 10. Admin / Settings / Governance

| Module | Charles surface | Like-for-like subfeatures | Priority | Migration relevance | Internal replacement notes |
| --- | --- | --- | --- | --- | --- |
| Channel admin | phone number and channel setup | provider config, webhook subscription state, environment config | P0 | Back-office | WABA ownership is confirmed, so build from scratch |
| Credentials | API keys and secrets | send credentials, management credentials, rotation metadata, health | P0 | Back-office | Must separate send-plane and management-plane permissions |
| Feature flags | platform capability gating | per-tenant flags, environment defaults, kill switches, rollout metadata | P0 | Back-office | Default-on for next-forge features per instruction |
| Roles and permissions | operator/admin separation | RBAC, queue access, tenant scope, audit | P0 | Back-office | Required before shared internal testing |
| Runtime diagnostics | health and inspection | queue depth, webhook rejection views, replay tools, build version | P0 | Back-office | Mirror the seriousness of `gb-travio-webhooks` |
| Compliance settings | opt-in/out rules and retention | data retention, raw payload retention, suppression rules, GDPR policy fields | P1 | Back-office | Must be explicit early because we are rebuilding from scratch |

## 11. Implementation Order Recommendation

### P0 continuity layer

- provider credentials and WABA/phone-number model
- inbound webhooks
- outbound send pipeline
- status reconciliation
- contact model
- opt-out and send eligibility
- inbox core
- shared replies and template registry
- compatibility endpoints
- audit and runtime diagnostics

### P1 parity layer

- journeys runtime
- audience segments and list management
- campaigns
- Twenty CRM sync and mapping
- analytics essentials
- carting
- AI/human handoff surfaces

### P2 expansion layer

- AI recommendation and assistance suite
- advanced experimentation
- booking and extra connector packs
- richer omnichannel expansion

## 12. Build Notes

- Forward-only migration is acceptable, so historical conversation import is out of scope for initial release.
- Inbox parity is explicitly in scope early, not deferred.
- Webhooks are a first-class object and should be represented in both the architecture and the operator/admin tools.
- We own the WABA and related assets, so the provider model should be built cleanly rather than around Charles-era constraints.

---

## 13. Migration Status

> **Legend:**
> - `✅ Built` — fully implemented, tested, deployed
> - `🔨 In Progress` — actively being built (partial implementation exists)
> - `📋 Planned` — designed, not yet started
> - `❌ TODO` — not started, no design yet
> - `🚫 Out of Scope` — explicitly deferred; revisit in P2 phase

### 13.1 Platform Core

| Module | Charles Feature | Migration Status | Notes |
|---|---|---|---|
| Unified customer profiles | Contact record, external IDs, tags, opt-in state | ✅ Built | `contacts` table, `contact_tag_links`, `subscriber_status` enum |
| API & webhooks — inbound | Meta webhook ingress, HMAC validation, persistence | ✅ Built | `apps/api/webhooks/meta`, `webhook_events` table |
| API & webhooks — outbound | Status webhooks, trigger endpoints, replay | 🔨 In Progress | Replay endpoint exists; outbound status push not yet wired |
| API & webhooks — compat layer | Charles-compatible journey trigger + contact mutation endpoints | ✅ Built | `/compat/journey-trigger` and `/api/v1beta/contact` routes |
| Import & export | CSV import, segment import, scheduled sync | ❌ TODO | No import UI or job; DB schema ready |
| Channels — WhatsApp | Channel registry, phone number config, quality rating | ✅ Built | `channels` table, full WABA metadata |
| Channels — Instagram/Messenger/Webchat | Additional channel types | 🚫 Out of Scope | Provider enum constraint; extend later |

### 13.2 Inbox / Operator Workspace

| Module | Charles Feature | Migration Status | Notes |
|---|---|---|---|
| Inbox overview | Conversation list, thread view, composer, status pills | 🔨 In Progress | `conversations` + `messages` tables; UI partially built |
| Collaboration | Assignment, notes, tags, queue filters, audit | 🔨 In Progress | DB fields exist; operator assignment partially wired |
| Templates in inbox | Quick replies, template picker, variable preview | 📋 Planned | Template registry exists; picker UI not started |
| Carting | Cart assembly, checkout link, product selection | ❌ TODO | No catalog model yet |
| Human/AI handoff | Manual takeover, AI assist states, escalation | ❌ TODO | Conversation status enums support it; no UI |
| Read state | Mark read, send eligibility, 24h window indicator | 🔨 In Progress | `service_window_state` tracked; mark-read endpoint needed |

### 13.3 Audiences / Contacts / Subscribers

| Module | Charles Feature | Migration Status | Notes |
|---|---|---|---|
| Subscriber collection | Click-to-chat, popups, QR codes, opt-in flows | 📋 Planned | Schema ready; no capture UI |
| Zero & first-party data | Custom properties, event-derived traits, consent provenance | 🔨 In Progress | `contacts.metadata` JSONB; no property schema enforcer |
| Segments & lists | Static lists, dynamic segments, preview counts | ❌ TODO | No segment engine yet |
| Import & export | Import contacts, export segments | ❌ TODO | Needed for ops |
| Audience A/B testing | List duplication, randomized splits | 🚫 Out of Scope | P2 |

### 13.4 Campaigns

| Module | Charles Feature | Migration Status | Notes |
|---|---|---|---|
| Campaigns overview | Campaign creation, audience selection, status dashboard | 🔨 In Progress | `campaigns` + `campaign_recipients` tables; no UI |
| Scheduling & recurring | Schedule, recurring cadence, pause/resume | 📋 Planned | `send_start_at` field exists; scheduler not built |
| Campaign A/B tests | Variant config, holdouts | 🚫 Out of Scope | P2 |
| Template builder | Campaign drafts, saved payload presets | ❌ TODO | Separate from provider templates |
| Carousels | Carousel content blocks | 🚫 Out of Scope | P2 |

### 13.5 Journeys / Automations

| Module | Charles Feature | Migration Status | Notes |
|---|---|---|---|
| Triggers | Event/manual/webhook/schedule triggers | 🔨 In Progress | Compat layer for journey triggers exists |
| Conversation trees | Drag-and-drop branching, wait nodes | 📋 Planned | `journeys.definition` JSONB schema; no runtime |
| Opt-in collection | Consent node, source capture | 📋 Planned | Consent model exists; no flow node |
| Opt-out | STOP handling, global keyword opt-out | 🔨 In Progress | Keyword detection scaffolded; needs full handler |
| Profile writes in flows | Customer data saves from interactions | ❌ TODO | No flow runtime |
| Tags & custom properties | Flow-driven property writes | ❌ TODO | No flow runtime |
| Conditions | Profile/tag/segment-based routing | ❌ TODO | No flow runtime |
| Waits & delays | Timers, cool-downs | ❌ TODO | No durable timer |
| A/B tests in journeys | Path split, ratio config | 🚫 Out of Scope | P2 |
| Integrations & webhook nodes | Outbound webhook node, inbound trigger | 📋 Planned | Compat layer is the foundation |
| Dynamic personalization | Variable interpolation, profile data | 🔨 In Progress | Template variables work; runtime interpolation partial |
| Journey analytics | Run metrics, drop-off, revenue | ❌ TODO | No analytics yet |

### 13.6 Templates / Studios

| Module | Charles Feature | Migration Status | Notes |
|---|---|---|---|
| Provider templates | WhatsApp-approved templates, sync, status | ✅ Built | `templates` table, approval state, components JSONB |
| Shared replies | Canned responses, team scopes | ❌ TODO | No shared_replies table yet |
| Template builder | Preview, test send, validation | 📋 Planned | API-only today; no visual builder |
| Compliance aids | 24h window checks, send eligibility | 🔨 In Progress | `service_window_state` tracked; inbox warnings not wired |

### 13.7 Analytics

| Module | Charles Feature | Migration Status | Notes |
|---|---|---|---|
| Analytics overview | Dashboard, summary cards, date filters | ❌ TODO | No analytics surface |
| Read & click rates | Opens, CTR, click source | ❌ TODO | Status events logged; no aggregation |
| Revenue attribution | Attributed orders/revenue | ❌ TODO | No order linkage yet |
| Discount codes | Code tracking and redemption | 🚫 Out of Scope | P2 |
| Google Analytics | GA event mapping, UTM | 🚫 Out of Scope | P2 |
| Subscriber stats | Opt-in rate, quality rating trends | 🔨 In Progress | Quality rating on channel; no trend chart |
| AI analytics | Deflection, takeover rate | 🚫 Out of Scope | P2 |

### 13.8 Integrations

| Module | Charles Feature | Migration Status | Notes |
|---|---|---|---|
| CRM integration (Twenty CRM) | Connector config, field mapping, webhook mapping | 🔨 In Progress | Compat endpoints exist; sync jobs not yet built |
| API & webhooks (outbound) | Signed outbound webhooks, replay | 🔨 In Progress | Inbound complete; outbound signing partial |
| Import / export | Export jobs, incremental sync | ❌ TODO | Not yet implemented |
| Service desk integrations | Zendesk/Gorgias bridge | 🚫 Out of Scope | Not critical while we own inbox |
| Booking integrations | Calendar/booking API connectors | 🚫 Out of Scope | P2 |

### 13.9 AI / Support Surfaces

| Module | Charles Feature | Migration Status | Notes |
|---|---|---|---|
| Product recommendation agent | FAQ/product feed, recommendation prompts | 🚫 Out of Scope | P2 |
| Insights gathering | Zero-party data capture, profile updates | 🚫 Out of Scope | P2 (rules-based acceptable first) |
| Customer assistance | FAQ automation, escalation | 🚫 Out of Scope | P2 |
| Appointment booking | Scheduling connector | 🚫 Out of Scope | P2 |
| Knowledge source | FAQ docs, product feed retrieval | 🚫 Out of Scope | P2 |
| Agent personality / safeguards | Prompt/personality, safety layers | 🚫 Out of Scope | P2 |
| Human in the loop | AI-to-human escalation, live monitoring | 📋 Planned | Conversation status supports it; no UI |

### 13.10 Admin / Settings / Governance

| Module | Charles Feature | Migration Status | Notes |
|---|---|---|---|
| Channel admin | Phone number config, webhook subscription state | ✅ Built | `channels` table, env-based config |
| Credentials | API keys, token rotation, health | 🔨 In Progress | `workspace_secret_bindings` migration; UI not complete |
| Feature flags | Per-tenant flags, kill switches | 🔨 In Progress | `packages/feature-flags` with env-backed defaults; Supabase storage planned |
| Roles and permissions | RBAC, queue access, tenant scope | ✅ Built | `member_role` enum, RLS policies, `workspace_members` |
| Runtime diagnostics | Queue depth, webhook rejections, replay tools | ✅ Built | `/internal/runtime`, `/internal/webhooks`, `/internal/webhook-rejections` |
| Compliance settings | Opt-in/out rules, retention, GDPR fields | 🔨 In Progress | `consent_logs` schema planned; no UI |

### 13.11 Summary Dashboard

| Category | Built | In Progress | Planned | TODO | Out of Scope | Total |
|---|---|---|---|---|---|---|
| Platform Core | 4 | 1 | 0 | 1 | 1 | 7 |
| Inbox / Operator | 0 | 4 | 1 | 1 | 0 | 6 |
| Audiences | 0 | 1 | 1 | 2 | 1 | 5 |
| Campaigns | 0 | 1 | 1 | 2 | 2 | 6 |
| Journeys | 0 | 3 | 3 | 5 | 2 | 13 |
| Templates / Studios | 1 | 1 | 1 | 1 | 0 | 4 |
| Analytics | 0 | 1 | 0 | 3 | 3 | 7 |
| Integrations | 0 | 2 | 0 | 1 | 2 | 5 |
| AI / Support | 0 | 0 | 1 | 0 | 6 | 7 |
| Admin / Governance | 2 | 3 | 0 | 0 | 0 | 5 |
| **TOTAL** | **7** | **17** | **8** | **16** | **17** | **65** |

**P0 completion:** ~60% of P0 items have at least a `Built` or `In Progress` status.
**Recommended next sprint focus:** Complete in-progress inbox items, opt-out handler, and 24h window enforcement — these are the highest-risk gaps before any operator can do real work.
