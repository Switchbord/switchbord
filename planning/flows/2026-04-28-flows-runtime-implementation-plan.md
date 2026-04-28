# WhatsApp Flows Runtime Implementation Plan

> **For Hermes:** Use `subagent-driven-development` skill to implement this plan task-by-task. Use isolated worktrees per implementation stream. Do not use `/root/switchbord` shared main for edits.

**Goal:** Wire WhatsApp Flows into Switchbord end-to-end enough for the Futura/campaign follow-up wave: manage Meta Flow records, send Flow interactive messages from journeys/campaign response routes, ingest Flow completion/status webhooks, and expose operational visibility without pretending the full visual builder is complete.

**Architecture:** This is a runtime-first slice, not the full FB-01..FB-35 visual builder. Add first-class `whatsapp_flows` + `whatsapp_flow_events` persistence, a minimal Flow JSON contract/validator/compiler for starter flows, Meta Flow Management API wrappers, message dispatch support for `interactive.type = "flow"`, webhook normalization for `interactive.nfm_reply` + `flows` lifecycle events, and campaign/journey integration. Keep the existing journey canvas `send_flow` node but make it real by dispatching a Meta Flow message and pausing/resuming on `nfm_reply`.

**Tech Stack:** TypeScript, Zod, Supabase/Postgres migrations/RLS, Meta Graph API v25.0, Next.js App Router API routes, Switchbord outbox worker, existing `@repo/database`, `@repo/domain`, `@repo/whatsapp`, `apps/app` journey/campaign UI.

**Primary references:**
- `docs/research/whatsapp-flows-reference-patterns.md`
- `docs/prd/whatsapp-flows-builder-objectives.md`
- `packages/domain/src/journeys/journey-nodes.ts`
- `packages/database/src/adapters/journey-engine.ts`
- `packages/database/src/adapters/messages.ts`
- `packages/whatsapp/index.ts`
- `packages/database/src/adapters/webhook.ts`
- Linear: `BORD-431`, `BORD-420`, `BORD-384`, `BORD-100..103`, `BORD-107`

---

## Current-state review

### What exists

- Research and PRD:
  - `docs/research/whatsapp-flows-reference-patterns.md` captures Meta Flow object lifecycle, Flow JSON, actions, webhook shapes, metrics, versioning, and errors.
  - `docs/prd/whatsapp-flows-builder-objectives.md` defines FB-01..FB-35. It is broad and visual-builder oriented.
- Journey domain already has a `send_flow` node:
  - `packages/domain/src/journeys/journey-nodes.ts` has `sendFlowConfigSchema = { flowId, initialData }` and `send_flow` in the node taxonomy.
  - `apps/app/components/journey-editor/inspector.tsx` already exposes a basic “Flow ID” input.
- Journey runtime currently stubs `send_flow`:
  - `packages/database/src/adapters/journey-engine.ts` case `send_flow` just advances immediately with comment “requires separate flow infra”.
- Webhook-domain persistence recognizes `flows` as a typed domain event family:
  - `packages/database/src/adapters/webhook-domain.ts` categorizes `flows`, but it is currently persist/typed-record only.
- Campaign response routing now supports deterministic button routes but not real `start_journey`:
  - `BORD-431` was explicitly left out of scope in `planning/campaigns/bord-431-campaign-journey-descope.md`.

### What is missing

- No `whatsapp_flows` table or local Flow registry.
- No Flow JSON runtime schema/compiler/validator in domain.
- No Meta Flow Management API wrapper in `@repo/whatsapp`.
- No `interactive.type = "flow"` payload support in `buildMetaSendPayload` / message dispatch.
- No outbox job or adapter helper to send a Flow from journey runtime.
- No parsing of inbound `interactive.nfm_reply.response_json` into messages/events/contact context.
- No `whatsapp_flow_events`/completion table.
- No campaign response `start_journey` integration that can seed/run a Futura follow-up journey.
- No minimal Futura Flow JSON asset submitted to Meta.

---

## Scope decision

### This wave ships

1. **Runtime foundation (P0):** DB schema, domain schemas, Meta API wrappers, send payload support, webhook ingest.
2. **Journey integration (P0):** `send_flow` node dispatches real WhatsApp Flow messages and `nfm_reply` resumes parked waits / records completion.
3. **Campaign response → journey/flow bridge (P0 for BORD-431):** campaign response route action `start_journey` queues/starts a follow-up journey with context including `campaignId`, `campaignRecipientId`, `buttonId`, and optional `flowId`.
4. **Starter Flow (P0):** Futura quote-interest Flow JSON with explicit interested/already booked/opt-out style outcome (or a quote request consent screen), persisted in repo and submit-ready/submit-capable.
5. **Minimal operator UI (P1):** `/journeys/flows` changes from “coming soon” to a registry page that lists flows, status, Meta ID, preview URL, publish status, and validation errors; no full drag/drop Flow JSON builder yet.

### This wave does not ship

- Full FB-07 visual screen/component graph builder.
- Full endpoint-powered data_exchange backend with encrypted endpoint exchange.
- Media picker/decryption pipeline.
- Metrics dashboard beyond storing status/error events.
- Advanced A/C/R starter library beyond one Futura starter and possibly B-01.

---

## Data model

### Migration: `supabase/migrations/YYYYMMDDHHMMSS_whatsapp_flows_runtime.sql`

Create:

