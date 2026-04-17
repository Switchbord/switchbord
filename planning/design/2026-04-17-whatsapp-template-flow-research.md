# WhatsApp Template Builder + Flows + Journey Graph — Research Reference

Date: 2026-04-17
Audience: Switchbord implementer agents (domain, web, worker)
Graph API version baseline: v25.0
Sources: Meta WhatsApp Business Platform docs (templates/components, Flows JSON reference v7+, Flows components), ElevenLabs ElevenAgents documentation + public product screenshots of the agent workflow canvas, Switchbord UI/UX brief (2026-04-17).

---

## 1. Template Builder — Data Model

Categories (only three allowed; TRANSACTIONAL is deprecated):

    type TemplateCategory = 'AUTHENTICATION' | 'UTILITY' | 'MARKETING'

Statuses returned by Meta:

    type TemplateStatus =
      | 'APPROVED' | 'PENDING' | 'REJECTED'
      | 'PAUSED'   | 'DISABLED' | 'IN_APPEAL' | 'PENDING_DELETION' | 'DELETED'

Language uses BCP-47 + underscore locale as required by Meta
(e.g. `en_US`, `es_ES`, `pt_BR`, `fr`, `de`, `ar`, `hi`).

Parameter format (choose at template creation, not per-send):

    type ParameterFormat = 'POSITIONAL' | 'NAMED'

Components — a template has exactly one BODY (required) and up to one each
of HEADER, FOOTER, BUTTONS.

```ts
// @repo/domain/whatsapp/template.ts
export interface WaTemplate {
  id: string                       // internal Switchbord id
  metaId?: string                  // returned after submit
  name: string                     // [a-z0-9_]{1,512}
  language: string                 // 'en_US'
  category: TemplateCategory
  parameterFormat: ParameterFormat
  status: TemplateStatus
  rejectionReason?: string
  qualityScore?: 'GREEN' | 'YELLOW' | 'RED' | 'UNKNOWN'
  components: WaComponent[]
  createdAt: string; updatedAt: string
}

export type WaComponent =
  | HeaderTextComponent
  | HeaderMediaComponent
  | HeaderLocationComponent
  | BodyComponent
  | FooterComponent
  | ButtonsComponent

export interface HeaderTextComponent {
  type: 'HEADER'; format: 'TEXT'
  text: string                     // max 60 chars, supports 1 variable
  example?: { header_text?: [string]; header_text_named_params?: NamedParam[] }
}

export interface HeaderMediaComponent {
  type: 'HEADER'; format: 'IMAGE' | 'VIDEO' | 'DOCUMENT'
  // sample media for approval: handle returned from resumable upload API
  example: { header_handle: [string] }
}

export interface HeaderLocationComponent {
  type: 'HEADER'; format: 'LOCATION'
  // no text — parameters supplied at send time
}

export interface BodyComponent {
  type: 'BODY'
  text: string                     // max 1024 chars, supports N variables
  example?: { body_text?: [string[]]; body_text_named_params?: NamedParam[] }
}

export interface FooterComponent {
  type: 'FOOTER'
  text: string                     // max 60 chars, NO variables
}

export interface ButtonsComponent {
  type: 'BUTTONS'
  buttons: WaButton[]              // max 10 total; ordering rules in §2
}

export interface NamedParam { param_name: string; example: string }

// ----- Buttons -----
export type WaButton =
  | QuickReplyButton | PhoneNumberButton | UrlButton
  | CopyCodeButton   | OtpButton         | FlowButton   | VoiceCallButton

export interface QuickReplyButton { type: 'QUICK_REPLY'; text: string } // ≤25 ch
export interface PhoneNumberButton { type: 'PHONE_NUMBER'; text: string; phone_number: string }
export interface UrlButton {
  type: 'URL'; text: string        // ≤25 ch
  url: string                      // 2000 ch; may contain trailing {{1}}
  example?: [string]
}
export interface CopyCodeButton { type: 'COPY_CODE'; example: [string] }    // auth only
export interface OtpButton {
  type: 'OTP'
  otp_type: 'COPY_CODE' | 'ONE_TAP' | 'ZERO_TAP'
  text?: string; autofill_text?: string
  package_name?: string; signature_hash?: string
  zero_tap_terms_accepted?: boolean
}
export interface FlowButton {
  type: 'FLOW'
  text: string
  flow_id?: string                 // OR flow_name
  flow_name?: string
  flow_action: 'navigate' | 'data_exchange'
  navigate_screen?: string         // required when flow_action = navigate
  icon?: 'PROMOTION' | 'DOCUMENT' | 'REVIEW'
}
export interface VoiceCallButton { type: 'VOICE_CALL'; text: string }
```

