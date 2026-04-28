# BORD-433 — Futura E2E dry-run and launch runbook

This is the durable operator runbook for the Futura WhatsApp campaign launch-readiness package. It covers seed fixtures, template approval, draft save, materialization, preview, confirmed launch, inbound checks, opt-out checks, pause, rollback, kill switch, and monitoring.

Related package:

- `planning/campaigns/futura-dry-run-fixtures.json`
- `planning/futura/futura-strategy-templates-compliance.md`
- `planning/campaigns/bord-431-campaign-journey-descope.md`

## Launch scope

Supported for MVP launch:

- tagged or segmented Futura audiences;
- approved Italian WhatsApp MARKETING template sends;
- `campaigns.metadata` v1 contract for `audienceDefinition`, `templateBinding`, `responseRoutes`, and `launchSafety`;
- recipient snapshot rows in `campaign_recipients` before dispatch;
- personalized body variable `{{1}}` from `contact.first_name` with fallback `cliente`;
- deterministic button response handling for `futura_not_booked`, `futura_already_booked`, and `marketing_opt_out`;
- contact tagging, contact metadata/status updates, open conversation routing, and opt-out recording.

Not supported for MVP launch:

- BORD-431 `start_journey` campaign response route execution. Manual human follow-up is the launch path until the campaign-to-journey follow-up PR ships.

## Required seed fixtures

Use `planning/campaigns/futura-dry-run-fixtures.json` as the fixture contract. Replace IDs and phone numbers with staging or production-safe values before loading.

Minimum seed set:

| Seed | State | Expected use |
| --- | --- | --- |
| Maria Rossi | `subscribed`, `opted_in`, tag `Futura` | Tap `futura_not_booked`. |
| Luca Bianchi | `subscribed`, `opted_in`, tag `Futura` | Tap `futura_already_booked`. |
| Giulia Verdi | `subscribed`, `opted_in`, tag `Futura` | Tap `marketing_opt_out`. |
| Opt Out Seed | `unsubscribed`, `opted_out`, tag `Futura` | Must not materialize or send. |
| Fallback Name Seed | `subscribed`, `opted_in`, tag `Futura`, no name | Must render `cliente` for `{{1}}`. |

Before dry-run, verify the seed tag and consent state:

```sql
select
  c.id,
  c.name,
  c.phone,
  c.subscriber_status,
  c.consent_state,
  c.metadata->>'seed_case' as seed_case,
  array_agg(t.label order by t.label) as tags
from contacts c
left join contact_tag_links ctl on ctl.contact_id = c.id
left join contact_tags t on t.id = ctl.tag_id
where c.workspace_id = :workspace_id
  and (c.metadata->>'seed_case') is not null
group by c.id
order by seed_case;
```

## Approved template requirements

The send must use an approved Meta WhatsApp template that matches `planning/futura/futura-strategy-templates-compliance.md`:

- category: `MARKETING`;
- language: `it`;
- body: safe Futura repeat-guest copy with WhatsApp-bolded value propositions, no superiority claim, no "better than online" language, and no guaranteed discount;
- footer: `Rispondi STOP per non ricevere più offerte.`;
- quick reply buttons with canonical payload IDs:
  - `futura_not_booked` shown as `Non ancora`;
  - `futura_already_booked` shown as `Sì, già prenotato`;
  - `marketing_opt_out` shown as `Stop promozioni`.

Template verification query:

```sql
select id, name, category, language, status, components, updated_at
from templates
where workspace_id = :workspace_id
  and name = 'futura_repeat_guest_check_it';
```

Required result: one approved template in Italian whose components include body variable `{{1}}`, the STOP footer, bolded body value propositions, and the three quick replies above. The opt-out quick reply must not be visible as `STOP`.

## Draft save contract

Create or edit the campaign draft with the fixture metadata. The production Futura response routes must not include `start_journey` until BORD-431 ships.