```sql
create table if not exists public.whatsapp_flows (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  channel_id uuid references public.channels(id) on delete set null,
  name text not null,
  slug text not null,
  categories text[] not null default array['OTHER'],
  flow_json_version text not null default '5.0',
  data_api_version text,
  meta_flow_id text,
  meta_status text not null default 'draft',
  local_status text not null default 'draft',
  flow_json jsonb not null,
  validation_errors jsonb not null default '[]'::jsonb,
  preview_url text,
  endpoint_uri text,
  last_uploaded_flow_json_hash text,
  published_flow_json_hash text,
  published_at timestamptz,
  last_synced_at timestamptz,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint whatsapp_flows_status_check check (local_status in ('draft','published','deprecated','blocked','throttled','failed')),
  constraint whatsapp_flows_meta_status_check check (meta_status in ('draft','published','deprecated','blocked','throttled','failed','unknown')),
  constraint whatsapp_flows_slug_format_check check (slug ~ '^[a-z][a-z0-9_]{0,127}$')
);

create unique index if not exists whatsapp_flows_workspace_slug_idx
  on public.whatsapp_flows(workspace_id, slug);
create unique index if not exists whatsapp_flows_workspace_meta_flow_id_idx
  on public.whatsapp_flows(workspace_id, meta_flow_id)
  where meta_flow_id is not null;
create index if not exists whatsapp_flows_workspace_status_idx
  on public.whatsapp_flows(workspace_id, local_status, meta_status);

create table if not exists public.whatsapp_flow_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  flow_id uuid references public.whatsapp_flows(id) on delete set null,
  meta_flow_id text,
  contact_id uuid references public.contacts(id) on delete set null,
  conversation_id uuid references public.conversations(id) on delete set null,
  message_id uuid references public.messages(id) on delete set null,
  campaign_id uuid references public.campaigns(id) on delete set null,
  campaign_recipient_id uuid references public.campaign_recipients(id) on delete set null,
  event_type text not null,
  event_key text not null,
  flow_token_hash text,
  response_redacted jsonb,
  response_json jsonb,
  contains_pii boolean not null default true,
  provider_event_id text,
  raw_payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists whatsapp_flow_events_workspace_flow_idx
  on public.whatsapp_flow_events(workspace_id, flow_id, created_at desc);
create index if not exists whatsapp_flow_events_workspace_contact_idx
  on public.whatsapp_flow_events(workspace_id, contact_id, created_at desc);
create unique index if not exists whatsapp_flow_events_event_key_idx
  on public.whatsapp_flow_events(workspace_id, event_key);
create unique index if not exists whatsapp_flow_events_provider_event_idx
  on public.whatsapp_flow_events(workspace_id, provider_event_id)
  where provider_event_id is not null;

alter table public.whatsapp_flows enable row level security;
alter table public.whatsapp_flow_events enable row level security;

create policy "whatsapp_flows workspace access"
on public.whatsapp_flows
for all
using (app.has_workspace_access(workspace_id))
with check (app.has_workspace_access(workspace_id));

create policy "whatsapp_flow_events workspace access"
on public.whatsapp_flow_events
for all
using (app.has_workspace_access(workspace_id))
with check (app.has_workspace_access(workspace_id));
```

Add `updated_at` trigger using existing `app.set_updated_at()` if available.

### Required migration hardening

- Add or join workspace scope for `journey_run_waits` before Flow reply resume. If adding a column is feasible, backfill from `journey_runs.workspace_id`, make it NOT NULL, index `(workspace_id, contact_id, channel_id, expires_at)`, and update all insert sites.
- Do not create a new `send_mode = 'flow'` enum/check value. MVP Flow sends use `messages.send_mode = 'interactive'` with payload `interactiveType = 'flow'`.
- All FK-like references in `whatsapp_flow_events` must be validated in adapters by workspace before insert; Postgres FKs alone do not enforce cross-table workspace consistency.
- Use normalized lowercase local/meta statuses in DB (`draft`, `published`, etc.) and map Meta uppercase values at the adapter boundary.


Security notes:
- Every adapter select/update must scope by `workspace_id`.
- Use `(admin as any)` for new tables until generated types are regenerated.
- Never store Meta access tokens or Vault secrets in these tables.
- `flow_token` is an opaque runtime correlation value, not a Vault secret; store only `flow_token_hash` for dedupe/lookup. Do not log raw flow tokens.
- Raw response JSON may contain form fields, booking data, or preferences. Store it only for backend audit/debug; app APIs must return redacted summaries by default.
- `contains_pii` defaults true; UI list endpoints must not dump `response_json`/`raw_payload` unless an admin-only detail endpoint explicitly needs it.
- Add a retention follow-up if raw Flow responses become long-lived customer records.

---

## Domain schemas

### Create `packages/domain/src/whatsapp-flows.ts`

Minimum schemas:

```ts
import { z } from "zod";

export const whatsappFlowStatusSchema = z.enum([
  "draft",
  "published",
  "deprecated",
  "blocked",
  "throttled",
  "failed",
]);

export const whatsappFlowJsonVersionSchema = z.enum(["3.0", "4.0", "5.0", "6.0", "6.3"]);

export const whatsappFlowActionSchema = z.discriminatedUnion("name", [
  z.object({
    name: z.literal("navigate"),
    next: z.object({ type: z.literal("screen"), name: z.string().min(1) }),
    payload: z.record(z.string(), z.unknown()).default({}),
  }),
  z.object({
    name: z.literal("complete"),
    payload: z.record(z.string(), z.unknown()).default({}),
  }),
  z.object({
    name: z.literal("data_exchange"),
    payload: z.record(z.string(), z.unknown()).default({}),
  }),
  z.object({
    name: z.literal("open_url"),
    url: z.string().url(),
  }),
]);

export const whatsappFlowComponentSchema = z.object({
  type: z.string().min(1),
}).passthrough();

export const whatsappFlowScreenSchema = z.object({
  id: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/),
  title: z.string().optional(),
  terminal: z.boolean().optional(),
  success: z.boolean().optional(),
  data: z.record(z.string(), z.unknown()).optional(),
  layout: z.object({
    type: z.literal("SingleColumnLayout"),
    children: z.array(whatsappFlowComponentSchema),
  }),
});

export const whatsappFlowJsonSchema = z.object({
  version: whatsappFlowJsonVersionSchema.default("5.0"),
  data_api_version: z.string().optional(),
  routing_model: z.record(z.string(), z.array(z.string())).optional(),
  screens: z.array(whatsappFlowScreenSchema).min(1),
});

export type WhatsappFlowJson = z.infer<typeof whatsappFlowJsonSchema>;

export type WhatsappFlowValidationIssue = {
  readonly path: string;
  readonly severity: "error" | "warning";
  readonly code: string;
  readonly message: string;
};
```

