# Switchbord Campaigns v1 — Futura Linear Seed

Linear API creation was attempted from the agent environment but blocked/timed out. This file is the ready-to-create issue plan for the Campaigns v1 Futura project.

## Project

Title: Switchbord Campaigns v1 — Futura real send + routing

Description: Implement WhatsApp Campaigns v1 real sends, recipient fan-out, Futura template personalization, status reconciliation, and deterministic response routing.

Content:

# Goal
Enable GB Viaggi to send up to 1000 approved Italian WhatsApp marketing template messages to previous Futura resort customers, then deterministically route button replies without relying on agents.

# Approved initial template — superseded by compliance review
Original seed copy used a “better than online” claim. That claim is unsafe and must not be used.

Safe replacement body: Ciao {{1}}, siamo GB Viaggi. Per chi ha già soggiornato nei resort Futura possiamo preparare una selezione di *proposte dedicate*, aggiornata su *periodo e disponibilità*. Hai già prenotato le vacanze estive?
Footer: Rispondi STOP per non ricevere più offerte.
Buttons: Non ancora / Sì, già prenotato / Stop promozioni.
Canonical button IDs: futura_not_booked, futura_already_booked, marketing_opt_out.

# Definition of done
A campaign persists audience + route metadata; pre-tagged Futura audience materializes into campaign_recipients; immediate/scheduled launches queue campaign.dispatch; template sends include locale/components and {{1}} personalization; provider statuses reconcile to campaign_recipients; button replies normalize to canonical IDs; Non ancora and Sì già prenotato are never treated as STOP; marketing_opt_out records explicit opt-out; deterministic routes work; journey resume/buttonRoutes work; UI/runbook supports safe dry-run and 1000-contact rollout.

## Parent issue

Title: Campaigns v1: Futura real send + response routing
Priority: 2

Description:
Implement Switchbord Campaigns v1 so GB Viaggi can safely send the approved Futura repeat-customer WhatsApp campaign and route responses deterministically.

Product target: send up to 1000 Italian WhatsApp marketing messages to previous Futura resort customers with truthful repeat-customer proposals / condizioni dedicate. Do not claim better-than-online pricing.

Approved template — superseded by compliance review:
Original copy used an unsafe better-than-online claim and must not be used.
Safe replacement body: Ciao {{1}}, siamo GB Viaggi. Per chi ha già soggiornato nei resort Futura possiamo preparare una selezione di *proposte dedicate*, aggiornata su *periodo e disponibilità*. Hai già prenotato le vacanze estive?
Footer: Rispondi STOP per non ricevere più offerte.
Buttons: Non ancora / futura_not_booked; Sì, già prenotato / futura_already_booked; Stop promozioni / marketing_opt_out.

Implementation waves:
Wave 0: FUTURA-01.
Wave 1 parallel: FUTURA-02, FUTURA-04, FUTURA-06, FUTURA-08, optional FUTURA-12.
Wave 2 parallel: FUTURA-03, FUTURA-05, FUTURA-07, FUTURA-10.
Wave 3: FUTURA-09, FUTURA-11.

## Child issues

### FUTURA-01 — Campaigns v1 contracts for audience, template bindings, and response routes
Priority: 2
Branch: bord/futura-01-campaign-contracts
Dependencies: none

Define Campaigns v1 metadata contracts for audienceDefinition, templateBinding, personalization mapping, responseRoutes, launch safety metadata; preserve backwards compatibility; store under campaigns.metadata; validate button IDs futura_not_booked/futura_already_booked/marketing_opt_out; make /api/campaigns accept/pass through v1 fields.

Acceptance: create payload can include v1 fields; existing payloads still work; metadata persists; invalid route IDs fail; no messages sent.
Verification: pnpm --filter @repo/database typecheck; pnpm --filter app typecheck; pnpm typecheck.

### FUTURA-02 — Materialize campaign audiences into campaign_recipients
Priority: 2
Branch: bord/futura-02-recipient-materialization
Dependencies: FUTURA-01

Add materializeCampaignRecipientsInSupabase; support pre-tagged Futura audience/all contacts/current segmentDefinition; insert queued recipients idempotently; skip opted-out/unsubscribed; store materialization counts.

Acceptance: tagged audience creates queued recipients; rerun no duplicates; opted-out skipped; zero materialized recipients cannot launch.

### FUTURA-03 — Launch orchestration: queue campaign.dispatch for immediate and scheduled sends
Priority: 2
Branch: bord/futura-03-launch-orchestration
Dependencies: FUTURA-02

Launching validates workspace/status/template/queued recipients, marks running, queues campaign.dispatch, handles immediate and scheduled launches, batching, pause/cancel, no premature completion.