```json
{
  "audienceDefinition": {
    "kind": "tags",
    "tagLabels": ["Futura"],
    "snapshotAt": "2026-04-28T00:00:00.000Z"
  },
  "templateBinding": {
    "templateName": "futura_repeat_guest_check_it",
    "locale": "it",
    "variables": [
      {
        "component": "body",
        "index": 0,
        "source": "contact.first_name",
        "fallback": "cliente"
      }
    ]
  },
  "responseRoutes": {
    "futura_not_booked": {
      "label": "Non ho ancora prenotato",
      "actions": [
        { "type": "tag_contact", "tagLabel": "futura_not_booked" },
        { "type": "open_conversation", "queue": "sales" },
        { "type": "set_contact_attribute", "attribute": "futura_response", "value": "not_booked" }
      ]
    },
    "futura_already_booked": {
      "label": "Ho già prenotato",
      "actions": [
        { "type": "tag_contact", "tagLabel": "futura_already_booked" },
        { "type": "set_contact_attribute", "attribute": "futura_response", "value": "already_booked" }
      ]
    },
    "marketing_opt_out": {
      "label": "Non voglio ricevere messaggi",
      "actions": [{ "type": "record_opt_out", "reason": "marketing_button" }]
    }
  },
  "launchSafety": {
    "requireDryRun": true,
    "maxRecipients": 5,
    "requireOptOutFooter": true
  }
}
```

Draft verification:

```sql
select
  id,
  name,
  status,
  audience,
  metadata->'audienceDefinition' as audience_definition,
  metadata->'templateBinding' as template_binding,
  metadata->'responseRoutes' as response_routes,
  metadata->'launchSafety' as launch_safety
from campaigns
where workspace_id = :workspace_id
  and id = :campaign_id;
```

Required result:

- `status = 'draft'` before launch;
- `templateBinding.templateName = 'futura_repeat_guest_check_it'`;
- `templateBinding.locale = 'it'`;
- only canonical route keys appear under `responseRoutes`;
- no action has `type = 'start_journey'`.

## Materialize and preview

Materialize recipients before dispatch. Treat `campaign_recipients` as the frozen send ledger.

Expected materialization result for the fixture package:

- four consenting seeds may materialize;
- the opted-out seed must be skipped;
- duplicate materialization must not create duplicate rows;
- campaign metadata should record materialization counts.

Verification queries:

```sql
select status, count(*)
from campaign_recipients
where workspace_id = :workspace_id
  and campaign_id = :campaign_id
group by status
order by status;
```

```sql
select
  cr.id,
  cr.contact_id,
  c.name,
  c.phone,
  c.subscriber_status,
  c.consent_state,
  c.metadata->>'seed_case' as seed_case,
  cr.status,
  cr.error_code,
  cr.message_id
from campaign_recipients cr
join contacts c on c.id = cr.contact_id
where cr.workspace_id = :workspace_id
  and cr.campaign_id = :campaign_id
order by c.metadata->>'seed_case';
```

```sql
select metadata->'materialization' as materialization
from campaigns
where workspace_id = :workspace_id
  and id = :campaign_id;
```

Required result:

- no row for `seed_case = 'must_not_materialize'`;
- no duplicate `(campaign_id, contact_id)` rows;
- materialized count matches the launch decision record;
- queued count does not exceed `launchSafety.maxRecipients` during dry-run.

## Dispatch dry-run and outbound verification

For a no-real-send dry-run, use the staging provider/fake provider path where available. Do not use a production WABA or live customer phone numbers.

After dispatch starts, inspect outbound messages and outbox jobs:

```sql
select
  m.id,
  m.conversation_id,
  m.contact_id,
  m.direction,
  m.status,
  m.send_mode,
  m.author_label,
  m.payload->>'templateName' as template_name,
  m.payload->>'templateLocale' as template_locale,
  m.payload->'templateComponents' as template_components,
  m.payload->>'campaignId' as campaign_id,
  m.payload->>'campaignRecipientId' as campaign_recipient_id,
  m.created_at
from messages m
where m.workspace_id = :workspace_id
  and m.payload->>'campaignId' = :campaign_id
order by m.created_at;
```

```sql
select
  id,
  job_type,
  status,
  priority,
  scheduled_at,
  started_at,
  finished_at,
  attempt_count,
  max_attempts,
  dedupe_key,
  payload,
  result,
  last_error
from outbox_jobs
where workspace_id = :workspace_id
  and (
    payload->>'campaignId' = :campaign_id
    or dedupe_key like ('campaign.dispatch:' || :campaign_id || '%')
  )
order by created_at;
```

