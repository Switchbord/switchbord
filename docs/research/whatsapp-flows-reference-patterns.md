# WhatsApp Flows Reference Patterns (for future Flows Builder)

## Executive summary

This research crawled the WhatsApp Flows Reference root page and relevant linked subpages under:
- https://developers.facebook.com/docs/whatsapp/flows/reference

Key implementation takeaways for a Flows Builder:
1. Model Flows as a versioned graph of screens with strict routing and terminal-state rules.
2. Treat Flow JSON as schema-first (JSON Type Definition aligned) with strong static validation and many version-gated capabilities.
3. Separate concerns cleanly:
   - Flow Management API (create/update/publish/deprecate/migrate)
   - Flow JSON layout/components/actions
   - Endpoint data exchange contract (including media handling)
   - Webhooks + metrics for runtime health/quality monitoring
4. Enforce constraints early in builder UX (component limits, routing constraints, payload shape rules, per-version availability).
5. Build for lifecycle realities: published Flows generally require clone-and-republish for major changes.

Note on interpretation:
- Any subsection labeled "Inferred implementation guidance" is implementation guidance inferred from docs behavior/rules (not direct doc prose).
- Snippets are taken from docs examples; where shortened, this is stated explicitly.

Primary references used:
- /reference
- /reference/flowsapi
- /reference/flowjson
- /reference/flowjson/components
- /reference/media_upload
- /reference/flowswebhooks
- /reference/metrics_api
- /reference/lifecycle
- /reference/versioning
- /reference/error-codes


## Pattern catalog (grouped by domain)

### 1) Flow object + lifecycle patterns
Source:
- https://developers.facebook.com/docs/whatsapp/flows/reference/flowsapi
- https://developers.facebook.com/docs/whatsapp/flows/reference/lifecycle

Patterns:
- Default creation state is DRAFT.
- Published Flows cannot be updated in-place; standard pattern is clone -> edit -> publish.
- Published Flows cannot be deleted; use deprecate.
- Health-monitoring can move Flows into THROTTLED or BLOCKED.
- THROTTLED sending limit: 10 messages/hour (also reflected in error codes).
- Editing published flow metadata/JSON sends it back to DRAFT (with caveats around account setup and historical sent messages).
- Status model used across APIs/webhooks: DRAFT, PUBLISHED, DEPRECATED, THROTTLED, BLOCKED.

Inferred implementation guidance:
- Add explicit “clone from published” workflow.
- Distinguish “draft preview/testing” vs “production sendable”.
- Show state transitions as first-class graph in UI.


### 2) Flow JSON top-level/schema patterns
Source:
- https://developers.facebook.com/docs/whatsapp/flows/reference/flowjson
- https://developers.facebook.com/docs/whatsapp/flows/reference/error-codes

Patterns:
- Core top-level keys: version, screens.
- Endpoint-powered Flows also require routing_model + data_api_version.
- For Flow JSON >= 3.0, endpoint URI is configured via Flows API (`endpoint_uri`) rather than Flow JSON `data_channel_uri`.
- Content size cap: Flow JSON string <= 10 MB.
- Validation is strict and extensive (schema errors, naming, routing, action payload, terminal/footer rules, component rules, version errors).
- Null is not supported (per docs’ JTD/RFC8927 guidance); omission/undefined/empty primitives are expected alternatives.

Inferred implementation guidance:
- Emit schema-compliant JSON with version-aware field availability.
- Add static validator before upload.
- Surface validation pointers (line/column/path) from API responses.


### 3) Screen/layout/routing patterns
Source:
- https://developers.facebook.com/docs/whatsapp/flows/reference/flowjson
- https://developers.facebook.com/docs/whatsapp/flows/reference/error-codes

Patterns:
- Screen model includes id, layout, optional terminal/success/title/refresh_on_back/data/sensitive.
- Reserved screen id: SUCCESS (must not be used as custom id).
- Layout currently documented as SingleColumnLayout (vertical container with children components).
- Routing model rules:
  - Needed for endpoint-powered Flows.
  - Directed graph with up to 10 branches/connections.
  - No self-route (except refresh semantics for validation).
  - Forward routes only (no explicit reverse edge duplication).
  - All routes must end at terminal screen.

