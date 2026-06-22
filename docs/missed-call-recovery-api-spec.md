# Missed-call recovery API spec

Source context checked: Linear BORD-827, BORD-831, BORD-543, BORD-772, BORD-397, BORD-435, current inbound webhook/workflow/journey code in `/root/switchbord`, and `/root/gb-campaign-outputs/missed_call_analysis/journey_map_summary.json`.

Status note: `journey_map_summary.json` was not present when this spec was written, so Section 3 uses the seven required MC-1 pathway stubs as the initial stable route IDs. If MC-1 later produces different IDs, add aliases in the route registry rather than breaking already-sent webhook payloads.

## 1. Inbound webhook payload schema

### Endpoint

Reuse the existing public inbound webhook surface:

```text
POST /api/v1/inbound-webhooks/{slug}
```

The `{slug}` resolves `inbound_webhook_configs.workspace_id`; the request body must never be trusted for tenancy. This feature adds a new config action:

```text
action_type = "missed_call_recovery"
```

Required DB/config follow-up:

- Extend the `inbound_webhook_configs_action_type_check` constraint from `('transactional_template_send')` to include `'missed_call_recovery'`.
- Extend the TypeScript `InboundWebhookActionType` union to include `'missed_call_recovery'`.
- Keep existing transactional-template behavior unchanged for existing configs.

### Authentication

Use the existing per-webhook HMAC secret. Do not introduce a new bearer API key scope for the webhook path.

Required headers:

```text
X-Switchbord-Signature: t=<unix timestamp seconds>,v1=<hex hmac sha256>
Idempotency-Key: <call_id>
Content-Type: application/json
```

Signature rules, matching the current inbound webhook implementation:

1. The sender signs the exact raw request body, not parsed/reformatted JSON.
2. Signed payload is `{timestamp}.{rawBody}`.
3. The HMAC key is `sha256(secret)` as hex, matching `signInboundWebhookPayload()` / current docs.
4. Timestamp tolerance is five minutes.
5. Do not accept raw secrets in query params or `x-switchbord-webhook-secret`; current route already rejects those.

T4 implementer note: use the existing `t=...,v1=...` format above, not `sha256=<digest>`.

Rationale: HMAC webhook configs are already workspace-scoped, one-time secret display is implemented, and the webhook sender is event-driven. API keys should remain for direct client-initiated REST APIs such as `/api/v1/template-sends`; they are not a better fit for inbound event verification.

### Canonical request body

The inbound body is a single missed-call event:

```json
{
  "caller_phone": "+393001234567",
  "missed_at": "2026-06-20T10:14:32.000Z",
  "call_id": "wildix-call-01J0ABCDEF123456789",
  "agent_name": "Francesca",
  "voicemail_transcript": "Buongiorno, chiamo per il preventivo...",
  "customer_name": "Mario Rossi",
  "is_known_customer": true,
  "repeat_attempt_count": 1,
  "urgency_flag": false,
  "pathway_id": "known_voicemail_intent"
}
```

Required fields:

- `caller_phone`
- `missed_at`
- `call_id`
- `agent_name`
- `voicemail_transcript` (nullable)
- `customer_name` (nullable)
- `is_known_customer`
- `repeat_attempt_count`
- `urgency_flag`
- `pathway_id`

Optional extension fields accepted by the API but not required for PR1:

- `source_system`: default `gb_call_intelligence`; allowed values `gb_call_intelligence`, `gbcrm_twenty`, `manual_import`, `test`.
- `twenty_task_id`: CRM task id when the event came through GBCRM/Twenty.
- `wildix_call_id`: if `call_id` is an internal DB UUID but the Wildix id should also be retained.
- `voicemail_summary`: short AI summary, max 2000 chars.
- `intent_label`: optional caller intent label from call-intelligence.
- `metadata`: small object for non-routing diagnostics, max 8KB JSON encoded.

Do not put secrets, raw headers, recordings, or Travio internal URLs in this body. `voicemail_transcript` is PII and should be capped; the body schema below caps it at 8000 chars.