Hard limits (late-2025 Meta spec):

    Header TEXT             60 chars          1 variable
    Body                    1024 chars        multiple variables
    Footer                  60 chars          0 variables
    Buttons                 up to 10 total
      Quick-reply max       10
      URL max               2 (only 1 dynamic URL)
      Phone-number max      1
      Copy-code max         1
      OTP max               1 (AUTH only)
      Flow max              1 per button slot, ≤1 total
    Template name           512 chars, lowercase+digits+underscore
    Templates/WABA/hour     100 creations

Markdown in BODY/HEADER TEXT:

    *bold*           _italic_
    ~strikethrough~  ```monospace```
    \n for newline   single-line bullets not supported

Media constraints (sample + runtime):

    IMAGE      jpg, png         ≤5 MB
    VIDEO      mp4 (h.264/aac)  ≤16 MB
    DOCUMENT   pdf              ≤100 MB

Runtime send payload (v25.0):

    POST /{PHONE_NUMBER_ID}/messages
    {
      "messaging_product": "whatsapp",
      "to": "+447...",
      "type": "template",
      "template": {
        "name": "order_shipped",
        "language": { "code": "en_US" },
        "components": [
          { "type": "header", "parameters": [
              { "type": "image", "image": { "id": "<media_id>" } } ] },
          { "type": "body", "parameters": [
              { "type": "text", "text": "Ana" },
              { "type": "text", "text": "1Z999..." } ] },
          { "type": "button", "sub_type": "url", "index": "0",
            "parameters": [ { "type": "text", "text": "abc123" } ] },
          { "type": "button", "sub_type": "flow", "index": "1",
            "parameters": [ { "type": "action",
              "action": { "flow_token": "<token>",
                          "flow_action_data": { ... } } } ] }
        ]
      }
    }

Variable validation rules (enforced in builder):

- `{{1}}` must be sequential starting at 1; no gaps.
- Every `{{n}}` needs a sample value in `example`.
- Body cannot start OR end with a variable; no two adjacent variables.
- Named params: `{{order_id}}` must match `[a-z0-9_]{1,32}`.
- URL button: dynamic segment only at the end, e.g. `https://x.com/p/{{1}}`.

---

## 2. Template Renderer — WhatsApp Chat Visual Spec

We render an exact-looking incoming bubble preview (from business → user).

Bubble:
- Light-mode background `#FFFFFF`, dark-mode `#1F2C33` (WA dark).
- Rounded corners: `12px 12px 12px 4px` (tail bottom-left, business side).
- Outer container max-width `336px` (WA chat column width).
- Tail is a CSS triangle, 6×8 px, same fill as bubble.
- Padding: 6px 7px 8px 9px. Shadow: `0 1px 0.5px rgba(11,20,26,.13)`.
- Timestamp bottom-right, 11px, `#667781`, format `HH:mm`.

Render order (top→bottom), matching Meta preview:

1. HEADER
   - TEXT: bold color `#111B21` / dark `#E9EDEF`, 14.2px, line-height 19px.
   - IMAGE: full-bleed, rounded 6px, 4:3 or original ratio, max 260×260.
   - VIDEO: thumbnail with centered play glyph, same sizing.
   - DOCUMENT: icon tile + filename + size; rounded 6px `#F5F6F6`.
   - LOCATION: static map thumbnail 260×120 + label/address below.
2. BODY
   - 14.2px, color `#111B21`, variables already substituted; markdown applied:
     `*x*` → `<strong>`, `_x_` → `<em>`, `~x~` → `<del>`, triple backtick → `<code>`.
   - Preserve newlines; links auto-linkified in `#027EB5`.