Inferred implementation guidance:
- Graph editor should enforce route constraints in real time.
- Auto-generate routing for non-endpoint Flows; require explicit routing for endpoint Flows.


### 4) Data binding + forms patterns
Source:
- https://developers.facebook.com/docs/whatsapp/flows/reference/flowjson

Patterns:
- Two local binding namespaces:
  - `${data.field}` for screen data
  - `${form.field}` for user-entered input
- Global dynamic referencing (>=4.0): `${screen.<screen_name>.(form|data).<field>}`.
- Form wrapper became optional starting in Flow JSON 4.0; inputs can exist outside Form (with version-specific behavior in docs tables).
- Form config patterns:
  - `init-values`
  - `error-messages`
- Nested expressions supported (>=6.0) for conditional/string/number logic.

Inferred implementation guidance:
- Use expression-aware editor with type hints and namespace autocomplete.
- Add lints for invalid dynamic references and type mismatches.


### 5) Actions/navigation/data-exchange patterns
Source:
- https://developers.facebook.com/docs/whatsapp/flows/reference/flowjson
- https://developers.facebook.com/docs/whatsapp/flows/reference/flowjson/components

Patterns:
- Primary actions:
  - navigate
  - complete
  - data_exchange
  - update_data (>=6.0)
  - open_url (>=6.0)
- `navigate`: move to next screen with payload.
- `complete`: terminate flow and emit response message payload.
- `data_exchange`: send payload to endpoint, server drives next state/data.
- `update_data`: immediate same-screen state update for reactive UX.
- `open_url`: only accepts `url`; no payload.
- Docs note `open_url` usage with EmbeddedLink and OptIn.

Inferred implementation guidance:
- Action selector should be component-aware and version-aware.
- Validate payload/no-payload requirements per action.


### 6) Component system patterns
Source:
- https://developers.facebook.com/docs/whatsapp/flows/reference/flowjson/components
- https://developers.facebook.com/docs/whatsapp/flows/reference/flowjson

Patterns:
- Rich component catalog with per-component properties + limits + version gates.
- Many components support dynamic values and per-item event actions (`on-select-action`, `on-unselect-action`) with update_data in newer versions.
- Frequent constraints include:
  - Max text lengths
  - Min/max option counts
  - Per-screen max component counts
  - Media size caps
  - Conditional rendering nesting limits
- Notable constraints from docs:
  - One Footer per screen.
  - If/Switch have strict branch/case validation.
  - Navigation List cannot be mixed with other components on same screen and cannot be on terminal screen.
  - RichText: standalone limitation in older versions; later relaxed with Footer pairing.

Inferred implementation guidance:
- Component palette must be filtered by version.
- Property panel should enforce limits live.
- Add “why disabled” UX for incompatible combinations.


### 7) Media upload patterns (PhotoPicker/DocumentPicker)
Source:
- https://developers.facebook.com/docs/whatsapp/flows/reference/media_upload

Patterns:
- Media components available from Flow JSON 4.0.
- Limits include:
  - file size ranges
  - min/max uploaded counts
  - response-message attachment caps (10 files, aggregate size limit)
- Endpoint payload carries media metadata (media_id, cdn_url, encryption metadata, etc.).
- Backend must download/decrypt/validate media.
- Response message example includes media IDs and hashes in `response_json`.

Inferred implementation guidance:
- Provide media-config presets with safe defaults.
- Generate backend contract docs for decryption/verification flow.


### 8) Flows API integration patterns
Source:
- https://developers.facebook.com/docs/whatsapp/flows/reference/flowsapi

Patterns:
- CRUD-like flow management + publish/deprecate + migration endpoint.
- Flow JSON upload uses assets endpoint via multipart form-data (`asset_type=FLOW_JSON`, `name=flow.json`).
- API returns `validation_errors` with precise pointer metadata.
- Preview URL workflow supports stakeholder sharing and interactive testing params.
- Categories require at least one value.

Inferred implementation guidance:
- Implement robust publish pipeline:
  1) save/update JSON asset
  2) fetch validation details
  3) publish
- Keep preview-link lifecycle in product UX.


### 9) Webhook patterns (response + health/perf)
Source:
- https://developers.facebook.com/docs/whatsapp/flows/reference/flowswebhooks

