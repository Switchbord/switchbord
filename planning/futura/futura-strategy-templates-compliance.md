# BORD-441 — Futura strategy, templates, and compliance package

This package freezes the MVP launch strategy for the GB Viaggi Futura repeat-guest WhatsApp campaign. It is the source of truth for safe copy, template setup, response handling, compliance guardrails, and launch decision criteria.

## Campaign objective

Reach previous Futura resort customers on WhatsApp with a truthful, permission-aware prompt:

- confirm whether the customer has already booked summer holidays;
- identify customers who want help finding Futura options;
- preserve opt-out choice in the message and through a quick reply;
- create a human follow-up queue for interested contacts.

The launch goal is not full no-agent automation. Because BORD-431 is not implemented, campaign button responses do not automatically start or attach journeys for MVP launch.

## Audience strategy

Primary MVP audience:

- previous Futura resort customers;
- explicit or operationally valid marketing eligibility for WhatsApp contact;
- not currently opted out or unsubscribed;
- tagged with `Futura` or selected by an equivalent reviewed segment.

Exclusions:

- contacts with `contacts.consent_state = 'opted_out'`;
- contacts with `contacts.subscriber_status = 'unsubscribed'`;
- contacts imported without a lawful marketing basis;
- contacts outside the GB Viaggi/Futura launch approval scope;
- test contacts not owned by the operator or campaign team.

Recommended rollout:

1. staging dry-run with fixture contacts;
2. production internal seed send;
3. limited live batch after opt-out verification;
4. remaining approved recipient set only if the first live batch has acceptable delivery and opt-out behavior.

## Approved safe Italian MARKETING template

Template name:

```text
futura_repeat_guest_check_it
```

Category:

```text
MARKETING
```

Language:

```text
it
```

Body:

```text
Ciao {{1}}, siamo GB Viaggi. Per chi ha già soggiornato nei resort Futura possiamo preparare una selezione di *proposte dedicate*, aggiornata su *periodo e disponibilità*. Hai già prenotato le vacanze estive?
```

Footer:

```text
Rispondi STOP per non ricevere più offerte.
```

Quick replies:

| Display text | Canonical button ID | Meaning |
| --- | --- | --- |
| Non ancora | `futura_not_booked` | Customer has not booked and may need human sales follow-up. |
| Sì, già prenotato | `futura_already_booked` | Customer is already booked; tag for reporting/suppression from immediate sales chase. |
| Stop promozioni | `marketing_opt_out` | Customer requests marketing opt-out. |

Variable examples for Meta submission:

| Variable | Source | Example values | Fallback |
| --- | --- | --- | --- |
| `{{1}}` | `contact.first_name` | `Maria`, `Luca`, `Giulia` | `cliente` |

Approved preview examples:

```text
Ciao Maria, siamo GB Viaggi. Per chi ha già soggiornato nei resort Futura possiamo preparare una selezione di *proposte dedicate*, aggiornata su *periodo e disponibilità*. Hai già prenotato le vacanze estive?
```

```text
Ciao cliente, siamo GB Viaggi. Per chi ha già soggiornato nei resort Futura possiamo preparare una selezione di *proposte dedicate*, aggiornata su *periodo e disponibilità*. Hai già prenotato le vacanze estive?
```

Durable Meta template payload artifacts:

- production v2 payload: `planning/futura/templates/futura_repeat_guest_check_it.v2.json`;
- PRD v1.1 bonus prototype example: `planning/futura/templates/futura_v11_bonus_example.it.json`.

## Claims and copy guardrails

Allowed:

- truthful statements that GB Viaggi can prepare a selection of Futura proposals;
- references to previous Futura stays when the audience actually has that relationship;
- neutral availability language such as `aggiornata su periodo e disponibilità`;
- opt-out language in the footer and opt-out quick reply.

Not allowed:

- `meglio che online`, `prezzi migliori online`, or any "better than online" claim;
- guaranteed savings, guaranteed discounts, or unverified exclusivity;
- urgency claims that are not documented by an approved offer window;
- implying the customer requested a quote if the campaign is only a marketing prompt;
- hiding the sender identity or opt-out path.