3. FOOTER (optional)
   - 13px `#667781`, top-margin 4px.
4. BUTTONS — detached, stacked directly below bubble.

Button visual rules:

- Each button is a full-width pill row, 44px tall, centered text, 14px.
- Background `#FFFFFF` / dark `#202C33`, 1px border `#E9EDEF` / `#2A3942`.
- Separator hairline between stacked buttons.
- Leading glyph based on type:
    QUICK_REPLY  → no icon            text color `#027EB5`
    URL          → arrow-up-right     text color `#027EB5`
    PHONE_NUMBER → phone              text color `#027EB5`
    COPY_CODE    → copy               text color `#027EB5`
    FLOW         → grid/forms         text color `#027EB5`
    VOICE_CALL   → phone              text color `#027EB5`
- Ordering in the preview (WhatsApp enforces grouping):
  1. QUICK_REPLY first (up to 3 visible, rest collapse into "See all options").
  2. Then call-to-action group: URL, PHONE_NUMBER, COPY_CODE, FLOW, VOICE_CALL
     in the order the author placed them.
- If >3 quick replies OR >2 CTAs WhatsApp shows a "See all" overflow sheet;
  render this affordance in preview.

Meta-preview rules:

- Missing sample values → show `{{1}}` literal wrapped in a dotted muted box.
- Empty body → placeholder "Body goes here…" muted.
- Rejected/paused template banner above bubble (amber/rose).
- Read receipt: two gray ticks in preview (not blue — preview is pre-send).

---

## 3. Flow JSON — Schema Summary + Node Mapping

Top-level object (Flows JSON v7.1 / data_api_version 3.0):

    {
      "version": "7.1",
      "data_api_version": "3.0",           // required only when data_channel_uri set
      "data_channel_uri": "https://...",   // encrypted endpoint for data_exchange
      "routing_model": { "SCREEN_A": ["SCREEN_B"], "SCREEN_B": [] },
      "screens": [Screen]
    }

Screen:

    { id: string,
      title?: string,
      terminal?: boolean,
      success?: boolean,                  // marks the completing terminal screen
      refresh_on_back?: boolean,
      data?: { [key]: { type, __example__ } },
      layout: {
        type: 'SingleColumnLayout',
        children: Component[]
      }
    }

Actions (in Footer.on-click-action, EmbeddedLink, etc):

    navigate      { next: { type: 'screen', name: 'SCREEN_B' }, payload }
    data_exchange { payload }            // POSTs to data_channel_uri, encrypted
    complete      { payload }            // ends flow, returns payload to biz
    open_url      { url }                // v6+
    update_data   { ... }                // v6+

Supported components (v7+):

    Text:            TextHeading, TextSubheading, TextBody, TextCaption, RichText
    Inputs:          TextInput, TextArea, DatePicker, CalendarPicker,
                     Dropdown, RadioButtonsGroup, CheckboxGroup, OptIn,
                     ChipsSelector
    Media:           Image, ImageCarousel, PhotoPicker, DocumentPicker
    Navigation:      NavigationList (+NavigationItem), EmbeddedLink, Footer
    Logic:           If, Switch
    Data bind:       ${form.<id>}, ${data.<key>}, ${screen.<id>.form.<id>}

Per-screen limit: 50 components. Footer supports primary+secondary labels +
`left-caption`/`right-caption`. Validation: Meta's /validate endpoint returns
an array with `error_type`, `pointer`, `message`.

Attaching a Flow to a template — the BUTTON component carries a FLOW entry:

    { "type": "BUTTONS",
      "buttons": [
        { "type": "FLOW",
          "text": "Book appointment",
          "flow_id": "2345678901234567",
          "flow_action": "navigate",
          "navigate_screen": "APPOINTMENT",
          "icon": "DOCUMENT" } ] }

At send time pass a flow_token per conversation:

    { "type": "button", "sub_type": "flow", "index": "1",
      "parameters": [ { "type": "action",
        "action": { "flow_token": "<opaque>",
                    "flow_action_data": { "prefill_name": "Ana" } } } ] }

