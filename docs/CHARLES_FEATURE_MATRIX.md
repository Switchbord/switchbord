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
