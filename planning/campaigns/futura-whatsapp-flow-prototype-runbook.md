# Futura WhatsApp Flow prototype runbook (PRD v1.1)

This package is a safe prototype for the GB workspace. It does not contain tokens, phone numbers, customer PII, or Meta asset IDs.

## Assets

- Flow JSON: `planning/flows/futura_prd_v11_qualification.flow.json`
- Campaign route artifact: `planning/campaigns/futura-prd-v11-flow-response-routes.json`
- Existing journey graph, adapted by the seed script: `planning/campaigns/futura-flow-followup-journey.json`
- Optional seed script: `scripts/seed-futura-whatsapp-flow.mjs`

## Feasibility findings

What is usable now:

- The repo has a `whatsapp_flows` runtime table and authenticated app APIs to create/list/update draft Flow records and run local validation:
  - `POST /api/whatsapp-flows`
  - `GET /api/whatsapp-flows`
  - `PATCH /api/whatsapp-flows/[flowId]`
  - `POST /api/whatsapp-flows/[flowId]/validate`
- The journey engine has a `send_flow` node type and can send an interactive WhatsApp Flow message when the local Flow record has `local_status = 'published'`, `meta_status = 'published'`, and `meta_flow_id` populated.
- Campaign response routing supports `start_journey` actions and queues a `journey_trigger` outbox job when the target journey is active/published and has a published `journey_versions` snapshot.
- The webhook runtime records interactive Flow replies and can resume a `wait_for_reply` node with `expectedType = 'flow'`.

Still blocked for true production use:

- No app route was found for Meta Flow create/upload/publish/sync. The shipped API surface only stores and validates local Flow rows.
- A seeded draft in `whatsapp_flows` cannot be sent by `send_flow` until a real Meta Flow exists and the row is updated with the Meta Flow ID and published statuses.
- The Flow builder MVP validator supports only a small component set. This prototype intentionally uses one question per screen with `TextInput`/`RadioButtonsGroup` instead of Meta date-picker or conditional-rendering components, so it stays within the current local validator.

## Prototype design notes

PRD v1.1 asks for sequential follow-up. The Flow JSON uses one screen/question at a time:

1. Intro/context.
2. Travel dates as a free-text period field.
3. Party size/composition as free text.
4. Preference as a radio group.
5. Call-time/free-text follow-up. Because local/runtime support does not yet model conditional screen branching by answer, this screen says to write `nessuna chiamata` when a call is not wanted.
6. Terminal summary/complete payload.

The completion payload fields are explicit and stable:

- `flow_key`
- `source`
- `campaign_id`
- `campaign_recipient_id`
- `campaign_button_id`
- `inbound_message_id`
- `initial_intent`
- `travel_dates`
- `party_size`
- `preference`
- `call_time`
- `needs_human_followup`

Audio/image fallback belongs outside the Flow for now: ask the user to send voice notes/photos in the normal WhatsApp conversation after the Flow completes, then let the existing inbound media and human handoff path handle them. Do not add media upload components to this prototype until the Flow builder/runtime supports the media picker contract.

## Optional local/prod seed

The script defaults to dry-run and redacts workspace/channel/user IDs from its console output.

Dry-run:

```bash
WORKSPACE_ID=<gb-workspace-uuid> \
CHANNEL_ID=<gb-channel-uuid-optional> \
node scripts/seed-futura-whatsapp-flow.mjs --dry-run
```

Write local/prod runtime rows only when you already have the GB workspace/channel IDs from non-secret metadata and have a service-role environment available in the runtime shell:

```bash
DRY_RUN=false \
WORKSPACE_ID=<gb-workspace-uuid> \
CHANNEL_ID=<gb-channel-uuid-optional> \
CREATED_BY_USER_ID=<operator-user-uuid-optional> \
NEXT_PUBLIC_SUPABASE_URL=<supabase-url> \
SUPABASE_SERVICE_ROLE_KEY=<service-role-key> \
node scripts/seed-futura-whatsapp-flow.mjs
```

By default the journey remains `draft`. To create/update a published prototype journey snapshot for a controlled runtime test, add `--publish-journey` only after the local Flow row has been updated with a real published Meta Flow ID/statuses.

## Campaign route wiring

Use canonical button IDs for every V1/V2/V3 copy variant. The prototype route artifact maps:

- `futura_not_booked` -> tag/open sales conversation/set `futura_response=not_booked` and start `journeyKey = futura_prd_v11_flow_followup`.
- `futura_already_booked` -> tag/set `futura_response=already_booked` and start the same journey.
- `marketing_opt_out` -> record opt-out only; no Flow start.

Do not put `start_journey` into production campaign metadata until the Flow and journey are actually published and verified in the GB workspace.

## Remaining Meta/API submission steps

Because the Meta publish/sync route is not exposed in this repo, use Meta tools or add a dedicated backend route later. Exact remaining steps:

1. In Meta WhatsApp Manager / Flows API, create a new Flow named for Futura PRD v1.1 in the GB WABA.
2. Upload `planning/flows/futura_prd_v11_qualification.flow.json` as the Flow JSON.
3. Run Meta validation and fix any provider-only issues; keep `version = 5.0` unless upgrading the repo validator/runtime too.
4. Publish the Flow in Meta.
5. Copy the Meta `flow_id` and preview URL if available.
6. In Switchbord/Supabase, update the seeded `whatsapp_flows` row for `slug = futura_prd_v11_qualification`:
   - `meta_flow_id = <Meta flow_id>`
   - `meta_status = 'published'`
   - `local_status = 'published'`
   - `preview_url = <Meta preview URL>` if available
   - `published_at = now()`
7. Publish the seeded journey or run the script with `DRY_RUN=false --publish-journey` after the Flow row has a real Meta ID.
8. Add the route actions from `planning/campaigns/futura-prd-v11-flow-response-routes.json` to a GB campaign draft only for an internal dry-run audience first.
9. Test from seed devices: tap `futura_not_booked`, complete the Flow, verify `whatsapp_flow_events`, journey run completion, tags/attributes, and sales handoff. Then test `futura_already_booked` and `marketing_opt_out` separately.
