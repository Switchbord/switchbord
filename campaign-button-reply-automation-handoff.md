# Campaign Button Reply Automation Handoff

## Purpose

Use this note when staging campaigns whose negative, opt-out, or out-of-market WhatsApp buttons should trigger a final automatic acknowledgement and then auto-archive the conversation.

Examples of target buttons:

- `Non contattatemi`
- `Non mi interessa`
- `Stop promozioni`
- `Non quest'anno`
- Similar out-of-market / no-longer-interested buttons

Expected outcome when a customer taps one of these buttons:

1. Switchbord records the campaign response and any consent mutation.
2. Switchbord sends a short final acknowledgement.
3. Switchbord archives the related inbox conversation to remove clutter.

This functionality shipped in `v0.16.46`.

---

## Enable the campaign-level switch

Set this on the campaign metadata:

```json
{
  "buttonReplyAutomation": {
    "enabled": true
  }
}
```

This switch is per campaign.

If `buttonReplyAutomation.enabled` is omitted or `false`, Switchbord will still run safe response actions such as opt-out consent mutation, tags, labels, and configured journeys, but it will not run the automatic acknowledgement/archive side effects.

---

## Pattern A: direct ack + archive for out-of-market buttons

Use this for negative buttons that should not necessarily opt the contact out globally, for example `Non quest'anno`, `Ci penso più avanti`, `Ho già risolto`, or similar.

Example for route id `not_this_year`:

```json
{
  "buttonReplyAutomation": {
    "enabled": true
  },
  "responseRoutes": {
    "not_this_year": {
      "label": "Non quest'anno",
      "actions": [
        {
          "type": "tag_contact",
          "tagLabel": "campaign_not_this_year"
        },
        {
          "type": "send_acknowledgement",
          "body": "Certo, grazie per avercelo fatto sapere. Non ti disturbiamo oltre per questa proposta 😊",
          "allowAfterOptOut": false
        },
        {
          "type": "archive_conversation",
          "reason": "out_of_market_ack_sent"
        }
      ]
    }
  }
}
```

Recommended action order:

1. `tag_contact` / `tag_conversation` / other classification action if needed.
2. `send_acknowledgement`.
3. `archive_conversation`.

---

## Pattern B: true opt-out button

Use this for true marketing opt-out buttons such as `Non contattatemi`, `Stop promozioni`, `Non contattarmi più`, or `STOP`.

Example for route id `marketing_opt_out`:

```json
{
  "buttonReplyAutomation": {
    "enabled": true
  },
  "responseRoutes": {
    "marketing_opt_out": {
      "label": "Non contattatemi",
      "actions": [
        {
          "type": "record_opt_out",
          "reason": "marketing_button"
        },
        {
          "type": "send_acknowledgement",
          "body": "Certo, non ti invieremo più promozioni. Grazie!",
          "allowAfterOptOut": true
        },
        {
          "type": "archive_conversation",
          "reason": "marketing_opt_out_ack_sent"
        }
      ]
    }
  }
}
```

Important: for true opt-out acknowledgements, set:

```json
"allowAfterOptOut": true
```

Why: the route records the contact as unsubscribed before the final acknowledgement is queued. This flag allows one final transactional acknowledgement after the opt-out.

Use `allowAfterOptOut: true` only for this final opt-out acknowledgement path.

---

## Pattern C: opt-out acknowledgement journey

If the route already starts an acknowledgement journey, do not also rely on default direct ack/archive behavior.

Example:

```json
{
  "buttonReplyAutomation": {
    "enabled": true
  },
  "responseRoutes": {
    "marketing_opt_out": {
      "label": "Non contattatemi",
      "actions": [
        {
          "type": "record_opt_out",
          "reason": "marketing_button"
        },
        {
          "type": "start_journey",
          "journeyKey": "marketing_optout_ack_v1"
        }
      ]
    }
  }
}
```

Journey caveat:

If a `marketing_opt_out` route has a `start_journey` action, Switchbord does not inject the default acknowledgement/archive actions. This avoids double acknowledgements.

If using this journey pattern, make sure the journey itself:

1. Sends the acknowledgement.
2. Archives the conversation before ending.

Do not assume auto-archive will happen outside the journey when `start_journey` is present.

---

## Known canonical route ids and button title fallbacks