### Add validator in same file

`validateWhatsappFlowJson(flowJson): WhatsappFlowValidationIssue[]` should enforce MVP constraints:

- JSON string size <= 10 MB.
- No screen ID `SUCCESS`.
- Unique screen IDs.
- `screens.length >= 1`.
- Every `routing_model` source/target exists.
- No self-routes.
- Every non-terminal screen has a path to a terminal screen.
- At least one terminal screen.
- Terminal screen must have a `Footer` component with `on-click-action.name = "complete"`.
- At most one `Footer` per screen.
- No explicit `null` values (walk object recursively).
- Component type allowlist for MVP: `TextHeading`, `TextBody`, `TextCaption`, `Footer`, `RadioButtonsGroup`, `CheckboxGroup`, `OptIn`, `Dropdown`, `TextInput`, `EmbeddedLink`.

Add tests in `packages/domain/src/whatsapp-flows.test.ts` for all blocker cases.

Export from `packages/domain/src/index.ts`.

---

## WhatsApp package: Meta Flow API + send payload

### Modify `packages/whatsapp/index.ts`

Add types:

```ts
export type MetaFlowInteractivePayload = {
  messaging_product: "whatsapp";
  recipient_type: "individual";
  to: string;
  type: "interactive";
  interactive: {
    type: "flow";
    header?: { type: "text"; text: string };
    body: { text: string };
    footer?: { text: string };
    action: {
      name: "flow";
      parameters: {
        flow_message_version: "3";
        flow_id: string;
        flow_token: string;
        flow_cta: string;
        flow_action?: "navigate" | "data_exchange";
        flow_action_payload?: Record<string, unknown>;
      };
    };
  };
};
```

Extend `buildMetaSendPayload` input:

```ts
readonly interactiveType?: "button" | "list" | "flow";
readonly flowId?: string;
readonly flowToken?: string;
readonly flowCta?: string;
readonly flowAction?: "navigate" | "data_exchange";
readonly flowActionPayload?: Record<string, unknown>;
```

Add case:

```ts
if (input.interactiveType === "flow") {
  if (!input.flowId) throw new Error("flow_id_required");
  if (!input.flowToken) throw new Error("flow_token_required");
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    type: "interactive",
    interactive: {
      type: "flow",
      body: { text: bodyText },
      ...(input.interactiveHeader ? { header: input.interactiveHeader as { type: "text"; text: string } } : {}),
      ...(input.interactiveFooter ? { footer: input.interactiveFooter } : {}),
      action: {
        name: "flow",
        parameters: {
          flow_message_version: "3",
          flow_id: input.flowId,
          flow_token: input.flowToken,
          flow_cta: input.flowCta ?? "Open",
          ...(input.flowAction ? { flow_action: input.flowAction } : {}),
          ...(input.flowActionPayload ? { flow_action_payload: input.flowActionPayload } : {}),
        },
      },
    },
  };
}
```

Add tests in `packages/whatsapp/index.test.ts`:
- builds valid interactive flow payload;
- requires flowId/token;
- preserves recipient normalization;
- does not regress button/list/template payloads.

### Create `packages/whatsapp/flows.ts`

Implement minimal API wrappers using v25.0:

- `createMetaFlow({ wabaId, token, name, categories, flowJson?, publish? })`
- `uploadMetaFlowJson({ flowId, token, flowJson })` using multipart `FormData` / `Blob` in Node 20+.
- `publishMetaFlow({ flowId, token })`
- `deprecateMetaFlow({ flowId, token })`
- `getMetaFlow({ flowId, token })`
- `listMetaFlows({ wabaId, token })`

Normalize errors to:

```ts
export class MetaFlowApiError extends Error {
  readonly code?: number;
  readonly subcode?: number;
  readonly fbtraceId?: string;
  readonly raw: unknown;
}
```

Use `resolveApiVersion()` pattern from templates/marketing code; do not introduce circular database dependency.

### Modify webhook normalization in `packages/whatsapp/index.ts`

Inbound parsing starts in `@repo/whatsapp`; do not duplicate all parsing in database webhook code.

Extend normalized inbound message support:
- `NormalizedWebhookReplyKind` adds `"interactive_flow"`.
- `NormalizedWebhookMessage` adds:
  - `flowToken?: string`
  - `flowResponse?: Record<string, unknown>`
  - `flowResponseParseError?: string`
- `getMessageReplyMetadata` detects `interactive.type === "nfm_reply"` and `nfm_reply.name === "flow"`.
- `response_json` must be parsed safely. If invalid, keep body `[flow reply]`, set `replyKind = "interactive_flow"`, and include parse error without throwing.
- `getMessageBody` returns `nfm_reply.body` or `[flow reply]`.

Tests:
- valid `nfm_reply` extracts flow token and response object;
- invalid `response_json` does not throw;
- button/list/template behavior is unchanged.

### Exact Flow send payload shape

For `flow_action: "navigate"`, Meta expects `flow_action_payload` to include the target screen and data:

```json
{
  "screen": "QUOTE_INTEREST",
  "data": { "campaignId": "..." }
}
```

The send helper must not pass raw `initialData` as `flow_action_payload` directly. Resolve `startScreenId` from config or first screen in local Flow JSON and build `{ screen, data }`.

Add tests for exact payload shape.

---

## Database adapter

### Create `packages/database/src/adapters/whatsapp-flows.ts`

Functions:

```ts
export const listWhatsappFlowsInSupabase(admin, workspaceId): Promise<WhatsappFlowSummary[]>;
export const getWhatsappFlowByIdInSupabase(admin, workspaceId, flowId): Promise<WhatsappFlowDetail | null>;
export const upsertWhatsappFlowInSupabase(admin, input): Promise<WhatsappFlowDetail>;
export const validateWhatsappFlowInSupabase(admin, workspaceId, flowId): Promise<ValidationResult>;
export const publishWhatsappFlowInSupabase(admin, input: { workspaceId; flowId; userId? }): Promise<WhatsappFlowDetail>;
export const syncWhatsappFlowsFromMetaInSupabase(admin, input: { workspaceId; channelId? }): Promise<{ synced: number }>;
export const recordWhatsappFlowEventInSupabase(admin, input): Promise<void>;
```