### JSON Schema

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://switchbord.ai/schemas/missed-call-recovery-webhook.json",
  "title": "MissedCallRecoveryWebhook",
  "type": "object",
  "additionalProperties": false,
  "required": [
    "caller_phone",
    "missed_at",
    "call_id",
    "agent_name",
    "voicemail_transcript",
    "customer_name",
    "is_known_customer",
    "repeat_attempt_count",
    "urgency_flag",
    "pathway_id"
  ],
  "properties": {
    "caller_phone": {
      "type": "string",
      "description": "Caller phone in E.164 format.",
      "pattern": "^\\+[1-9][0-9]{6,14}$",
      "examples": ["+393001234567"]
    },
    "missed_at": {
      "type": "string",
      "format": "date-time",
      "description": "When the call was missed or voicemail was recorded. Must be UTC or include timezone."
    },
    "call_id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 256,
      "description": "Stable original call id. This is the canonical dedupe key across direct and CRM trigger paths."
    },
    "agent_name": {
      "type": "string",
      "minLength": 1,
      "maxLength": 160,
      "description": "Human or queue/extension name that missed the call. Use 'Unknown' if the upstream system cannot resolve it."
    },
    "voicemail_transcript": {
      "type": ["string", "null"],
      "maxLength": 8000,
      "description": "Voicemail transcript. Null for pure missed calls or silent voicemail."
    },
    "customer_name": {
      "type": ["string", "null"],
      "minLength": 1,
      "maxLength": 240,
      "description": "Name from Travio/CRM if known. Null for unknown callers."
    },
    "is_known_customer": {
      "type": "boolean",
      "description": "True when Travio/CRM enrichment matched an existing customer/person."
    },
    "repeat_attempt_count": {
      "type": "integer",
      "minimum": 0,
      "maximum": 100,
      "description": "Number of missed/voicemail attempts from this caller in the last 24h, including this call when upstream can compute it."
    },
    "urgency_flag": {
      "type": "boolean",
      "description": "True when call analysis or upstream rules classify the event as urgent."
    },
    "pathway_id": {
      "type": "string",
      "enum": [
        "known_voicemail_intent",
        "known_voicemail_unclear",
        "known_missed_no_voicemail",
        "unknown_voicemail_intent",
        "unknown_missed_no_voicemail",
        "repeat_caller",
        "urgent_flag"
      ],
      "description": "Stable route id from journey_map_summary.json. Repeat/urgent override normal known/unknown pathways."
    },
    "source_system": {
      "type": "string",
      "enum": ["gb_call_intelligence", "gbcrm_twenty", "manual_import", "test"],
      "default": "gb_call_intelligence"
    },
    "twenty_task_id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 256
    },
    "wildix_call_id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 256
    },
    "voicemail_summary": {
      "type": "string",
      "minLength": 1,
      "maxLength": 2000
    },
    "intent_label": {
      "type": "string",
      "minLength": 1,
      "maxLength": 120
    },
    "metadata": {
      "type": "object",
      "additionalProperties": true,
      "maxProperties": 50
    }
  },
  "allOf": [
    {
      "if": { "properties": { "is_known_customer": { "const": false } } },
      "then": { "properties": { "customer_name": { "type": "null" } } }
    },
    {
      "if": { "properties": { "pathway_id": { "const": "known_missed_no_voicemail" } } },
      "then": { "properties": { "voicemail_transcript": { "type": "null" } } }
    },
    {
      "if": { "properties": { "pathway_id": { "const": "unknown_missed_no_voicemail" } } },
      "then": { "properties": { "voicemail_transcript": { "type": "null" } } }
    }
  ]
}
```

Implementation notes:

- Validate with Zod in the adapter/route and keep this JSON Schema as docs/source-of-truth for external senders.
- If upstream sends `repeat_attempt_count >= 2`, Switchbord should route as `repeat_caller` unless the upstream already set `pathway_id = urgent_flag`; urgent wins over repeat.
- If `urgency_flag = true`, Switchbord should route as `urgent_flag` unless the pathway route registry explicitly disables urgency override for testing.

### Pathway route registry

The payload chooses a `pathway_id`; it must not choose arbitrary workflow/journey/template ids. Switchbord must resolve `pathway_id` through server-side configuration.

Recommended route shape for the first implementation:

```json
{
  "missed_call_recovery": {
    "default_channel_id": "0738f226-c386-4fda-b39c-d13188310fc8",
    "pathway_routes": {
      "known_voicemail_intent": {
        "primitive": "journey",
        "journey_id": "<published journey uuid>",
        "template_name": "gbv_mc_known_intent_v1"
      },
      "known_voicemail_unclear": {
        "primitive": "journey",
        "journey_id": "<published journey uuid>",
        "template_name": "gbv_mc_known_nointent_v1"
      },
      "known_missed_no_voicemail": {
        "primitive": "template_send",
        "template_name": "gbv_mc_known_nointent_v1",
        "template_locale": "it"
      },
      "unknown_voicemail_intent": {
        "primitive": "template_send",
        "template_name": "gbv_mc_unknown_v1",
        "template_locale": "it"
      },
      "unknown_missed_no_voicemail": {
        "primitive": "template_send",
        "template_name": "gbv_mc_unknown_v1",
        "template_locale": "it"
      },
      "repeat_caller": {
        "primitive": "journey",
        "journey_id": "<repeat/escalation journey uuid>",
        "priority": "high",
        "template_name": "gbv_mc_known_intent_v1"
      },
      "urgent_flag": {
        "primitive": "workflow",
        "workflow_id": "<urgent escalation workflow uuid>",
        "priority": "urgent"
      }
    }
  }
}
```

Where to store this:

- PR1 can store the route object in `inbound_webhook_configs.mapping` for `action_type='missed_call_recovery'`, or in a small typed constant for the GB Viaggi workspace if UI/config is not ready yet. If using `mapping`, extend the current TypeScript type beyond `Record<string, string>` for this action only.
- PR2 should move this into `workflow_definitions.trigger_config` / builder-managed config once the workflow builder is ready.

Route execution rules:

1. Insert/dedupe `call_events` before any customer-visible side effect.
2. Resolve `pathway_id` against the server-side route registry.
3. Resolve or create the contact by `(workspace_id, caller_phone)` unless the route is configured with `require_existing_contact: true`.
4. Enforce opt-out before enqueueing any send.
5. Enforce approved Utility template before enqueueing any template send or journey first message.
6. Use stable downstream idempotency keys:
   - Template send `clientMessageId` / `idempotencyKey`: `missed_call_recovery:{call_id}`.
   - Journey trigger outbox dedupe key: `missed_call_recovery:{call_id}:{journey_id}`.
   - Workflow run trigger ref: `call_event:{call_event_id}`.
7. Update `call_events.recovery_status`, `recovery_message_id`, `journey_run_id`, `workflow_run_id`, or `error_code` after the side effect attempt.

### Success responses

First accepted event, side effect queued:

```http
HTTP/1.1 201 Created
Content-Type: application/json
```

```json
{
  "status": "queued",
  "action_type": "missed_call_recovery",
  "run_id": "inbound-run-uuid",
  "call_event_id": "call-event-uuid",
  "dedupe_key": "wildix-call-01J0ABCDEF123456789",
  "reused": false,
  "pathway_id": "known_voicemail_intent",
  "primitive": "journey",
  "action_queued": "journey_trigger",
  "journey_id": "journey-uuid",
  "message_id": null,
  "workflow_run_id": null,
  "dry_run": false
}
```

Duplicate event, no side effect repeated:

```http
HTTP/1.1 200 OK
Content-Type: application/json
```

```json
{
  "status": "skipped_duplicate",
  "action_type": "missed_call_recovery",
  "run_id": "inbound-run-uuid-or-existing-run-uuid",
  "call_event_id": "existing-call-event-uuid",
  "dedupe_key": "wildix-call-01J0ABCDEF123456789",
  "reused": true,
  "pathway_id": "known_voicemail_intent",
  "primitive": "journey",
  "action_queued": "none",
  "dry_run": false
}
```

Dry-run config:

```json
{
  "status": "dry_run",
  "action_type": "missed_call_recovery",
  "run_id": "inbound-run-uuid",
  "call_event_id": "call-event-uuid",
  "reused": false,
  "pathway_id": "unknown_missed_no_voicemail",
  "primitive": "template_send",
  "action_queued": "none",
  "dry_run": true,
  "validated_template_name": "gbv_mc_unknown_v1"
}
```

### Error responses

4xx responses are terminal for the sender; gb-call-intelligence should record the failure and not retry automatically. 5xx responses are retryable.

| HTTP | `error` | Retry? | Meaning / required behavior |
| --- | --- | --- | --- |
| 400 | `invalid_json` | No | Body was not valid JSON. No `call_events` row. |
| 400 | `invalid_request` | No | Schema validation failed. Return `issues` from Zod. No side effects. |
| 400 | `invalid_pathway_id` | No | `pathway_id` is unknown or not configured for this webhook. Insert `call_events` with `recovery_status='skipped_no_route'` when possible. |
| 401 | `missing_signature`, `missing_timestamp`, `expired_timestamp`, `invalid_signature` | No | Existing HMAC verification errors. Do not reserve verified idempotency. |
| 404 | `webhook_not_found_or_disabled` | Maybe after config fix | Existing disabled/unknown config behavior. |
| 404 | `contact_not_found` | No | Only for routes configured with `require_existing_contact=true`. Default PR1 should create/minimally hydrate a contact for one-shot template sends. |
| 409 | `duplicate_call_id_conflict` | No | Same `(workspace_id, call_id)` exists with materially different caller phone or missed timestamp. Do not send. Return existing `call_event_id`. |
| 422 | `contact_opted_out` | No | Contact `consent_state='opted_out'` or `subscriber_status='unsubscribed'`. Insert/update `call_events` as `skipped_consent_blocked`; do not send. |
| 422 | `consent_unknown` | No | Workspace policy requires explicit opt-in for this route/template and the contact consent is `unknown`. Default missed-call Utility routes may allow unknown consent only when workspace policy permits it. |
| 422 | `template_not_found` | No | Route references a missing template. |
| 422 | `template_not_approved` | No | Template exists but `status != 'approved'` or `category != 'utility'`. |
| 422 | `journey_not_ready` | No | Journey route references a missing/non-active/unpublished journey. |
| 422 | `workflow_not_ready` | No | Workflow route is not active or workflow execution is still dry-run only. |
| 429 | `rate_limited` | Yes with backoff | Public/workspace rate limit. |
| 500 | `inbound_webhook_failed` | Yes | Unexpected server error. Side-effect state must be recoverable through idempotency. |

Example terminal error:

```json
{
  "error": "template_not_approved",
  "message": "Template gbv_mc_unknown_v1 is not approved Utility in locale it.",
  "run_id": "inbound-run-uuid",
  "call_event_id": "call-event-uuid",
  "pathway_id": "unknown_missed_no_voicemail"
}
```

## 2. Trigger path comparison and recommendation

| Option | Path | Pros | Cons | Complexity (1-5) | MVP recommendation | Later recommendation |
| --- | --- | --- | --- | ---: | --- | --- |
| A | `gb-call-intelligence -> Switchbord` directly after CRM task creation | Fastest path; uses the service that already has call status, transcript, Travio enrichment, call analyses, repeat count, and original call id; does not wait for BORD-435; simpler failure ownership; can feature-flag with `SWITCHBORD_WEBHOOK_URL`. | Switchbord is coupled to call-intelligence deployment/config; GBCRM/Twenty is not the sole event source; if call-intelligence succeeds in CRM task creation but fails Switchbord notify, reconciliation is in call-intelligence. | 2 | Yes. Ship this first. | Keep as canonical low-latency path even after CRM webhooks exist. |
| B | `GBCRM/Twenty outbound webhook -> Switchbord` when a missed-call task is created | CRM becomes the event hub; easier to replay from CRM task timeline; aligns with BORD-435 outbound webhook infrastructure; useful if multiple call systems write CRM tasks. | BORD-435 is backlog and non-trivial; Twenty may not carry all transcript/analysis fields without additional adapter work; more moving pieces and possible delay; outbound webhook security/delivery ledger must be built first. | 4 | No. Do not block missed-call MVP on this. | Add after BORD-435/BORD-801 shape is stable. |
| C | Both paths feed the same Switchbord inbound webhook contract with the same `call_id` dedupe key | Most resilient; supports low-latency direct notify plus CRM replay/backfill; lets CRM become a recovery source if call-intelligence notify fails; same Switchbord handler and `call_events` dedupe. | Requires strict canonical `call_id` discipline; needs conflict detection when the two sources disagree; more test matrix; source precedence rules needed. | 3 | Design for it, but only enable Option A initially. | Recommended target once BORD-435 exists. |

Recommendation:

1. MVP: implement Option A in gb-call-intelligence, immediately after the CRM task is created or confirmed to already exist. Use the Switchbord HMAC inbound webhook with `Idempotency-Key: {call_id}`.
2. Schema now: include optional `source_system` and `twenty_task_id` fields so Option B/C can reuse the exact same contract.
3. Later: enable Option C. GBCRM/Twenty outbound webhooks should send the same `call_id`, not the Twenty task id, as the dedupe key. Put the Twenty task id in `twenty_task_id` only.
4. Conflict rule for Option C: if an existing `(workspace_id, call_id)` row has a different `caller_phone` or a `missed_at` delta greater than 60 seconds, return `409 duplicate_call_id_conflict`, store the second payload in an error/audit field or run log summary, and do not send again.

## 3. Pathway-to-primitive mapping

Current Switchbord capability baseline:

- `/api/v1/template-sends` can send an approved Utility template to a phone number without an existing conversation and is idempotent through `clientMessageId` / `idempotencyKey`.
- Existing journey engine is production-capable for published journeys. It supports `send_template`, `send_interactive`, `send_flow`, `wait_for_reply`, `condition`, `set_attribute`, `tag`, `handoff`, and `end`. It starts through `journey_trigger` outbox jobs and can wait for replies.
- Current workflow engine foundation has `workflow_definitions`, `workflow_runs`, and `workflow_run_steps`, but the runner is dry-run only and currently validates only `webhook -> send_template`. BORD-831 guided builder is Todo. Workflow `trigger_type` is a text check constraint, not a Postgres enum.

Initial pathway IDs use the required MC-1 stubs because `journey_map_summary.json` was absent.

| Pathway ID | MC-1 stub | Trigger condition | Recommended primitive | Can ship with today's primitives? | Requires workflow/BORD-831? | Implementation notes |
| --- | --- | --- | --- | --- | --- | --- |
| `known_voicemail_intent` | Known customer + voicemail with clear intent | `is_known_customer=true`, transcript present, intent label/keywords show booking/quote/change/cancel/general info, not urgent/repeat override | Journey with reply-wait branches | Yes, if the journey is manually created and published | Not for MVP; yes for no-code builder/conditional authoring | Use `journey_trigger` with `triggerContext.callEventId`, `callId`, `customerName`, `agentName`, `intentLabel`, `voicemailSummary`. First node sends `gbv_mc_known_intent_v1`; wait for reply buttons/text; branch to callback/handoff/booking flow. |
| `known_voicemail_unclear` | Known customer + voicemail unclear/silent | `is_known_customer=true`, voicemail null/short/silent or low-confidence intent, no urgent/repeat override | Journey with simple reply wait; template-only fallback acceptable | Yes | Not for MVP; yes for no-code builder | First message should acknowledge missed call without pretending to know intent. Journey waits for “write here” vs “call me back” response. |
| `known_missed_no_voicemail` | Known customer + pure missed call | Known customer, no voicemail transcript | Simple one-shot Utility template for PR1; journey if button branch is needed | Yes | No | Use `/api/v1/template-sends` equivalent with `gbv_mc_known_nointent_v1`. If the template has quick replies and a reply-wait is required, route through a published journey instead. |
| `unknown_voicemail_intent` | Unknown number + voicemail with content | `is_known_customer=false`, transcript present and useful, no urgent/repeat override | Simple one-shot Utility template first; optional journey after contact creation | Yes | No for first send; workflow later for enrichment/branching | Create/minimally hydrate contact by phone. Use `gbv_mc_unknown_v1` or intent-specific unknown template. Do not include Travio-only claims. |
| `unknown_missed_no_voicemail` | Unknown number + pure missed call | Unknown number, no voicemail transcript | Simple one-shot Utility template | Yes | No | Lowest-risk MVP route. Template introduces GB Viaggi and asks whether to continue on WhatsApp or get a callback. |
| `repeat_caller` | Repeat caller, 2+ attempts in 24h | `repeat_attempt_count >= 2` unless urgent override wins | Journey plus high-priority metadata/operator alert; workflow later for clean condition/action composition | Partially | Yes for product-grade conditional escalation and durable internal task creation | PR1 can hardcode priority in `call_events` and route to a repeat-caller journey. Existing journey `handoff` is not enough if a durable operator task is required; implement task/alert as workflow/action follow-up. |
| `urgent_flag` | Urgent flag from call_analyses | `urgency_flag=true` or analysis says distress/complaint/management attention | Workflow with conditional steps and operator escalation; PR1 can fail closed or route to a special urgent journey | Partially | Yes | Urgent should override other pathways. For MVP, enqueue a high-priority journey/template only if an approved urgent route exists; otherwise store `call_events.recovery_status='skipped_no_route'` and surface for operator review. Full version needs workflow action for assignment/task/alert plus template send. |

What requires workflow engine completion:

- Full no-code pathway authoring and route selection in the Workflows UI.
- `call_missed` / missed-call-specific trigger type in `workflow_definitions.trigger_type` and `workflow_runs.trigger_type` checks.
- Production execution of workflow actions beyond dry-run validation.
- Durable operator escalation/task actions for repeat and urgent pathways.
- Run history/promotion controls for live workflow execution.

What does not require workflow completion:

- HMAC ingest and validation.
- `call_events` dedupe/audit table.
- One-shot Utility template sends for pathways 3, 4, and 5.
- Starting already-published journeys for pathways 1 and 2, and optionally 6, through `journey_trigger` outbox jobs.

## 4. `call_events` migration SQL

The table is workspace-scoped and intentionally separates telephony metadata from WhatsApp `messages`. It is the dedupe source, attribution join point, and audit trail for missed-call recovery.

```sql
begin;