Prefer canonical route ids in `responseRoutes` when staging campaigns.

Useful existing route ids include:

- `marketing_opt_out`
- `not_this_year`
- `already_booked`
- `already_resolved`
- `think_later`
- `just_curious`
- `positive_quote_request`
- `positive_call_request`
- `positive_update`
- `positive_options`
- `positive_searching`

Current button title fallbacks include:

| Button title | Canonical route id |
|---|---|
| `Non contattatemi` | `marketing_opt_out` |
| `Non contattarmi più` | `marketing_opt_out` |
| `Stop promozioni` | `marketing_opt_out` |
| `STOP` | `marketing_opt_out` |
| `Non mi interessa` | `marketing_opt_out` |
| `Non quest'anno` | `not_this_year` |
| `Ho già prenotato` | `already_booked` |
| `Ho già risolto` | `already_resolved` |
| `Ci penso più avanti` | `think_later` |
| `Solo per curiosità` | `just_curious` |

---

## Default behavior for `marketing_opt_out`

When all of the following are true:

- `buttonReplyAutomation.enabled` is `true`;
- the button resolves to `marketing_opt_out`;
- the route does not contain `start_journey`;

Switchbord can add default acknowledgement/archive behavior around the opt-out route.

However, for staging clarity and campaign-specific copy, prefer explicit route actions in metadata.

Explicit is better than relying on the default.

---

## QA checklist before launch

For every campaign with negative / opt-out buttons:

- [ ] `campaign.metadata.buttonReplyAutomation.enabled === true`.
- [ ] Every negative/out-of-market button has a `responseRoutes` entry or maps to a known fallback.
- [ ] True opt-out buttons include `record_opt_out` first.
- [ ] Opt-out acknowledgement actions include `allowAfterOptOut: true`.
- [ ] Non-opt-out acknowledgements use `allowAfterOptOut: false` or omit it.
- [ ] Each direct automation route includes `archive_conversation`.
- [ ] If a route uses `start_journey`, the journey itself sends the acknowledgement and archives the conversation.
- [ ] Seed-test at least one button tap before customer launch.

After seed-test, verify in the database / app:

- [ ] `campaign_recipients` response metadata is recorded.
- [ ] `consent_events` row exists for true opt-outs.
- [ ] Contact `consent_state` / `subscriber_status` changed for true opt-outs.
- [ ] Outbound acknowledgement message was queued.
- [ ] `message.dispatch` outbox job was queued and completed.
- [ ] Conversation has `archived_at` and `closed_at` set.
- [ ] Conversation disappears from the normal active inbox view.

---

## Suggested acknowledgement copy

True opt-out:

> Certo, non ti invieremo più promozioni. Grazie!

Out of market / not this year:

> Certo, grazie per avercelo fatto sapere. Non ti disturbiamo oltre per questa proposta 😊

Already booked / already resolved:

> Perfetto, grazie per l'aggiornamento! Archiviamo qui la conversazione.

Tone guidance:

- Keep the message short.
- Use casual Italian WhatsApp style.
- Use `tu`.
- Avoid formal phrases like `Gentile cliente`, `La informiamo`, or `rimaniamo a disposizione`.

---

## Minimal staging template

For a common campaign with one true opt-out and one out-of-market button:

```json
{
  "buttonReplyAutomation": {
    "enabled": true
  },
  "responseRoutes": {
    "marketing_opt_out": {
      "label": "Non contattatemi",
      "actions": [
        {
          "type": "record_opt_out",
          "reason": "marketing_button"
        },
        {
          "type": "send_acknowledgement",
          "body": "Certo, non ti invieremo più promozioni. Grazie!",
          "allowAfterOptOut": true
        },
        {
          "type": "archive_conversation",
          "reason": "marketing_opt_out_ack_sent"
        }
      ]
    },
    "not_this_year": {
      "label": "Non quest'anno",
      "actions": [
        {
          "type": "tag_contact",
          "tagLabel": "campaign_not_this_year"
        },
        {
          "type": "send_acknowledgement",
          "body": "Certo, grazie per avercelo fatto sapere. Non ti disturbiamo oltre per questa proposta 😊"
        },
        {
          "type": "archive_conversation",
          "reason": "out_of_market_ack_sent"
        }
      ]
    }
  }
}
```