Implementation details:
- Resolve channel by explicit `channelId`, active channel metadata, or single active channel in workspace. Always scope by `workspace_id`.
- Read `meta-access-token` via existing vault helper pattern (`readWorkspaceSecret` or RPC wrapper as used in message dispatch).
- `publishWhatsappFlowInSupabase` pipeline:
  1. Load local flow row scoped by workspace.
  2. Run local validator; if blockers, update `validation_errors`, throw `flow_validation_failed`.
  3. If `meta_flow_id` missing, create Meta flow under channel.waba_id.
  4. Upload Flow JSON asset.
  5. If Meta returns validation errors, store them and throw.
  6. Publish.
  7. Update `meta_status`, `local_status`, `published_at`, `last_synced_at`.
  8. Insert audit log (`whatsapp_flow.publish`).
- `recordWhatsappFlowEventInSupabase` should upsert/dedupe by provider event id or `event_key` when present.

### Flow send resolution helper

Create `resolveWhatsappFlowForSendInSupabase(admin, input)`:
- input: `{ workspaceId: string; flowIdOrMetaId: string; channelId?: string | null }`
- matches local UUID first, then `meta_flow_id`;
- always filters by `workspace_id`;
- requires `meta_flow_id`;
- requires `local_status = 'published'`;
- requires sendable `meta_status = 'published'`;
- rejects channel mismatch when `whatsapp_flows.channel_id` is set;
- returns `{ localFlowId, metaFlowId, flowJson, firstScreenId }`.

Tests:
- cross-workspace flow id does not resolve;
- draft/unpublished flow does not resolve;
- published Meta flow resolves by local id and meta id;
- channel mismatch rejects.

### Meta lifecycle safety

Before upload/publish:
- If local row has `meta_flow_id` and `meta_status = 'published'`, do not upload modified JSON in-place. Either require an explicit clone/new-flow path or fail with `published_flow_immutable`.
- Never upload JSON to `deprecated`, `blocked`, or `throttled` Meta rows without explicit operator action.
- Compute `flow_json` hash on validate/upload/publish. Store `last_uploaded_flow_json_hash` and `published_flow_json_hash`.
- If local hash differs from published hash, UI must show “clone required” rather than “publish”.

Tests:
- edited published local Flow cannot upload in-place;
- blocked/throttled/deprecated rows reject publish with actionable error;
- validation errors are persisted and surfaced.

Exports:
- Add to `packages/database/src/index.ts` and `packages/database/src/impl.ts` wrappers.
- Use `(admin as any)` for new tables until types regenerated.

Tests:
- `packages/database/src/adapters/whatsapp-flows.test.ts` with fake admin.
- Cases:
  - rejects cross-workspace access;
  - stores validation errors and does not call Meta when local validation fails;
  - publish pipeline updates row on successful Meta wrappers (mock module);
  - records nfm reply event idempotently;
  - sync maps Meta statuses `DRAFT/PUBLISHED/DEPRECATED/THROTTLED/BLOCKED`.

---

## Message dispatch support

### Modify `packages/domain/src/types.ts`

Change:

```ts
export type SendMode = "freeform" | "template" | "interactive" | "media" | "flow";
```

Or keep DB `send_mode = interactive` and domain-level `sendMode = "interactive"`. Preferred for lower migration risk: use `send_mode = "interactive"` and payload `interactiveType: "flow"`. Do **not** add new enum unless DB enum/check supports it.

### Modify `packages/database/src/adapters/messages.ts`

Extend append outbound input and payload propagation:

- `interactiveType?: "button" | "list" | "flow"`
- `flowId?: string`
- `flowToken?: string`
- `flowCta?: string`
- `flowAction?: "navigate" | "data_exchange"`
- `flowActionPayload?: Record<string, unknown>`

When `sendMode === "interactive" && interactiveType === "flow"`, persist these fields in message payload and outbox payload.

In `dispatchMessageViaMetaInSupabase`, pass them into `buildMetaSendPayload`.

Tests:
- Existing messages tests should include interactive flow payload forwarded to Meta.
- Verify message update remains workspace-scoped.
- Verify `service_window_state` guard allows interactive sends only inside open 24h window unless sent via template button flow later. MVP: require open service window for direct `send_flow` nodes. Campaign flows are sent by template quick reply/journey after inbound reply, so window is open.

### Outbound conversation helper and service-window safety

Do **not** use the current inbound-oriented `findOrCreateConversation` for outbound journey sends. It opens/extends the WhatsApp service window and can create a false policy pass.

Add `findOrCreateOutboundConversationInSupabase(admin, { workspaceId, channelId, contactId })` that:
- scopes by `workspace_id`, `channel_id`, and `contact_id`;
- creates a conversation if missing without setting `service_window_state = 'open'` unless a valid inbound-derived window already exists;
- never increments `unread_count`;
- never extends `service_window_closes_at`.

`send_flow`, future journey outbound nodes, and campaign-started journey sends must use the outbound-safe helper. `appendOutboundMessageInSupabase` / `dispatchMessageViaMetaInSupabase` remain the final service-window enforcement point.

Tests:
- outbound helper does not open a closed/template-only window;
- `send_flow` fails or marks dispatch failed when no open service window;
- campaign inbound button reply opens the service window before queued `start_journey` sends a Flow.

---

## Journey runtime integration

### Modify `packages/domain/src/journeys/journey-nodes.ts`

Extend sendFlow config:

```ts
export const sendFlowConfigSchema = z.object({
  flowId: z.string().min(1),        // local whatsapp_flows.id or meta_flow_id; adapter resolves both
  cta: z.string().min(1).max(30).default("Apri"),
  body: z.string().min(1).default("Completa il modulo su WhatsApp."),
  startScreenId: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/).optional(),
  flowTokenStrategy: z.enum(["run_id", "custom"]).default("run_id"),
  flowToken: z.string().optional(),
  initialData: z.record(z.string(), z.unknown()).default({}),
});
```