Patterns:
- Response message webhook (`interactive.nfm_reply.response_json`) returns flow_token + flow-specific payload.
- Status/performance webhooks include event types like:
  - FLOW_STATUS_CHANGE
  - CLIENT_ERROR_RATE
  - ENDPOINT_ERROR_RATE
  - ENDPOINT_LATENCY
  - ENDPOINT_AVAILABILITY
  - FLOW_VERSION_EXPIRY_WARNING
- Notification object has stable wrapper: object -> entry[] -> changes[] -> value.

Inferred implementation guidance:
- Normalize webhook ingestion into typed event schema.
- Alerting should map thresholds + alert_state transitions.


### 10) Metrics and observability patterns
Source:
- https://developers.facebook.com/docs/whatsapp/flows/reference/metrics_api

Patterns:
- Metrics include request count, error count, error rate, latency buckets, endpoint availability.
- Query via Graph fields syntax (`metric.name(...).granularity(...).since(...).until(...)`).
- Granularity: DAY, HOUR, LIFETIME.
- Time window constraints are documented per granularity.

Inferred implementation guidance:
- Add health dashboard widgets keyed to these metric names.
- Align webhook alerts and metrics trends for diagnosis.


### 11) Versioning patterns
Source:
- https://developers.facebook.com/docs/whatsapp/flows/reference/versioning

Patterns:
- Versions use major.minor semantics.
- Major = breaking, minor = backward-compatible additions.
- Early release versions may not be deliverable to all clients.
- Lifecycle states include frozen and expired:
  - frozen: cannot publish new targeting version
  - expired: cannot send/open
- Freeze/expiry timelines can vary; docs note 90-day guidance but not guaranteed.

Inferred implementation guidance:
- Version chooser must show support state and migration urgency.
- Add pre-publish guard for soon-to-freeze/expired versions.


### 12) Error and validation handling patterns
Source:
- https://developers.facebook.com/docs/whatsapp/flows/reference/error-codes

Patterns:
- Error domains:
  - Flow Management API errors
  - Business endpoint errors (421/432/427 behavior)
  - On-Prem client errors (2064–2070)
  - Cloud API errors (132068 blocked, 132069 throttled)
  - Endpoint/client webhook-propagated error types
  - Static validation error taxonomy by category
- Endpoint timeout threshold called out: >10s leads to timeout error.
- Invalid screen transitions and payload-schema mismatch are common endpoint-powered failure modes.

Inferred implementation guidance:
- Provide categorized troubleshooting UI with remediation hints.
- Use static validation categories to create preflight checks.


## Snippet library (copy-paste-ready where possible)

All snippets below are from reference examples (lightly trimmed for brevity where noted).

### A) Minimal top-level Flow JSON patterns
Source: https://developers.facebook.com/docs/whatsapp/flows/reference/flowjson

```json
{
  "version": "3.1",
  "data_api_version": "3.0",
  "routing_model": {"MY_FIRST_SCREEN": ["MY_SECOND_SCREEN"]},
  "screens": [...]
}
```

```json
{
  "version": "2.1",
  "data_api_version": "3.0",
  "routing_model": {"MY_FIRST_SCREEN": ["MY_SECOND_SCREEN"]},
  "screens": [...],
  "data_channel_uri": "https://example.com"
}
```


### B) Screen object shape
Source: https://developers.facebook.com/docs/whatsapp/flows/reference/flowjson

```json
"screen" : {
  "id": string,
  "terminal": ?boolean,
  "success": ?boolean,
  "title": ?string,
  "refresh_on_back": ?boolean,
  "data": ?object,
  "layout": object
}
```


### C) Action snippets
Source: https://developers.facebook.com/docs/whatsapp/flows/reference/flowjson

navigate:
```json
{
  "type": "Footer",
  "label": "Continue",
  "on-click-action": {
    "name": "navigate",
    "next": { "type": "screen", "name": "NEXT_SCREEN" },
    "payload": {
      "name": "${form.first_name}",
      "lang": "${form.favourite_language}"
    }
  }
}
```

complete:
```json
{
  "type": "Footer",
  "label": "Submit data",
  "on-click-action": {
    "name": "complete",
    "payload": {
      "discount_code": "${data.discount_code}",
      "items": "${form.selected_items}"
    }
  }
}
```