Required result:

- `messages.send_mode = 'template'`;
- `messages.author_label = 'Campaign'`;
- template name and locale match the approved Italian template;
- each `campaign_recipient_id` maps to one recipient;
- `templateComponents` includes `Maria`, `Luca`, `Giulia`, and fallback `cliente` for the no-name seed;
- `campaign.dispatch` and message dispatch jobs drain without unexpected `failed` rows.

## Inbound button tap checks

Tap the real WhatsApp buttons from seed devices or replay provider webhook payloads in staging. Verify by button ID, not by display text.

### `futura_not_booked`

```sql
select
  cr.response_button_id,
  cr.responded_at,
  cr.metadata->'campaignResponse' as campaign_response,
  c.metadata->>'futura_response' as futura_response,
  conv.status as conversation_status,
  conv.metadata->'campaignResponseRoute' as conversation_route
from campaign_recipients cr
join contacts c on c.id = cr.contact_id
left join conversations conv on conv.contact_id = c.id and conv.workspace_id = c.workspace_id
where cr.workspace_id = :workspace_id
  and cr.campaign_id = :campaign_id
  and c.metadata->>'seed_case' = 'not_booked_reply';
```

Required result: `response_button_id = 'futura_not_booked'`, `futura_response = 'not_booked'`, tag `futura_not_booked` is linked, and the conversation is open or routed to the sales queue for manual follow-up.

### `futura_already_booked`

```sql
select
  cr.response_button_id,
  cr.responded_at,
  cr.metadata->'campaignResponse' as campaign_response,
  c.metadata->>'futura_response' as futura_response
from campaign_recipients cr
join contacts c on c.id = cr.contact_id
where cr.workspace_id = :workspace_id
  and cr.campaign_id = :campaign_id
  and c.metadata->>'seed_case' = 'already_booked_reply';
```

Required result: `response_button_id = 'futura_already_booked'`, `futura_response = 'already_booked'`, tag `futura_already_booked` is linked, and no opt-out is recorded. If a journey is needed, assign a human follow-up task manually because BORD-431 is not implemented.

### `marketing_opt_out`

```sql
select
  cr.response_button_id,
  cr.responded_at,
  c.subscriber_status,
  c.consent_state,
  ce.event_type,
  ce.source,
  ce.actor,
  ce.metadata
from campaign_recipients cr
join contacts c on c.id = cr.contact_id
left join consent_events ce
  on ce.contact_id = c.id
  and ce.workspace_id = c.workspace_id
  and ce.source = 'campaign_button'
where cr.workspace_id = :workspace_id
  and cr.campaign_id = :campaign_id
  and c.metadata->>'seed_case' = 'marketing_opt_out_reply'
order by ce.created_at desc;
```

Required result: `response_button_id = 'marketing_opt_out'`, `subscriber_status = 'unsubscribed'`, `consent_state = 'opted_out'`, and a `consent_events` row with `event_type = 'opted_out'`, `source = 'campaign_button'`, `actor = 'system'`, and metadata containing the button and campaign IDs.

## Launch confirmation gate

Do not confirm production launch unless all boxes are checked:

- [ ] Campaign owner approved the audience source and maximum recipient count.
- [ ] Template is approved in Meta and Switchbord with category `MARKETING`, language `it`, STOP footer, and canonical quick replies.
- [ ] Dry-run materialization skipped known opted-out contacts.
- [ ] Dry-run outbound payloads included correct locale and body variables.
- [ ] All three button IDs were tested from real or provider-equivalent button payloads.
- [ ] `marketing_opt_out` produced a `campaign_button` consent ledger event.
- [ ] `futura_not_booked` opened or routed a conversation for human follow-up.
- [ ] `futura_already_booked` tagged or marked the contact without opting out.
- [ ] No `start_journey` route action is present in production metadata.
- [ ] Monitoring owner and rollback owner are named in the launch note.

Record this launch decision in the campaign notes or incident tracker:

```text
Campaign ID:
Workspace ID:
Template name/version/language:
Approved recipient count:
Materialized count:
Skipped opt-out count:
Dry-run timestamp:
Dry-run evidence links:
Launch approver:
Monitoring owner:
Rollback owner:
BORD-431 start_journey descope acknowledged: yes/no
```

## Production launch steps

1. Freeze campaign metadata and template name.
2. Re-run materialization after the final opt-out import or sync.
3. Verify queued counts and skipped counts with the SQL above.
4. Confirm the campaign in the UI or launch endpoint.
5. Confirm a `campaign.dispatch` outbox job exists and begins processing.
6. Watch campaign recipient counts until the first batch drains.
7. Tap one seed or internal recipient button after production launch to confirm inbound routing still works.
8. Keep a human operator in the inbox during the launch window because BORD-431 journey starts are not automatic.

## Pause, rollback, and kill switch

Pause immediately if any of these occur:

- a known opted-out contact receives a campaign message;
- materialized recipients include contacts outside the approved Futura audience;
- template payloads are missing the STOP footer, use the wrong language, or use unsafe copy;
- button payloads arrive as display labels instead of canonical IDs;
- `marketing_opt_out` does not update consent state;
- delivery failures exceed the campaign owner's agreed threshold;
- Meta returns sustained template, policy, or quality-rating errors.

Pause command pattern:

```sql
update campaigns
set status = 'paused', updated_at = timezone('utc', now())
where workspace_id = :workspace_id
  and id = :campaign_id
  and status = 'running';
```

Stop pending campaign dispatch jobs:

```sql
update outbox_jobs
set
  status = 'cancelled',
  finished_at = timezone('utc', now()),
  result = jsonb_set(coalesce(result, '{}'::jsonb), '{cancelledReason}', '"campaign_paused"'::jsonb)
where workspace_id = :workspace_id
  and status in ('pending', 'retrying')
  and (
    payload->>'campaignId' = :campaign_id
    or dedupe_key like ('campaign.dispatch:' || :campaign_id || '%')
  );
```

Kill switch hierarchy:

1. Pause the campaign first so new `campaign.dispatch` batches do not claim more recipients.
2. Cancel pending `campaign.dispatch` jobs for the campaign.
3. If message sends are already queued, cancel pending message dispatch jobs tied to campaign message IDs where operationally safe.
4. Disable or pause the affected channel only if campaign-specific cancellation is insufficient.
5. Escalate to Meta template pause/removal if the template itself is unsafe.

Rollback is not message recall. Treat rollback as stopping additional sends, preserving evidence, and adding manual remediation for impacted contacts.

## Monitoring checklist

During launch, monitor every 5 to 10 minutes until queues drain:

```sql
select status, count(*)
from campaign_recipients
where workspace_id = :workspace_id
  and campaign_id = :campaign_id
group by status
order by status;
```

```sql
select response_button_id, count(*)
from campaign_recipients
where workspace_id = :workspace_id
  and campaign_id = :campaign_id
  and response_button_id is not null
group by response_button_id
order by response_button_id;
```

```sql
select job_type, status, count(*), max(last_error) as sample_error
from outbox_jobs
where workspace_id = :workspace_id
  and created_at > now() - interval '24 hours'
  and (
    payload->>'campaignId' = :campaign_id
    or dedupe_key like ('campaign.dispatch:' || :campaign_id || '%')
  )
group by job_type, status
order by job_type, status;
```

```sql
select event_type, source, count(*)
from consent_events
where workspace_id = :workspace_id
  and created_at > :launch_started_at
  and source in ('campaign_button', 'keyword')
group by event_type, source
order by event_type, source;
```

Operational thresholds:

- zero tolerance for opted-out contacts receiving messages;
- zero tolerance for missing opt-out handling;
- investigate any `campaign.dispatch` job that retries more than once;
- pause if provider failure rate exceeds the campaign-specific launch note threshold;
- keep inbox staffing until `futura_not_booked` conversations are assigned or triaged.

## Post-send closeout

After queues drain:

- export campaign recipient status counts;
- export response counts by canonical button ID;
- verify all opt-outs are suppressed from a new materialization preview;
- hand `futura_not_booked` and `futura_already_booked` tagged contacts to the sales team;
- file a follow-up backlog link for any manual step that should be automated by BORD-431.