Update inspector labels so operators know `flowId` can be selected from local registry once registry UI exists.

### Modify `packages/database/src/adapters/journey-engine.ts`

Replace stub:

```ts
case "send_flow": {
  await appendOutboundMessageInSupabase(admin, conversationId, {
    body: config.body,
    sendMode: "interactive",
    interactiveType: "flow",
    interactiveBody: config.body,
    flowId: resolvedMetaFlowId,
    flowToken,
    flowCta: config.cta,
    flowAction: "navigate",
    flowActionPayload: {
      screen: resolvedStartScreenId,
      data: config.initialData,
    },
  }, { workspaceId, ... });
  currentNodeId = getNextNodeId(graph, node.id);
  break;
}
```

Need to inspect actual function signatures in `journey-engine.ts`. If it does not have conversation/channel context for outbound send, add a helper `sendJourneyFlowMessageInSupabase` in new flows adapter and call from engine with `run.contact_id`, `run.channel_id`, `workspaceId`. It should find or create conversation for contact/channel using existing message helpers.

Flow token:
- Use stable token `journey_run:<runId>:node:<nodeId>`.
- Store token in `messages.payload.flowToken` and event table on completion.

Runtime behavior:
- Sending a Flow should normally be followed by `wait_for_reply` expecting `flow`/`any` reply. Do not auto-complete if graph lacks wait; advance as existing engine does but tests should cover recommended pattern.
- On `nfm_reply`, webhook should record event and queue/resume journey wait if active.

Tests:
- Journey engine test: `send_flow` queues an interactive flow message with flow token and does not stub-advance silently without outbox.
- Webhook test: nfm_reply with matching flow_token resumes waiting journey with `context.flowResponse`.

---

## Webhook ingestion

### Modify `packages/database/src/adapters/webhook.ts`

Add parser for inbound interactive nfm reply:

Meta shape from research:

```json
{
  "messages": [{
    "type": "interactive",
    "interactive": {
      "type": "nfm_reply",
      "nfm_reply": {
        "name": "flow",
        "body": "Sent",
        "response_json": "{\"flow_token\":\"...\",\"field\":\"value\"}"
      }
    }
  }]
}
```

Implementation:
- Parse `response_json` string safely as JSON object.
- Extract `flow_token`.
- Store inbound message with payload/meta fields:
  - `interactiveReplyType: "nfm_reply"`
  - `flowToken`
  - `flowResponse`
- Insert `whatsapp_flow_events` row with event_type `flow.completed`.
- If there is an active `journey_run_waits` row for contact/channel and expected type `any` or new `flow`, queue `journey.resume` with `flowToken`, `flowResponse`, `messageId`.

### Domain change for wait_for_reply

Add `expectedType: "flow"` option to `waitForReplyConfigSchema` and update inspector copy.

### Workspace-scoped Flow reply resume

`queueJourneyResumeForInboundReply` must be extended, not duplicated:
- Add `replyType?: "button" | "text" | "flow"`.
- Add `flowToken?: string`.
- Add `flowResponse?: Record<string, unknown>`.
- Query waits scoped by workspace. If `journey_run_waits` lacks `workspace_id`, add it in migration or join through `journey_runs`.
- Accept wait rows only when:
  - `expected_type = 'any'`, or
  - `expected_type = 'flow'` and replyType is `flow`, or
  - existing button/text logic matches.
- Queue `journey.resume` payload with flow fields.
- Dedupe key should include wait id and inbound message id when available: `journey.resume:<waitId>:<inboundMessageId>`.

`resumeJourneyRun` must merge into run context:
- `replyType`
- `flowToken`
- `flowResponse`
- `inboundMessageId`

Tests:
- Flow reply cannot resume another workspace’s wait;
- expectedType `button` does not consume Flow reply;
- expectedType `flow` resumes and stores `context.flowResponse`.

### Flow lifecycle/status webhooks

`webhook-domain.ts` already classifies `flows`. Add a thin processor path in central webhook processing if available:
- For `flows` field changes, call `recordWhatsappFlowEventInSupabase` and update local `whatsapp_flows` status by `meta_flow_id` if present.
- Preserve existing domain event storage.

Tests:
- Inbound nfm_reply parser records event and does not crash on invalid response_json.
- Invalid JSON records raw event with validation error but still stores inbound message safely.
- Lifecycle event updates matching local flow status scoped by workspace.

---

## Campaign response route → journey/flow bridge (BORD-431)

### Domain action

Existing campaign route actions include `start_journey` but runtime currently audits only. Implement it.

In `packages/database/src/adapters/campaigns.ts`, inside campaign response routing:
- On first-response claim success, for `start_journey` action:
  - Validate `journeyId` exists and is active/published in same workspace.
  - Queue `journey_trigger` outbox job with payload:

```json
{
  "journeyId": "...",
  "contactId": "...",
  "channelId": "...",
  "triggerContext": {
    "source": "campaign_response",
    "campaignId": "...",
    "campaignRecipientId": "...",
    "buttonId": "futura_not_booked",
    "inboundMessageId": "..."
  }
}
```

- Use stable dedupe key: `campaign-response:start-journey:<campaignRecipientId>:<buttonId>:<journeyId>`.
- Do not execute journey inline in webhook transaction.
- If queue insert conflicts/existing job, treat as idempotent success.
- Record audit log.

Do not call `queueOutboxJobInSupabase` directly for `start_journey`; it throws on dedupe conflicts. Extract/create a reusable `queueOutboxJobIdempotentlyInSupabase(admin, input)` in `outbox.ts` or a shared adapter and use it here. Use the same helper for any Flow-related jobs.

Also harden `startJourneyRun` itself:
- Load `journeys` scoped by `workspace_id`, id, and sendable status (`active`/`published` depending current vocabulary).
- Load latest `journey_versions` only after validating the journey row belongs to the same workspace.
- Add cross-workspace replay tests for `journey_trigger` jobs.

