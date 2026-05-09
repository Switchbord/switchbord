# Futura qualification Flow routing

Date: 2026-05-09

## Why this exists

A QA run showed that sending a WhatsApp marketing template and a WhatsApp Flow at the same time is unsafe for customer UX:

- The Flow can arrive before the template because both messages are independent Meta sends.
- A WhatsApp Flow is an interactive service-window message. It can fail outside the 24h customer-service window with Meta `131047`.

Therefore, Futura campaigns must not blast a Flow immediately after a marketing template. The Flow should start only after a customer taps a positive/interest button.

## Production wiring

1. Send approved marketing template only.
2. Customer taps a positive button.
3. Campaign response router maps the button/title to a canonical route ID.
4. Route starts `quote_qualification_futura_v1` journey.
5. Journey sends the published WhatsApp Flow inside the open service window.
6. Customer completes Flow.
7. Journey sends acknowledgement and marks conversation for human follow-up.

Opt-out buttons must short-circuit:

1. record opt-out / unsubscribe;
2. optionally start `marketing_optout_ack_v1` acknowledgement journey;
3. never send the qualification Flow.

## Canonical route IDs added

The campaign metadata route schema supports the latest Futura template buttons:

- `FUT14_SEND_2_IDEAS`
- `futura_quote_only`
- `FUT15_SHOW_OPTIONS`
- `FUT15_CALL_ELISA`

## Button-title fallback

Meta/Switchbord has previously stored visible button labels as the inbound `buttonId`. The router now resolves visible titles to canonical route IDs before routing, while keeping canonical raw IDs authoritative.

Default fallback examples:

```json
{
  "Sì, idee": "V10_SEND_IDEAS",
  "Sì, 2 idee": "FUT14_SEND_2_IDEAS",
  "Solo preventivo": "futura_quote_only",
  "Solo preventivi": "futura_quote_only",
  "Vedi proposte": "FUT15_SHOW_OPTIONS",
  "Parla con Elisa": "FUT15_CALL_ELISA",
  "Stop promozioni": "marketing_opt_out",
  "Non contattatemi": "marketing_opt_out",
  "Non contattarmi più": "marketing_opt_out",
  "STOP": "marketing_opt_out"
}
```

Campaigns can override/extend this via:

```json
{
  "responseRouteFallbacks": {
    "buttonTitleToRouteId": {
      "Sì, 2 idee": "FUT14_SEND_2_IDEAS"
    }
  }
}
```

## Campaign kill switch

Campaigns can disable Flow automation without disabling other response handling:

```json
{
  "flowAutomation": {
    "enabled": false
  }
}
```

When disabled:

- non-opt-out `start_journey` actions are skipped;
- tags, labels, and `open_conversation` actions still run;
- opt-out routes are not suppressed by this flag.

## Recommended flow-enabled campaign metadata

```json
{
  "flowAutomation": {
    "enabled": true,
    "journeyKey": "quote_qualification_futura_v1",
    "flowSlug": "quote_qualification_futura_v1",
    "tagLabel": "flow:quote-qualification-v1"
  },
  "responseRouteFallbacks": {
    "buttonTitleToRouteId": {
      "Sì, 2 idee": "FUT14_SEND_2_IDEAS",
      "Solo preventivo": "futura_quote_only",
      "Solo preventivi": "futura_quote_only",
      "Vedi proposte": "FUT15_SHOW_OPTIONS",
      "Parla con Elisa": "FUT15_CALL_ELISA",
      "Stop promozioni": "marketing_opt_out",
      "Non contattatemi": "marketing_opt_out",
      "Non contattarmi più": "marketing_opt_out",
      "STOP": "marketing_opt_out"
    }
  },
  "responseRoutes": {
    "FUT14_SEND_2_IDEAS": {
      "label": "Sì, 2 idee",
      "actions": [
        { "type": "tag_contact", "tagLabel": "futura_interested" },
        { "type": "tag_contact", "tagLabel": "flow:quote-qualification-v1" },
        { "type": "tag_conversation", "labelName": "flow:quote-qualification-v1" },
        { "type": "start_journey", "journeyKey": "quote_qualification_futura_v1" }
      ]
    },
    "futura_quote_only": {
      "label": "Solo preventivo",
      "actions": [
        { "type": "tag_contact", "tagLabel": "futura_quote_only" },
        { "type": "tag_contact", "tagLabel": "flow:quote-qualification-v1" },
        { "type": "tag_conversation", "labelName": "flow:quote-qualification-v1" },
        { "type": "start_journey", "journeyKey": "quote_qualification_futura_v1" }
      ]
    },
    "FUT15_SHOW_OPTIONS": {
      "label": "Vedi proposte",
      "actions": [
        { "type": "tag_contact", "tagLabel": "futura_interested" },
        { "type": "tag_contact", "tagLabel": "flow:quote-qualification-v1" },
        { "type": "tag_conversation", "labelName": "flow:quote-qualification-v1" },
        { "type": "start_journey", "journeyKey": "quote_qualification_futura_v1" }
      ]
    },
    "FUT15_CALL_ELISA": {
      "label": "Parla con Elisa",
      "actions": [
        { "type": "tag_contact", "tagLabel": "futura_call_requested" },
        { "type": "tag_contact", "tagLabel": "flow:quote-qualification-v1" },
        { "type": "open_conversation", "queue": "sales" },
        { "type": "start_journey", "journeyKey": "quote_qualification_futura_v1" }
      ]
    },
    "marketing_opt_out": {
      "label": "Stop promozioni",
      "actions": [
        { "type": "record_opt_out", "reason": "marketing_button" },
        { "type": "start_journey", "journeyKey": "marketing_optout_ack_v1" }
      ]
    }
  }
}
```

## Acceptance checks

- Positive visible titles route to canonical IDs and queue the qualification journey.
- Canonical raw IDs are never overridden by mismatched visible titles.
- `marketing_opt_out` always records opt-out first and may then queue the acknowledgement journey.
- `flowAutomation.enabled=false` skips qualification `start_journey` actions for positive routes but still allows tags, labels, open conversation actions, and opt-out acknowledgement journeys.