create table if not exists public.call_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,

  -- Original telephony identity. Unique per workspace so direct call-intelligence
  -- and later GBCRM/Twenty replay dedupe to the same row.
  call_id text not null,
  source_system text not null default 'gb_call_intelligence',
  wildix_call_id text,
  twenty_task_id text,

  -- Caller/contact identity.
  caller_phone text not null,
  contact_id uuid references public.contacts(id) on delete set null,
  conversation_id uuid references public.conversations(id) on delete set null,
  channel_id uuid references public.channels(id) on delete set null,

  -- Call facts.
  missed_at timestamptz not null,
  agent_name text not null,
  voicemail_transcript text,
  voicemail_summary text,
  customer_name text,
  is_known_contact boolean not null default false,
  repeat_attempt_count integer not null default 0,
  urgency_flag boolean not null default false,
  intent_label text,
  pathway_id text not null,

  -- Recovery execution / attribution.
  recovery_status text not null default 'received',
  recovery_primitive text,
  recovery_sent_at timestamptz,
  recovery_message_id uuid references public.messages(id) on delete set null,
  journey_id uuid references public.journeys(id) on delete set null,
  journey_run_id uuid,
  workflow_id uuid,
  workflow_run_id uuid,
  outbox_job_id uuid,

  -- Error/audit. raw_payload is the canonical request body only; do not store
  -- headers, secrets, recordings, or Travio internal URLs here.
  error_code text,
  error_message text,
  raw_payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),

  constraint call_events_workspace_call_id_unique unique (workspace_id, call_id),
  constraint call_events_caller_phone_e164_check
    check (caller_phone ~ '^\+[1-9][0-9]{6,14}$'),
  constraint call_events_source_system_check
    check (source_system in ('gb_call_intelligence', 'gbcrm_twenty', 'manual_import', 'test')),
  constraint call_events_repeat_attempt_count_check
    check (repeat_attempt_count >= 0),
  constraint call_events_raw_payload_object_check
    check (jsonb_typeof(raw_payload) = 'object'),
  constraint call_events_recovery_status_check
    check (recovery_status in (
      'received',
      'dry_run',
      'queued',
      'sent',
      'skipped_duplicate',
      'skipped_no_route',
      'skipped_consent_blocked',
      'skipped_template_not_ready',
      'failed'
    )),
  constraint call_events_recovery_primitive_check
    check (
      recovery_primitive is null
      or recovery_primitive in ('template_send', 'journey', 'workflow', 'operator_alert')
    )
);