Tests:
- start_journey queues job only once.
- start_journey is blocked cross-workspace.
- opt-out still runs even if start_journey exists or first response already claimed.

### Futura follow-up journey seed

Add starter journey definition JSON in `planning/campaigns/futura-flow-followup-journey.json` or seed helper:
- Trigger: webhook/campaign_response or manual trigger via outbox payload.
- If `context.buttonId == futura_not_booked`:
  - send_flow: Futura quote interest flow (once flow registry exists), then wait_for_reply expected `flow`.
  - after flow response: tag/contact attribute; handoff to sales.
- If `futura_already_booked`: tag and end.
- If `marketing_opt_out`: should be handled by campaign route before journey; end if ever started.

---

## Minimal Futura Flow JSON

Create `planning/flows/futura_quote_interest.flow.json`:

```json
{
  "version": "5.0",
  "screens": [
    {
      "id": "QUOTE_INTEREST",
      "title": "Richiesta proposta",
      "terminal": true,
      "success": true,
      "data": {},
      "layout": {
        "type": "SingleColumnLayout",
        "children": [
          { "type": "TextHeading", "text": "Prepariamo una proposta Futura" },
          { "type": "TextBody", "text": "Conferma se vuoi essere ricontattato da GB Viaggi per ricevere una proposta aggiornata su periodo e disponibilità." },
          {
            "type": "RadioButtonsGroup",
            "name": "interest",
            "label": "Come preferisci procedere?",
            "required": true,
            "data-source": [
              { "id": "call_me", "title": "Vorrei essere ricontattato" },
              { "id": "send_options", "title": "Inviatemi alcune opzioni" },
              { "id": "not_now", "title": "Non ora" }
            ]
          },
          {
            "type": "Footer",
            "label": "Invia",
            "on-click-action": {
              "name": "complete",
              "payload": {
                "interest": "${form.interest}"
              }
            }
          }
        ]
      }
    }
  ]
}
```

Validate locally. Submit manually only after runtime wrappers land and workspace token/channel are verified. Do not auto-publish a Flow unless user explicitly approves content and endpoint mode.

---

## API routes and UI

### App API routes

Create:
- `apps/app/app/api/whatsapp-flows/route.ts`
  - GET list flows for workspace.
  - POST create/upsert local draft flow.
- `apps/app/app/api/whatsapp-flows/[flowId]/route.ts`
  - GET detail, PATCH update draft, DELETE local draft only if not published/meta absent.
- `apps/app/app/api/whatsapp-flows/[flowId]/validate/route.ts`
  - POST run local validator; returns issues.
- `apps/app/app/api/whatsapp-flows/[flowId]/publish/route.ts`
  - POST publish pipeline; auth required.
- `apps/app/app/api/whatsapp-flows/sync/route.ts`
  - POST sync from Meta.

All routes use `requireSettingsAccess()` and pass `workspaceId` to DB wrappers. No workspaceId in request body.

### `/journeys/flows` page

Replace coming-soon state with:
- table/list of flows: name, local status, Meta status, category, updated, validation issue count, preview link if present.
- buttons: Import starter, Validate, Publish, Sync from Meta.
- basic detail drawer or route is optional.
- banner: “Visual screen builder is not enabled yet; this page manages runtime Flow JSON drafts and publication.”

Tests:
- route auth/validation tests for API.
- component smoke test if existing framework supports.

---

## Linear alignment

Use existing issues rather than creating duplicates when possible:

- `BORD-107` remains umbrella for plan/ticketization; update comment with this plan and implementation wave split.
- `BORD-420` is visual designer; leave Backlog or In Progress only for UI registry slice, not full visual designer.
- `BORD-384` is flows webhook; make In Progress for webhook ingest slice.
- `BORD-431` is campaign-to-journey attachment/start + Futura follow-up; make In Progress for campaign bridge slice.
- `BORD-100` is Quote follow-up consent -> quote PDF; this becomes Futura quote-interest starter flow. Make In Progress.
- Add new child issues only if no existing issue maps:
  - `Flows runtime DB + Meta API wrappers`
  - `Flow interactive send payload + journey send_flow runtime`
  - `Flows registry API/UI`

---

## Implementation task split for subagents

### Stream A1 — Domain + WhatsApp payload/API + webhook normalization

**Worktree:** `/root/sb-flows-foundation`

**Branch:** `feat/flows-runtime-foundation`

**Linear:** BORD-107 + foundation child issue.

**Objective:** Add domain schemas/validator, WhatsApp flow send payload, Meta Flow API wrappers, `nfm_reply` normalization, and starter Flow JSON. No database adapter/UI yet.

**Files:**
- Create `packages/domain/src/whatsapp-flows.ts`
- Modify `packages/domain/src/index.ts`
- Create `packages/domain/src/whatsapp-flows.test.ts`
- Create `packages/whatsapp/flows.ts`
- Modify `packages/whatsapp/index.ts`
- Modify/export from `packages/whatsapp/package` if needed
- Create/modify `packages/whatsapp/flows.test.ts` and `packages/whatsapp/index.test.ts`
- Create `planning/flows/futura_quote_interest.flow.json`

**TDD tasks:**
1. Write failing domain validator tests for reserved `SUCCESS`, missing terminal, invalid routing target, duplicate screen IDs, null detection, and valid Futura starter.
2. Implement domain schema/validator.
3. Write failing WhatsApp payload test for interactive flow payload.
4. Implement `buildMetaSendPayload` flow branch.
5. Write API wrapper unit tests using mocked `fetch`.
6. Implement Meta Flow API wrappers.
7. Add migration and run SQL lint/sanity by inspection.

**Verification:**
- `pnpm --filter @repo/domain test`
- `pnpm --filter @repo/whatsapp test`
- `pnpm --filter @repo/domain typecheck`
- `pnpm --filter @repo/whatsapp typecheck`
- `pnpm exec biome check <touched files>`