data_exchange:
```json
{
  "type": "Footer",
  "label": "Submit data",
  "on-click-action": {
    "name": "data_exchange",
    "payload": {
      "discount_code": "${data.discount_code}",
      "items": "${form.selected_items}"
    }
  }
}
```

open_url (EmbeddedLink):
```json
{
  "type": "EmbeddedLink",
  "text": "This is an external link.",
  "on-click-action": {
    "name": "open_url",
    "url": "https://www.whatsapp.com/"
  }
}
```

open_url (OptIn):
```json
{
  "type": "OptIn",
  "label": "I agree to the terms.",
  "name": "T&Cs",
  "on-click-action": {
    "name": "open_url",
    "url": "https://www.whatsapp.com/"
  }
}
```


### D) Global reference syntax
Source: https://developers.facebook.com/docs/whatsapp/flows/reference/flowjson

```text
${screen.<screen_name>.(form | data).<field-name>}
```


### E) Create flow (Flows API)
Source: https://developers.facebook.com/docs/whatsapp/flows/reference/flowsapi

```bash
curl -X POST '{BASE-URL}/{WABA-ID}/flows' \
--header 'Authorization: Bearer *** \
--header "Content-Type: application/json" \
--data '{
  "name": "My first flow",
  "categories": [ "OTHER" ],
  "flow_json" : "{\"version\":\"5.0\",\"screens\":[{\"id\":\"WELCOME_SCREEN\",\"layout\":{\"type\":\"SingleColumnLayout\",\"children\":[{\"type\":\"TextHeading\",\"text\":\"Hello World\"},{\"type\":\"Footer\",\"label\":\"Complete\",\"on-click-action\":{\"name\":\"complete\",\"payload\":{}}}]},\"title\":\"Welcome\",\"terminal\":true,\"success\":true,\"data\":{}}]}",
  "publish" : true
}'
```


### F) Upload Flow JSON asset
Source: https://developers.facebook.com/docs/whatsapp/flows/reference/flowsapi

```bash
curl -X POST '{BASE-URL}/{FLOW_ID}/assets' \
--header 'Authorization: Bearer *** \
--form 'file=@"/path/to/file";type=application/json' \
--form 'name="flow.json"' \
--form 'asset_type="FLOW_JSON"'
```


### G) Publish / deprecate
Source: https://developers.facebook.com/docs/whatsapp/flows/reference/flowsapi

```bash
curl -X POST '{BASE-URL}/{FLOW-ID}/publish' \
--header 'Authorization: Bearer ***'
```

```bash
curl -X POST '{BASE-URL}/{FLOW-ID}/deprecate' \
--header 'Authorization: Bearer ***'
```


### H) Flow response message webhook example
Source: https://developers.facebook.com/docs/whatsapp/flows/reference/flowswebhooks

```json
{
  "messages": [{
    "context": {
      "from": "16315558151",
      "id": "gBGGEiRVVgBPAgm7FUgc73noXjo"
    },
    "from": "<USER_ACCOUNT_NUMBER>",
    "id": "<MESSAGE_ID>",
    "type": "interactive",
    "interactive": {
      "type": "nfm_reply",
      "nfm_reply": {
        "name": "flow",
        "body": "Sent",
        "response_json": "{\"flow_token\": \"<FLOW_TOKEN>\", \"optional_param1\": \"<value1>\", \"optional_param2\": \"<value2>\"}"
      }
    },
    "timestamp": "<MESSAGE_SEND_TIMESTAMP>"
  }]
}
```


### I) Metrics API query
Source: https://developers.facebook.com/docs/whatsapp/flows/reference/metrics_api

```bash
curl '{Base-URL}/{Flow-ID}?fields=metric.name(ENDPOINT_REQUEST_ERROR).granularity(day).since(2024-01-28).until(2024-01-30)'
--header 'Authorization: Bearer ***'
```


### J) Media in response_json (Cloud API)
Source: https://developers.facebook.com/docs/whatsapp/flows/reference/media_upload

```json
{
  "nfm_reply": {
    "response_json": {
      "photo_picker": [
        {
          "file_name": "IMG_5237.jpg",
          "mime_type": "image/jpeg",
          "sha256": "PqHgadp8cJ/N6mvAYGNMxhs9Ra5hbZFcctCtCClXsMU=",
          "id": "3631120727156756"
        }
      ],
      "flow_token": "xyz",
      "name": "John"
    }
  }
}
```