If the campaign owner requests stronger promotional copy, pause launch until legal/compliance approval and Meta template approval are both recorded.

## Campaign metadata contract

Use this production-safe metadata. Keep `start_journey` out of the route actions until BORD-431 ships.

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
    "maxRecipients": 1000,
    "requireOptOutFooter": true
  }
}
```

## Response handling

### `futura_not_booked`

Expected system behavior:

- record the first response on `campaign_recipients.response_button_id`;
- tag the contact `futura_not_booked`;
- set `contacts.metadata.futura_response = 'not_booked'` if configured;
- open or route the conversation to the sales queue.

Operator follow-up:

- sales agent reviews the open conversation;
- agent asks qualifying travel dates, destination preference, and party size;
- agent records quote or next action manually.

### `futura_already_booked`

Expected system behavior:

- record the first response on `campaign_recipients.response_button_id`;
- tag the contact `futura_already_booked`;
- set `contacts.metadata.futura_response = 'already_booked'` if configured;
- do not opt out the contact from marketing solely because they tapped this button.

Operator follow-up:

- no urgent sales chase required;
- optional human thank-you can be sent manually if approved;
- suppress from immediate "not booked" follow-up workflows.

### `marketing_opt_out`

Expected system behavior:

- record the first response on `campaign_recipients.response_button_id`;
- insert a `consent_events` row with `event_type = 'opted_out'`, `source = 'campaign_button'`, and `actor = 'system'`;
- set `contacts.consent_state = 'opted_out'`;
- set `contacts.subscriber_status = 'unsubscribed'`;
- exclude the contact from future materialization and dispatch.

Operator follow-up:

- do not message the contact with marketing content;
- only send legally permissible service messages if separately justified.

## Compliance checklist

Before Meta submission:

- [ ] Template category is `MARKETING`.
- [ ] Language is `it`.
- [ ] Sender identity is clear: `siamo GB Viaggi`.
- [ ] Copy does not say or imply "better than online".
- [ ] Copy does not guarantee price, discount, or availability.
- [ ] Footer contains STOP opt-out language.
- [ ] Quick reply opt-out is present with visible text `Stop promozioni` and payload `marketing_opt_out`.
- [ ] Variable example values are realistic and non-sensitive.

Before campaign materialization:

- [ ] Audience source is documented.
- [ ] Opted-out and unsubscribed contacts are excluded.
- [ ] Test seed includes at least one known opt-out that must not materialize.
- [ ] `launchSafety.maxRecipients` matches the approved launch size.

Before production launch:

- [ ] BORD-433 dry-run evidence exists for all three canonical buttons.
- [ ] Human follow-up ownership is assigned for `futura_not_booked` replies.
- [ ] BORD-431 descope is acknowledged: no automatic `start_journey` execution.
- [ ] Pause/rollback owner is available during the launch window.
- [ ] Monitoring query owner is available until queues drain.

## Launch decision criteria

Launch is allowed only when all criteria are true:

1. Meta and Switchbord both show the template as approved.
2. Dry-run proves materialization, outbound personalization, provider status handling, button routing, and opt-out suppression.
3. Production metadata uses only canonical response route keys.
4. Production metadata has no `start_journey` actions.
5. The campaign owner accepts manual follow-up for interested contacts.
6. The final materialized count is at or below the approved recipient cap.
7. Pause/rollback path has been rehearsed or reviewed.

Launch is blocked if any of these are true:

- the template includes unsafe claims;
- opt-out footer or opt-out quick reply is missing;
- `marketing_opt_out` fails to update the consent ledger in dry-run;
- opted-out contacts materialize or receive messages;
- route keys use button labels instead of canonical IDs;
- the launch plan depends on automatic journey start from campaign responses.

## Evidence to retain

Store the following with the campaign launch note:

- approved template screenshot or export;
- template ID/name/language/category;
- campaign ID and metadata snapshot;
- materialization counts;
- dry-run outbound message IDs;
- dry-run inbound button message IDs;
- consent event ID for the opt-out seed;
- response counts by button ID;
- explicit BORD-431 descope acknowledgement.