**Review focus:** schema safety, no token logging, no accidental DB enum change, exact Meta payload shape.

---

### Stream A2 — DB migration + flow adapter foundation

**Worktree:** `/root/sb-flows-db`

**Branch:** `feat/flows-runtime-db`

**Depends on:** Stream A1 merged.

**Linear:** BORD-107 + foundation child issue.

**Objective:** Add `whatsapp_flows`/`whatsapp_flow_events` tables and database adapter primitives without invoking sends.

**Files:**
- Create migration `supabase/migrations/<timestamp>_whatsapp_flows_runtime.sql`
- Create `packages/database/src/adapters/whatsapp-flows.ts`
- Create `packages/database/src/adapters/whatsapp-flows.test.ts`
- Modify `packages/database/src/impl.ts`, `packages/database/src/index.ts`

**TDD tasks:**
1. Write failing adapter tests for cross-workspace get/list/upsert, validation error persistence, event idempotency, and status mapping.
2. Implement adapter primitives.
3. Add migration with RLS, indexes, `journey_run_waits.workspace_id` hardening if needed.
4. Add wrapper exports.

**Verification:**
- `pnpm --filter @repo/database typecheck`
- targeted vitest for `whatsapp-flows.test.ts`
- biome on touched files
- migration review for RLS/workspace scoping

---

### Stream B1 — Message dispatch + outbound conversation helper

**Worktree:** `/root/sb-flows-runtime`

**Branch:** `feat/flows-runtime-dispatch`

**Depends on:** Stream A1 + A2 merged.

**Linear:** BORD-100.

**Objective:** Add outbound-safe conversation helper, persist flow message payloads, and dispatch Meta Flow interactive messages. Do not modify campaign routing yet.

**Files:**
- Modify `packages/database/src/adapters/messages.ts`
- Modify messages tests.
- Modify messages tests.
- Add/modify outbound conversation helper tests.

**TDD tasks:**
1. Test adapter rejects cross-workspace flow access and stores validation errors.
2. Implement flow adapter list/get/upsert/validate/publish skeleton.
3. Test `appendOutboundMessageInSupabase` persists flow payload and outbox job payload.
4. Implement message adapter flow fields.
5. Test `dispatchMessageViaMetaInSupabase` passes flow fields to `buildMetaSendPayload`.
6. Implement dispatch mapping.
7. Test journey engine `send_flow` queues a message and uses token `journey_run:<runId>:node:<nodeId>`.
8. Implement journey engine `send_flow` real dispatch.

**Verification:**
- `pnpm --filter @repo/database typecheck`
- targeted vitest for database adapter/messages/journey-engine.
- `pnpm exec biome check <touched files>`

**Review focus:** workspace scoping, service-window behavior, no inline Meta sends inside webhook transaction, idempotency and dedupe keys.

---

### Stream B2 — Journey send_flow runtime

**Worktree:** `/root/sb-flows-journey-runtime`

**Branch:** `feat/flows-journey-runtime`

**Depends on:** Stream A1 + A2 + B1 merged.

**Linear:** BORD-100.

**Objective:** Make journey `send_flow` real and propagate Flow resume context.

**Files:**
- Modify `packages/domain/src/journeys/journey-nodes.ts`
- Modify `apps/app/components/journey-editor/inspector.tsx`
- Modify `packages/database/src/adapters/journey-engine.ts`
- Modify journey-engine tests

**TDD tasks:**
1. Test `wait_for_reply.expectedType = 'flow'` schema.
2. Test `send_flow` resolves published Flow and queues an interactive Flow message with `journey_run:<runId>:node:<nodeId>` token.
3. Test `resumeJourneyRun` merges `flowToken` and `flowResponse` into context.
4. Implement runtime changes.

**Verification:**
- targeted journey/domain tests
- `pnpm --filter @repo/database typecheck`
- `pnpm --filter @repo/domain typecheck`
- biome

---

### Stream C1 — Webhooks: Flow replies and lifecycle events

**Worktree:** `/root/sb-flows-webhooks`

**Branch:** `feat/flows-webhooks`

**Depends on:** Stream A1 + A2 + B2 merged.

**Linear:** BORD-384.

**Objective:** Parse Flow replies/lifecycle events, record `whatsapp_flow_events`, and resume workspace-scoped waits. Do not modify campaign routing yet.

**Files:**
- Modify `packages/database/src/adapters/webhook.ts`
- Modify `packages/database/src/adapters/webhook-domain.ts` if needed.
- Modify webhook tests.
- Modify `packages/database/src/adapters/whatsapp-flows.ts` if needed for lifecycle status updates.

**TDD tasks:**
1. Write failing webhook test for `interactive.nfm_reply.response_json` storing message payload and flow event.
2. Implement safe parser and event record.
3. Write failing webhook test for invalid response_json: no crash, message stored, flow event with error.
4. Implement invalid JSON handling.
5. Write failing lifecycle `flows` webhook test updating local flow status by `meta_flow_id` scoped to workspace.
6. Implement lifecycle update.
7. Write failing campaign response route test: `start_journey` queues `journey_trigger` with stable dedupe key.
8. Implement start_journey action.
9. Add test: opt-out still honored even after first response / route failure.

**Verification:**
- targeted vitest for webhook-domain/webhook/campaigns.
- `pnpm --filter @repo/database typecheck`
- biome.

**Review focus:** idempotency, first-response race guard, opt-out precedence, no start_journey for cross-workspace journey IDs, no lost side effects on webhook redelivery.

---

### Stream C2 — Campaign response start_journey bridge

**Worktree:** `/root/sb-flows-campaign-bridge`

**Branch:** `feat/flows-campaign-start-journey`

**Depends on:** Stream A2 + B2. Can run before C1 but must be feature-flagged until C1 lands.

**Linear:** BORD-431.

**Objective:** Implement campaign response `start_journey` idempotently and seed Futura follow-up journey definition.

**Files:**
- Modify `packages/database/src/adapters/campaigns.ts`
- Modify campaign response routing tests
- Modify `packages/database/src/adapters/outbox.ts` or add shared idempotent queue helper
- Create `planning/campaigns/futura-flow-followup-journey.json`