## Gotchas and anti-patterns

1) Publishing/editing misunderstandings
- Anti-pattern: assuming published Flow can be directly edited/deleted.
- Correct pattern: clone for substantial updates; deprecate when retiring.

2) Endpoint config mismatch by version
- Anti-pattern: setting `endpoint_uri`/`data_channel_uri` in wrong place for the chosen JSON version.
- Correct pattern: follow version-specific endpoint configuration rules from flowjson + flowsapi docs.

3) Routing model errors
- Anti-pattern: cycles/back-edges/self-transitions/terminal disconnects.
- Correct pattern: forward-only graph ending in terminal, max branch constraints respected.

4) Missing terminal CTA
- Anti-pattern: terminal screen without required Footer flow completion action.
- Correct pattern: enforce terminal-screen action patterns in builder templates.

5) Overusing completion payload
- Anti-pattern: large/binary-heavy complete payloads (docs explicitly discourage using completion payload for base64 images).
- Correct pattern: keep completion payload minimal and user-input focused.

6) Null usage in schema/data
- Anti-pattern: sending nulls where JTD-based validation rejects them.
- Correct pattern: omit/undefined/primitive-empty alternatives as documented.

7) Component composition violations
- Anti-patterns:
  - >1 Footer on screen
  - NavigationList mixed with other components
  - unsupported component/version combinations
- Correct pattern: version-aware composition guardrails.

8) Slow endpoint behavior
- Anti-pattern: endpoint response times drifting beyond timeout thresholds.
- Correct pattern: monitor latency/error metrics and webhook alerts; set operational SLOs.

9) Media handling shortcuts
- Anti-pattern: skipping media decryption/validation path in backend.
- Correct pattern: implement full download/decrypt/verify pipeline.

10) Ignoring freeze/expiry warnings
- Anti-pattern: hardcoding old versions with no migration plan.
- Correct pattern: continuously track changelog/version lifecycle state.


## Open questions / assumptions for implementation

Assumptions (explicit):
- A builder can enforce most static constraints pre-upload using a local rule engine mirroring static validation categories.
- Version-gated feature toggles will be needed at both component and property/action level.

Open questions:
1. What should be the builder’s default Flow JSON version, and how should early-release versions be exposed (if at all)?
2. Should routing for endpoint flows be fully manual, auto-suggested, or auto-generated with manual override?
3. How strict should UI-level validation be vs deferring to API validation (especially for edge cases in static validation taxonomy)?
4. Which subset of component catalog is needed for initial MVP vs full parity?
5. Should the builder ship with an endpoint contract test harness (encryption/decryption, schema conformance, timeout checks)?
6. How should deprecation/clone workflows be represented in product UX to avoid accidental production breakage?
7. Do we need a dedicated “version migration assistant” that rewrites incompatible constructs between versions?
8. Are On-Prem-specific constraints relevant for target customers, or can MVP optimize for Cloud API only?


## Source index with links

Core reference:
- https://developers.facebook.com/docs/whatsapp/flows/reference

Flow model/schema/components:
- https://developers.facebook.com/docs/whatsapp/flows/reference/flowjson
- https://developers.facebook.com/docs/whatsapp/flows/reference/flowjson/components
- https://developers.facebook.com/docs/whatsapp/flows/reference/components

Management API + lifecycle/versioning:
- https://developers.facebook.com/docs/whatsapp/flows/reference/flowsapi
- https://developers.facebook.com/docs/whatsapp/flows/reference/lifecycle
- https://developers.facebook.com/docs/whatsapp/flows/reference/versioning

Runtime integrations:
- https://developers.facebook.com/docs/whatsapp/flows/reference/flowswebhooks
- https://developers.facebook.com/docs/whatsapp/flows/reference/metrics_api
- https://developers.facebook.com/docs/whatsapp/flows/reference/media_upload

Validation and errors:
- https://developers.facebook.com/docs/whatsapp/flows/reference/error-codes

Related pages linked from reference/docs examples (for deeper implementation follow-up):
- https://developers.facebook.com/docs/whatsapp/flows/changelogs
- https://developers.facebook.com/docs/whatsapp/flows/reference/flowjson#top-level-flow-json-properties