create index if not exists idx_call_events_workspace_missed_at
  on public.call_events (workspace_id, missed_at desc);

create index if not exists idx_call_events_workspace_phone
  on public.call_events (workspace_id, caller_phone, missed_at desc);

create index if not exists idx_call_events_workspace_pathway
  on public.call_events (workspace_id, pathway_id, missed_at desc);

create index if not exists idx_call_events_workspace_recovery_status
  on public.call_events (workspace_id, recovery_status, created_at desc);

create index if not exists idx_call_events_contact
  on public.call_events (contact_id, missed_at desc)
  where contact_id is not null;

create index if not exists idx_call_events_recovery_message
  on public.call_events (recovery_message_id)
  where recovery_message_id is not null;

drop trigger if exists call_events_set_updated_at on public.call_events;
create trigger call_events_set_updated_at
before update on public.call_events
for each row execute function app.set_updated_at();

alter table public.call_events enable row level security;

-- Audit posture: authenticated clients can read rows for their workspace, but
-- inserts/updates/deletes should go through service-role API routes, not broad
-- direct client policies.
drop policy if exists "call events read access" on public.call_events;
create policy "call events read access"
on public.call_events
for select
to authenticated
using (app.has_workspace_access(workspace_id));

commit;
```

Adapter notes:

- Generated Supabase types may lag this table. Use a narrow local shim in the adapter rather than broad `(admin as any)` casts where practical.
- Use a single transaction or carefully ordered idempotent writes: insert `call_events` first; if conflict, read and return `reused=true`; only the winner enqueues a send/journey/workflow.
- If `sendTransactionalTemplateInSupabase` returns `reused=true` for the downstream message idempotency key, still mark the call event as recovered/reused rather than sending again.
- Store only summarized payloads in `inbound_webhook_runs` as the current adapter does. `call_events.raw_payload` may store the canonical body for audit, but should be capped by request validation and protected by RLS.

## 5. Implementation sequencing

### PR1 — Ingest, dedupe, and existing primitives

Can ship without BORD-831 completion.

Scope:

1. Add the `call_events` migration above.
2. Extend `inbound_webhook_configs.action_type` DB check and TypeScript union to include `missed_call_recovery`.
3. Add a Zod validator matching Section 1.
4. Reuse existing HMAC verification and `Idempotency-Key` extraction.
5. For `action_type='missed_call_recovery'`:
   - Validate payload.
   - Apply urgency/repeat override normalization.
   - Insert `call_events` with unique `(workspace_id, call_id)`.
   - On conflict, return `200 skipped_duplicate` and do not enqueue anything.
   - Resolve contact by `(workspace_id, caller_phone)`; create a minimal contact for template-send routes when allowed.
   - Enforce opt-out and template approval.
   - Route through the server-side pathway registry.
   - Use existing `sendTransactionalTemplateInSupabase` for one-shot routes.
   - Use existing `journey_trigger` outbox job for published journey routes.
   - Update `call_events` with `recovery_status`, `recovery_message_id`, `journey_id`, `outbox_job_id`, or error fields.
6. Tests:
   - Valid payload returns 201 and inserts one `call_events` row.
   - Duplicate `call_id` returns 200/reused and does not call template/journey enqueue twice.
   - Invalid signature does not reserve call id.
   - Unknown pathway returns 400/422 with no customer-visible send.
   - Opt-out blocks send.
   - Template missing/not approved blocks send.
   - Journey route rejects missing/non-active/unpublished journey.

Suggested PR1 route defaults:

- `known_missed_no_voicemail`, `unknown_voicemail_intent`, `unknown_missed_no_voicemail`: one-shot template send.
- `known_voicemail_intent`, `known_voicemail_unclear`: journey trigger if the configured journey exists; otherwise terminal `journey_not_ready`.
- `repeat_caller`: route to repeat journey if configured; otherwise one-shot template with `priority='high'` metadata or terminal `journey_not_ready` depending on operator preference.
- `urgent_flag`: fail closed with `workflow_not_ready`/`skipped_no_route` unless a reviewed urgent route is configured.

### PR2 — Workflow trigger and production route registry

This is the BORD-831/BORD-827 bridge.

Scope:

1. Extend workflow trigger checks from `('webhook','button','message_event','schedule','manual')` to include `call_missed` if using a distinct trigger type. Because the current migration uses text checks, this is `ALTER TABLE ... DROP CONSTRAINT ... ADD CONSTRAINT ...`, not `ALTER TYPE ADD VALUE`.
2. Add a generic workflow runner entry point for missed-call context:
   - Input summary references `call_event_id`, `call_id`, `pathway_id`, and payload keys only.
   - No raw transcript in workflow run summaries unless explicitly redacted/truncated.
   - Trigger ref should be `call_event:{id}`.
3. Productionize workflow `send_template` execution behind live-publish controls. Current `runWebhookWorkflowDryRunInSupabase` only validates dry-run actions.
4. Add workflow actions/conditions needed by missed-call recovery:
   - Condition on `pathway_id`, `urgency_flag`, `repeat_attempt_count`, `is_known_customer`, and `intent_label`.
   - Send approved Utility template.
   - Add label / assign conversation / create operator task or alert for repeat/urgent cases.
5. Move route registry out of hardcoded PR1 config and into builder-managed workflow/trigger config.
6. Add run history views showing call id, pathway, route, status, and terminal error without leaking transcripts by default.

### PR3 — Second trigger path, templates, and operational polish

Scope:

1. Add/verify the first approved template set:
   - `gbv_mc_known_intent_v1`
   - `gbv_mc_known_nointent_v1`
   - `gbv_mc_unknown_v1`
2. Add sample workflow/journey fixtures documenting the seven pathway routes and expected trigger context.
3. Enable Option A from gb-call-intelligence in staging/preview with feature flags:
   - `SWITCHBORD_WEBHOOK_URL`
   - `SWITCHBORD_WEBHOOK_SECRET`
   - `JOURNEY_MAP_PATH`
4. Add Option B/C only after BORD-435 outbound webhook infrastructure exists:
   - GBCRM/Twenty sends the same Section 1 body.
   - `call_id` remains the original call id, not the CRM task id.
   - `source_system='gbcrm_twenty'`, `twenty_task_id=<task id>`.
5. Observability:
   - dashboard/query for `call_events.recovery_status` by day/pathway.
   - alert for `failed`, `skipped_no_route`, `skipped_template_not_ready`, and urgent calls not recovered within SLA.
   - reconciliation query for call-intelligence rows with `switchbord_notified_at is null` and Switchbord `call_events` gaps.

### Explicit non-goals for the first Switchbord PR

- Do not build a generic outbound CRM webhook system inside missed-call PR1; that belongs to BORD-435.
- Do not make workflow execution live by bypassing dry-run safety controls.
- Do not store raw request headers, secrets, recordings, or Travio backoffice URLs in run logs.
- Do not let a payload-supplied `pathway_id` directly select arbitrary template/workflow/journey ids.
- Do not send Marketing templates for missed-call recovery unless a separate reviewed consent/legal decision approves that route.
