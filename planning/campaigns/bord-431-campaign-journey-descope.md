# BORD-431 — Campaign response route to journey start scope note

BORD-431 is explicitly not included in the BORD-433/BORD-441 MVP launch-readiness package.

## Current supported response routing

Campaign response routing supports these MVP actions:

- `tag_contact` — attach or create the configured contact tag;
- `set_contact_attribute` — write route state such as `contacts.metadata.futura_response`;
- `open_conversation` — open or route a conversation for human follow-up;
- `record_opt_out` — write a `campaign_button` consent event and suppress the contact.

For the Futura launch, the supported canonical button IDs are:

- `futura_not_booked`;
- `futura_already_booked`;
- `marketing_opt_out`.

## What is not included

The `start_journey` response route action is not implemented as a campaign-to-journey start or attachment flow for this launch.

Current code treats `start_journey` as unsupported operationally and records an audit entry instead of starting a journey. Therefore, production Futura campaign metadata must not rely on `start_journey` to complete customer follow-up.

Explicitly excluded:

- starting a new journey from a campaign button response;
- attaching campaign context to a new journey run;
- idempotency keyed by `campaign_recipient + route + journey`;
- seeded Futura follow-up journey creation;
- no-agent automated follow-up for `futura_not_booked` or `futura_already_booked`.

This is not a launch blocker for the MVP if the operator uses manual human follow-up.

## MVP manual follow-up path

Use this operating path until BORD-431 ships:

1. `futura_not_booked` tags the contact and opens/routes the conversation to the sales queue.
2. A human operator reviews the conversation, confirms travel needs, and sends the next approved response manually.
3. `futura_already_booked` tags or marks the contact as already booked. No automatic journey is required.
4. `marketing_opt_out` records opt-out and suppresses future marketing. Do not manually follow up with marketing content.
5. Sales managers use tags and `contacts.metadata.futura_response` for reporting and assignment.

Recommended reporting query:

```sql
select
  cr.response_button_id,
  count(*) as responses
from campaign_recipients cr
where cr.workspace_id = :workspace_id
  and cr.campaign_id = :campaign_id
  and cr.response_button_id is not null
group by cr.response_button_id
order by cr.response_button_id;
```

Recommended manual follow-up queue query:

```sql
select
  c.id as contact_id,
  c.name,
  c.phone,
  cr.responded_at,
  cr.response_button_id,
  conv.id as conversation_id,
  conv.status as conversation_status
from campaign_recipients cr
join contacts c on c.id = cr.contact_id
left join conversations conv on conv.contact_id = c.id and conv.workspace_id = c.workspace_id
where cr.workspace_id = :workspace_id
  and cr.campaign_id = :campaign_id
  and cr.response_button_id in ('futura_not_booked', 'futura_already_booked')
order by cr.responded_at asc;
```

## Later BORD-431 acceptance criteria

A future campaign-to-journey PR should be accepted only when it proves all of the following:

- `start_journey` action starts a journey from a campaign response route when configured;
- journey lookup supports either `journeyId` or stable `journeyKey` within the workspace;
- duplicate provider webhook deliveries do not create duplicate journey runs;
- idempotency is scoped to `workspace_id`, `campaign_id`, `campaign_recipient_id`, `button_id`, and target journey;
- journey run context includes campaign ID, campaign recipient ID, button ID, button title, inbound message ID, contact ID, channel ID, and conversation ID;
- unsupported or missing journeys fail closed with an audit log and do not block other route actions such as tagging or opt-out;
- `marketing_opt_out` never starts a marketing follow-up journey;
- test coverage includes duplicate button webhook replay, cross-workspace isolation, unknown button IDs, and opt-out suppression;
- the Futura runbook is updated from manual follow-up to automated journey follow-up only after the above tests pass.

## Launch note language

Use this text in launch notes and Linear comments:

```text
BORD-431 is scope noted from the Futura MVP launch. Campaign response routing supports tag/contact status/open conversation/opt-out now. start_journey remains a follow-up backlog item and is not a launch blocker as long as manual human follow-up is staffed for interested Futura replies.
```