Flow lifecycle: DRAFT → PUBLISHED → DEPRECATED → BLOCKED/THROTTLED.
Only PUBLISHED flows can be referenced from a non-draft template.

Switchbord Flow-builder node ↔ Flow component mapping:

    Graph node type          → Flow JSON component(s)
    ─────────────────────────────────────────────────
    "screen"                 → Screen (layout=SingleColumnLayout)
    "heading"                → TextHeading
    "subheading"             → TextSubheading
    "body"                   → TextBody / RichText
    "caption"                → TextCaption
    "image" / "carousel"     → Image / ImageCarousel
    "input.text"             → TextInput
    "input.textarea"         → TextArea
    "input.date"             → DatePicker / CalendarPicker
    "select.radio"           → RadioButtonsGroup
    "select.checkbox"        → CheckboxGroup
    "select.dropdown"        → Dropdown
    "select.chips"           → ChipsSelector
    "optin"                  → OptIn
    "nav.list"               → NavigationList + NavigationItem children
    "link.embedded"          → EmbeddedLink
    "footer.primary"         → Footer
    "logic.if" / "logic.switch" → If / Switch (control-flow only, no render)

Edges between screens in our editor compile to `routing_model` entries; any
Footer `on-click-action=navigate` must have the target listed in
`routing_model[sourceScreen]`.

Encryption: data_channel_uri must use RSA-OAEP-256 + AES-GCM-128 as per
Meta's Business Encryption doc; Switchbord worker is the keyholder; public
key is uploaded via `/{PHONE_NUMBER_ID}/whatsapp_business_encryption`.

---

## 4. ElevenLabs-style Graph Editor — Visual Spec

Reference surface: the ElevenLabs ElevenAgents "Agent" canvas (subagents +
transfer tools) — a React Flow–like DAG on a dark dot-grid.

Canvas
- Background: `#0B0F12` (near-black) with dot grid `#1A2128` at 20px spacing,
  dot radius 1px. Light mode: `#FAFAF9` canvas, dot color `#E7E5E4`.
- Minimap bottom-right, 180×120, translucent panel `rgba(20,26,30,.9)`,
  node dots render as their accent color.
- Zoom controls: floating pill bottom-left with `-`, `100%`, `+`, `fit`,
  `lock`. Shortcuts: `cmd/ctrl + =` zoom in, `-` out, `1` 100%, `f` fit,
  `space+drag` pan, `shift+drag` box-select.
- Edge style: smooth bezier with a 6px stroke radius on curvature,
  1.5px weight, color `#3F4D58` idle, `#10B981` (brand emerald) on selected
  path, `#EF4444` on error. Arrowhead: solid triangle 6×6. Labels float
  at edge midpoint in a `rgba(20,26,30,.9)` chip, 11px mono.

Nodes
- Default size: 256×auto px; corners 10px; border `rgba(255,255,255,0.06)`;
  shadow `0 1px 0 rgba(0,0,0,.4), 0 8px 24px rgba(0,0,0,.35)`.
- Header row 36px: 20px square icon (filled tint) + title 13px/510 weight +
  trailing actions (⋯ menu, connector dots). Icon tint is the node-class
  accent (see palette below).
- Body: 1–3 lines of muted config hints, 12px `#8A94A0`. Inline tag chips
  are 18px tall, radius 999, 11px mono.
- Selected state: accent 1.5px ring offset 2px; `bg-card` lifts 4% luminance.
- Handles (connection ports): 8px circles on left (input) and right
  (output); on hover expand to 12px and show accent fill.

Node class palette (maps to Switchbord taxonomy §5):

    trigger        emerald-500  #10B981   (start, rounded-left badge)
    send_template  sky-500      #0EA5E9
    send_flow      indigo-500   #6366F1
    condition      amber-500    #F59E0B   (diamond-accent icon)
    wait           zinc-500     #71717A
    tag            violet-500   #8B5CF6
    set_attribute  violet-500   #8B5CF6
    handoff        rose-500     #F43F5E
    end / terminal neutral-600  #525252   (rounded-right badge, 2px inner ring)