**TDD tasks:**
1. Test start_journey queues one `journey_trigger` with dedupe key.
2. Test duplicate webhook/redelivery treats existing job as success.
3. Test cross-workspace journeyId is rejected.
4. Test opt-out still takes precedence and remains honored.
5. Implement idempotent queue helper and campaign action.

**Verification:**
- targeted campaign/outbox tests
- `pnpm --filter @repo/database typecheck`
- biome

---

### Stream D — App API + registry UI + docs/Linear

**Worktree:** `/root/sb-flows-ui-api`

**Branch:** `feat/flows-registry-ui`

**Depends on:** Stream A and B.

**Linear:** BORD-420 but explicitly “runtime registry slice”, not full visual builder.

**Objective:** Expose minimal flow registry and publish/sync operations in the app.

**Files:**
- `apps/app/app/api/whatsapp-flows/route.ts`
- `apps/app/app/api/whatsapp-flows/[flowId]/route.ts`
- `apps/app/app/api/whatsapp-flows/[flowId]/validate/route.ts`
- `apps/app/app/api/whatsapp-flows/[flowId]/publish/route.ts`
- `apps/app/app/api/whatsapp-flows/sync/route.ts`
- `apps/app/app/journeys/flows/page.tsx`
- new component e.g. `apps/app/components/whatsapp-flows-workspace.tsx`
- docs page update if needed.

**TDD tasks:**
1. API route tests: unauthenticated returns 401; authenticated calls DB wrapper with session workspaceId; invalid JSON returns 400.
2. Implement routes.
3. UI page reads flows and renders empty state + list state + validation issue count.
4. Add publish/sync buttons with disabled/loading/error states.
5. Add copy preview link action if preview_url exists.

**Verification:**
- `pnpm --filter app typecheck`
- route tests if app tests support.
- `cd apps/app && npx next build` if app build-sensitive.
- biome.

**Review focus:** no client-provided workspaceId, clear “not full visual builder” UX, no token leakage in errors.

---

## Deployment sequencing and feature flags

Use flags even if implemented as env/config guards first:
- `WHATSAPP_FLOWS_RUNTIME_ENABLED` gates registry API/UI and publish/sync actions.
- `WHATSAPP_FLOWS_SEND_ENABLED` gates journey `send_flow` dispatch.
- `CAMPAIGN_START_JOURNEY_ENABLED` gates campaign response `start_journey` execution.

Rollout order:
1. Merge/apply DB migration first.
2. Deploy passive code paths: domain schemas, WhatsApp `nfm_reply` normalization, flow event persistence, Meta wrappers not invoked by UI.
3. Enable registry API/UI for canary workspace only.
4. Publish/verify Futura Flow manually in staging/GB workspace.
5. Deploy `send_flow` runtime with send flag off by default.
6. Enable `send_flow` for canary workspace.
7. Enable campaign `start_journey` only after webhook reply ingestion is verified.
8. Canary test: campaign template sent → button reply opens service window → `start_journey` job queued idempotently → `send_flow` message dispatched → `nfm_reply` parsed → `whatsapp_flow_events` row inserted → journey resumed with `context.flowResponse`.

Rollback:
- Disable flags to block publish/send/start_journey.
- Keep webhook parser passive and DB tables intact.
- Deprecate Meta Flow only if content is unsafe; do not delete published Flows.

---

## Controller execution order

Because Streams B/C/D depend on A, do not dispatch all four as fully independent PRs unless using stacked branches. Safer execution:

1. Dispatch Stream A1 first. Merge after review/CI.
2. Dispatch Stream A2 DB migration/adapter after A1. Merge and apply migration to Supabase before runtime streams.
3. Dispatch Stream B1 message dispatch after A2.
4. Dispatch Stream B2 journey runtime after B1.
5. Dispatch Stream C1 webhook Flow reply/lifecycle after B2.
6. Dispatch Stream C2 campaign start_journey after B2, but keep feature flag off until C1 passes.
7. Dispatch Stream D registry API/UI after A2+B1.
8. Final integration sweep: send test Flow message in staging/workspace, tap it, verify `whatsapp_flow_events`, `messages.payload.flowResponse`, journey resume, and campaign response start.

---

## Adversarial risks and mitigations

1. **Meta Flow API payload drift**
   - Mitigation: wrappers isolated in `packages/whatsapp/flows.ts`, tests mock exact request shape, errors stored raw in validation_errors.

2. **Workspace/token leakage**
   - Mitigation: no workspaceId from request body; all DB wrappers require workspaceId from auth/job; tokens only read in server adapters; no token logs.

3. **Service window false positive**
   - Direct Flow interactive sends require open service window. Campaign flows should be started after inbound button reply, which opens window. UI/docs must say this.

4. **Webhook redelivery/idempotency**
   - `whatsapp_flow_events` has unique provider_event_id when available; flow_token can also be used for dedupe if provider id absent.

5. **Journey run double-resume**
   - Follow current wait claim semantics; snapshot fallback must no-op if run no longer waiting.

6. **Full visual builder scope creep**
   - Registry/publish UI is not a visual builder. Keep BORD-420 full visual designer backlog open.

7. **Flow JSON static validator incomplete**
   - Local validator catches MVP blockers; Meta validation remains source of truth on publish. Store/surface Meta validation errors.

---

## Definition of done for this wave

- A valid Futura Flow JSON exists in repo and passes local validator.
- Flow can be created/uploaded/published to Meta via Switchbord server code.
- `send_flow` journey node queues an interactive flow message with Meta payload `interactive.type = "flow"`.
- Inbound `nfm_reply` is parsed, stored, and can resume a waiting journey.
- Campaign response `start_journey` queues a journey trigger idempotently and securely.
- `/journeys/flows` lists local/Meta flow status and can validate/publish/sync.
- Linear issues BORD-431/BORD-384/BORD-100 have concrete implementation comments; BORD-420 remains scoped to full visual builder unless fully implemented.