Acceptance: immediate launch queues dispatch; scheduled claim idempotent; 201+ recipients multiple batches; paused campaign stops; zero recipient fails safely.

### FUTURA-04 — Campaign template dispatch: locale, components, and contact personalization
Priority: 2
Branch: bord/futura-04-template-personalization
Dependencies: FUTURA-01

DispatchCampaign creates message/outbox payloads with templateLocale it, templateComponents, campaignId, campaignRecipientId; resolve {{1}} from contact name fallback cliente; ensure Cloud/MM API receives components; keep approved template quick replies.

Acceptance: Maria Rossi -> Maria; unnamed -> cliente; payloads contain locale/components/campaign IDs; fake Meta shape correct.

### FUTURA-05 — Provider status reconciliation for campaign_recipients and analytics
Priority: 2
Branch: bord/futura-05-status-reconciliation
Dependencies: FUTURA-03, FUTURA-04

Provider status webhooks update messages and campaign_recipients status/timestamps/errors via message/provider/campaignRecipient linkage; idempotent; analytics reflect counts; non-campaign messages unchanged.

Acceptance: sent/delivered/read/failed update recipients; duplicates safe; analytics correct.

### FUTURA-06 — Inbound template quick reply normalization + consent-safe handling
Priority: 2
Branch: bord/futura-06-button-normalization-consent
Dependencies: none

Extend normalized webhook messages with buttonId/buttonTitle/replyKind; normalize interactive.button_reply, interactive.list_reply, template message.type=button; store in payload; run detectConsentKeyword only for free-text inbound, not button replies; preserve STOP text opt-out.

Acceptance: template payload futura_not_booked normalizes; free-text STOP opts out; Non ancora button does not opt out.

### FUTURA-07 — Deterministic Futura campaign response routing
Priority: 2
Branch: bord/futura-07-response-routing
Dependencies: FUTURA-01, FUTURA-02, FUTURA-06

Route inbound campaign replies deterministically from campaign metadata; track responses on campaign_recipients or response payload; futura_not_booked tags/opens sales follow-up; futura_already_booked tags/no opt-out; marketing_opt_out records consent opt-out/unsubscribes/suppresses.

Acceptance: all three routes update state; duplicate webhooks idempotent; unknown button safe; workspace scoped.

### FUTURA-08 — Fix journey wait resume and buttonRoutes
Priority: 2
Branch: bord/futura-08-journey-resume-buttonroutes
Dependencies: FUTURA-06 preferred

Stop deleting wait rows before resume loads them; implement safe claim/snapshot; ensure one reply claims wait; implement buttonRoutes mapping; persist reply context.

Acceptance: resume no longer fails due deleted wait; buttonRoutes honored; duplicate replies do not double-resume; existing triggers work.

### FUTURA-09 — Campaign-to-journey attachment/start + Futura follow-up journey seed
Priority: 3
Branch: bord/futura-09-campaign-journey-attach
Dependencies: FUTURA-07, FUTURA-08

Add response route action startJourney with campaign context; idempotent start per campaign_recipient+route; seed/document Futura follow-up journey; no agents required.

Acceptance: response route starts journey; duplicates safe; journey context has campaign fields.

### FUTURA-10 — Campaign UI launch safeguards, previews, and dry-run controls
Priority: 2
Branch: bord/futura-10-campaign-ui-safeguards
Dependencies: FUTURA-01, FUTURA-02, FUTURA-03, FUTURA-04, FUTURA-07

Update /campaigns UI to show v1 config, recipient counts, template/locale/variables/routes; preflight checklist; dry-run/test send mode; disable invalid launch; confirmation.

Acceptance: exact Futura preview; launch disabled when invalid; dry-run only test audience; confirmation shows count/template/locale/STOP footer.

### FUTURA-11 — E2E dry-run fixtures and Futura launch runbook
Priority: 2
Branch: bord/futura-11-e2e-runbook
Dependencies: FUTURA-02 through FUTURA-10

Create fixture/script setup, integration/E2E dry-run path, simulate status callbacks and button replies; write operator runbook for audience prep/template approval/dry-run/launch/pause/monitoring/post-send.

Acceptance: runbook usable; dry-run proves all three routes; no real sends in tests; launch blocked until dry-run evidence.

### FUTURA-12 — Post-launch typed segment custom-field operators
Priority: 4
Branch: bord/futura-12-typed-segments
Dependencies: non-blocking

Fix custom_fields/metadata segment behavior, typed equals/contains/starts_with/in/gt/lt, reject unsupported operators, ensure preview/materialization parity.

Acceptance: numeric/date gt/lt work; strings rejected; tag-based Futura path unchanged.