Layout pattern (three-pane, follows Switchbord UI/UX brief):

    ┌──────────────┬─────────────────────────────┬──────────────────┐
    │ Node palette │         Canvas              │ Inspector        │
    │  280px       │  flex-1 (dot grid)          │ 360px, bg-card   │
    │  bg-sidebar  │                             │ scrollable       │
    │  groups+     │  ╭── toolbar (top): name    │ header:          │
    │  search 'k'  │  │  autosave, test, publish │   node icon+name │
    │              │  ╰─                         │ tabs: Config /   │
    │              │                             │ Advanced / Tests │
    │              │  minimap br, zoom bl        │ sticky footer:   │
    │              │                             │ Duplicate/Delete │
    └──────────────┴─────────────────────────────┴──────────────────┘

- Palette items draggable onto canvas; single-click inserts near viewport
  center. Keyboard: `/` focus search, `enter` inserts, `cmd+k` command menu.
- Inspector opens on node select; multi-select shows diff / bulk edit.
- Empty state: centered illustration + "Drag a trigger to start" + button.

Inspector patterns worth borrowing
- Each field a `Label → control → helper` stack with 12px label caps.
- Secret/variable fields get a "mono chip" with copy icon.
- Live validation: inline red caret + message under the field; top banner
  accumulates errors with count.
- "Test this node" button per node when applicable (sends dry-run to worker).

Motion
- 120ms ease for node hover, 180ms for inspector slide-in, 240ms for
  edge-path morph. Respect `prefers-reduced-motion`.

---

## 5. Switchbord Journey Node Taxonomy

    type JourneyNodeType =
      | 'trigger'
      | 'condition'
      | 'wait'
      | 'send_template'
      | 'send_flow'
      | 'tag'
      | 'set_attribute'
      | 'handoff'
      | 'end'

Per-node config (TypeScript-shaped, stored in `node.data.config`):

```ts
type TriggerConfig =
  | { kind: 'inbound_message'; matches?: { keyword?: string; regex?: string } }
  | { kind: 'webhook'; webhookId: string }
  | { kind: 'schedule'; cron: string; timezone: string }
  | { kind: 'segment_entered'; segmentId: string }
  | { kind: 'api'; source: string }

type ConditionConfig = {
  mode: 'all' | 'any'
  rules: Array<{
    field: string                     // 'contact.country', 'attr.plan', …
    op: 'eq'|'neq'|'in'|'not_in'|'gt'|'lt'|'contains'|'starts_with'|'exists'
    value?: unknown
  }>
  branches: { true: string | null; false: string | null } // edge targets
}

type WaitConfig =
  | { kind: 'duration'; ms: number }            // 1s → 30d cap
  | { kind: 'until_time'; iso: string; timezone: string }
  | { kind: 'until_event'; event: 'reply'|'click'|'flow_completed'
      ; timeoutMs: number; onTimeout: 'continue'|'end' }

type SendTemplateConfig = {
  templateId: string                // Switchbord internal id
  language: string
  variables: Record<string, string> // keyed by {{n}} or named param
  headerMedia?: { source: 'url'|'media_id'|'attr'; value: string }
  buttonParams?: Array<{ index: number; value: string }>
  flowToken?: string                // for FLOW buttons; templated allowed
}

type SendFlowConfig = {
  flowId: string
  screen?: string                   // initial navigate_screen
  mode: 'navigate' | 'data_exchange'
  prefill?: Record<string, string>
  collectInto?: string              // attribute to store result
}

type TagConfig = { op: 'add'|'remove'; tags: string[] }
type SetAttributeConfig = { key: string; value: string; ttlDays?: number }

type HandoffConfig = {
  target: 'team' | 'agent' | 'inbox'
  id: string
  note?: string
  priority?: 'low'|'normal'|'high'
}

type EndConfig = {
  reason?: 'completed'|'dropped'|'converted'|'error'
  conversionValue?: number
}
```

Edge contract (graph edges):

```ts
interface JourneyEdge {
  id: string
  source: string          // node id
  target: string
  sourceHandle?: 'true'|'false'|'timeout'|'default'
  label?: string
}
```

Visual mapping (drives §4 accent colors):

    trigger         emerald badge, single output handle
    condition       amber diamond, two outputs (true/false)
    wait            zinc hourglass, 1 or 2 outputs (default + optional timeout)
    send_template   sky envelope, 1 output + optional "replied" output
    send_flow       indigo form-grid, 1 output + optional "submitted"
    tag             violet tag, 1 output
    set_attribute   violet pencil, 1 output
    handoff         rose headset, 1 output (usually ends automation)
    end             neutral stop, no outputs

Validation rules:

- Exactly one `trigger` per journey.
- `send_template`: referenced template must be APPROVED in the active WABA.
- `send_flow`: referenced flow must be PUBLISHED.
- `wait.duration.ms`: 1_000 ≤ ms ≤ 30 * 24 * 3600_000.
- Every non-end node must have ≥1 outgoing edge on its `default`/`true` handle.
- No cycles involving a `wait`-free segment (prevents tight loops).

---

## 6. UI↔Backend Contracts

Graph editor persists to `/api/v1/journeys`. Request bodies:

```ts
// POST /api/v1/journeys   — create
// PUT  /api/v1/journeys/:id — full replace (autosave after debounce 600ms)
interface JourneyUpsert {
  name: string
  description?: string
  status: 'draft' | 'live' | 'paused' | 'archived'
  version: number                    // monotonically increments on publish
  graph: {
    nodes: Array<{
      id: string
      type: JourneyNodeType
      position: { x: number; y: number }
      data: { label: string; config: unknown /* per §5 */ }
    }>
    edges: JourneyEdge[]
  }
  viewport?: { x: number; y: number; zoom: number }
}

// POST /api/v1/journeys/:id/validate  — server-side lint
interface ValidateResponse {
  ok: boolean
  errors: Array<{
    nodeId?: string
    edgeId?: string
    code: 'TEMPLATE_NOT_APPROVED'|'FLOW_NOT_PUBLISHED'|'MISSING_EDGE'
        |'CYCLE'|'INVALID_CONFIG'|'UNKNOWN_ATTRIBUTE'
    message: string
    pointer?: string                 // JSON-pointer into graph
  }>
}

// POST /api/v1/journeys/:id/publish
// Produces an immutable compiled artifact stored alongside:
interface CompiledJourney {
  journeyId: string
  version: number
  adjacency: Record<string, Array<{ handle: string; target: string }>>
  nodes: Record<string, { type: JourneyNodeType; config: unknown }>
  entry: string                      // trigger node id
  compiledAt: string
}
```

Template-builder endpoints (separate from journeys):

    POST   /api/v1/wa/templates                 create draft
    PUT    /api/v1/wa/templates/:id             update draft
    POST   /api/v1/wa/templates/:id/submit      → Meta create template
    POST   /api/v1/wa/templates/:id/resubmit    after rejection edits
    GET    /api/v1/wa/templates?status=…        list with filters
    DELETE /api/v1/wa/templates/:id             soft delete
    POST   /api/v1/wa/media/upload              returns header_handle for samples

Flow-builder endpoints:

    POST   /api/v1/wa/flows                     create draft (DRAFT state)
    PUT    /api/v1/wa/flows/:id                 save JSON blob
    POST   /api/v1/wa/flows/:id/validate        → Meta /validate passthrough
    POST   /api/v1/wa/flows/:id/publish         DRAFT → PUBLISHED
    POST   /api/v1/wa/flows/:id/deprecate       PUBLISHED → DEPRECATED

Webhook ingress (worker):

- `messages` template status updates (`APPROVED`/`REJECTED` reasons) → patch
  Switchbord template row, surface in builder as banner.
- `message_template_quality_update` → update `qualityScore`.
- Flow `status` webhook → update flow row + invalidate any journey nodes
  that reference an unpublished flow (marks journey as needing re-publish).

All responses use the tRPC-style envelope already in `@repo/api`:
`{ data } | { error: { code, message, details? } }`. Timestamps are ISO-8601
UTC. IDs are ULID.

---

End of reference. Next step: scaffold `@repo/domain/whatsapp` types exactly
as above, then the builder app under `apps/web/app/(app)/templates/*`.
