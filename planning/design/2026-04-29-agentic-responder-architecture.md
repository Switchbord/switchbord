# Agentic Responder Architecture — Campaigns, Support, After-Hours, Booking

Date: 2026-04-29
Author: Hermes Agent (OpenAI GPT-5.5 via OpenRouter)
Status: Design / roadmap seed
Branch: `design/agentic-responder-architecture`
Worktree: `/root/sb2-agentic-responder-architecture`

## Executive summary

Switchbord already has the foundation for `/agents`: an agent builder UI, `ai_agents`, channel-level auto-reply settings, `agent.run` outbox execution, message drafts, evaluation tables, Margaret tools, and campaign/journey primitives. The next safe wedge is not “give the bot every tool and let it answer”; it is a policy-gated responder runtime that defaults to draft mode, emits structured proposals, routes between narrow specialists, and only escalates to tool-calling/booking workflows after deterministic validation and human/policy approval. The GB voice/Travio work strongly supports a supervisor split: lightweight responder for conversation, stronger worker-side supervisor for multi-step tools, MCP/connector gateway for business systems, and a finalization layer for durable writes.

## 1. Current state in Switchbord

### 1.1 What exists

| Capability | Evidence / files | Notes |
|---|---|---|
| Agent builder UI | `apps/app/app/agents/page.tsx`, `apps/app/app/agents/[id]/config/page.tsx`, `apps/app/app/agents/[id]/tools/page.tsx`, `apps/app/app/agents/[id]/mcp/page.tsx`, `apps/app/components/agents-list.tsx`, `agent-config-form.tsx`, `agent-tools-editor.tsx`, `agent-mcp-editor.tsx` | `/agents` exists as product surface, not just an idea. |
| Agent DB config | `supabase/migrations/20260414000000_llm_providers_and_ai_agents.sql`, `20260419000007_ai_agents.sql`, `20260419000010_agent_tools_mcp.sql`, `20260419000013_implementer_mode.sql` | `ai_agents` has workspace scoping, model/prompt/tools/MCP-ish JSON fields, active flag. |
| Channel auto-reply | `supabase/migrations/20260417030000_agent_auto_reply.sql`, `apps/app/components/settings-channel.tsx` | `channels.auto_reply_mode = off | draft | auto_send`, `auto_reply_agent_id`, `conversations.needs_human`, `message_drafts`. |
| Inbound queueing | `packages/database/src/adapters/webhook.ts` | New inbound WhatsApp messages can enqueue `agent.run` with a dedupe key. |
| Worker execution | `packages/database/src/adapters/outbox.ts` | `agent.run` hydrates conversation+agent, resolves provider secret, calls `executeAgent`, writes execution telemetry, creates draft or auto-send message. |
| Agent executor | `packages/ai/src/agents/executor.ts` | Generates text with last 20 messages, tools, PII redaction support, step cap. |
| Margaret operator assistant | `apps/app/app/api/ai-assistant/route.ts`, `packages/ai/src/tools/index.ts`, `packages/ai/src/tools/permissions.ts`, `packages/ai/src/prompts.ts` | Richer and safer than autonomous responder path: RBAC-gated tools, HITL approvals, page context, vault-first key resolution. |
| Draft accept/reject | `apps/app/app/api/conversations/[conversationId]/drafts/**`, `apps/app/components/inbox-workspace.tsx` | Human review path exists; this should remain the default safety boundary. |
| Campaign/journey hooks | `packages/database/src/adapters/campaigns.ts`, `packages/database/src/adapters/journey-engine.ts`, `supabase/migrations/20260508000000_campaign_response_routing.sql`, `20260509000000_whatsapp_flows_runtime.sql` | Deterministic campaigns and WhatsApp Flow/journey follow-ups are already present. |
| Evaluation scaffolding | `supabase/migrations/20260419000012_agent_evaluation.sql`, `packages/database/src/adapters/agent-evaluation.ts`, `apps/app/components/agent-evaluation-dashboard.tsx` | Tables and components exist, but feedback/eval wiring is incomplete. |
| Existing planning | `docs/AI_ARCHITECTURE.md` | Good foundation, partially stale vs implementation. |

### 1.2 Current implementation gaps that block reliable responders

1. Agent config drift.
   - `/api/agents` creates `model = gpt-4o` but does not set `provider`; original DB defaults may leave provider as Anthropic. Worker then can try Anthropic with an OpenAI model.
   - UI edits `enabled_tools`; worker/executor reads `tools`. This means toggles in `/agents/:id/tools` likely do not control responder execution.
   - MCP UI stores `mcp_servers`; `executeAgent` explicitly says webhook/MCP tools are future work, and worker passes `mcpServers: []`.

2. Auto-send path is not yet production-safe.
   - `agent.run` auto-send inserts `messages` directly and queues `message.dispatch` instead of sharing `appendOutboundMessage` / full send-eligibility validation.
   - It checks `service_window_state` but not `service_window_closes_at` or full consent state.
   - Draft insertion is not idempotent by inbound message; retry after partial side effects can duplicate drafts.

3. Draft review is useful but too thin.
   - `message_drafts` lacks first-class `inbound_message_id`, `execution_id`, `reason`, `reviewed_by`, `rejected_at`, `rejected_reason`, `expires_at` columns.
   - Accept route is not an atomic claim+send+mark transaction, so concurrent accepts can duplicate outbound messages.
   - Reject route does not persist the documented rejection reason.

4. Handoff is not first-class enough.
   - `conversations.needs_human` exists, but auto-trigger does not clearly skip already-escalated conversations.
   - Handoff detection is text heuristic (`[handoff]`, `[human]`, “need a human…”), not structured output.
   - Need inbox filter/banner, assignment/SLA path, and an explicit “resume automation” action.

5. Evaluation is not closed-loop.
   - Accept/reject outcome is not automatically linked back to `ai_agent_executions` or `agent_evaluations`.
   - Existing evals check tool availability, not policy compliance, routing correctness, hallucination, escalation accuracy, or WhatsApp-window behavior.

6. MCP/tooling is not safe to turn on for responders yet.
   - MCP headers live in JSONB, not Vault-backed references.
   - `executeAgent` has system context and no actor user; permission fallback could become dangerous if mutation tools are exposed.
   - Need runtime allowlist + policy denial audit in addition to model-visible tool manifests.

## 2. External builder patterns to adopt

### 2.1 ElevenLabs / ElevenAgents

Relevant docs reviewed:
- Overview: https://elevenlabs.io/docs/eleven-agents/overview.mdx
- Workflows: https://elevenlabs.io/docs/eleven-agents/customization/agent-workflows.mdx
- Knowledge base/RAG: https://elevenlabs.io/docs/eleven-agents/customization/knowledge-base.mdx and `/rag.mdx`
- Dynamic variables: https://elevenlabs.io/docs/eleven-agents/customization/personalization/dynamic-variables.mdx
- Agent transfer: https://elevenlabs.io/docs/eleven-agents/customization/tools/system-tools/agent-transfer.mdx
- MCP security: https://elevenlabs.io/docs/eleven-agents/customization/tools/mcp/security.mdx
- Versioning: https://elevenlabs.io/docs/eleven-agents/operate/versioning.mdx
- Testing/evals: https://elevenlabs.io/docs/eleven-agents/customization/agent-testing.mdx

Patterns to copy conceptually:
- Agent = versioned config package: model, prompt, tools, KB, variables, privacy, analytics, deployment branch/version.
- Workflow graph = nodes with transfer/subagent/dispatch/end concepts.
- Subagents can override base instructions/tools/KB for a narrow phase.
- MCP approval modes should map to Switchbord risk tiers: always ask, fine-grained approval, no approval.
- Knowledge can be retrieval-only or prompt-included; critical policy snippets can be prompt context, large docs should be RAG.
- Dynamic variables are first-class; secret variables must never enter the model prompt.
- Testing includes scenario tests, tool-call tests, simulation tests, tool mocking, batch testing, and CI.

### 2.2 OpenAI Agents / Responses / Realtime / Agent Builder

Relevant docs reviewed:
- Agents guide: https://developers.openai.com/api/docs/guides/agents.md
- Define agents: https://developers.openai.com/api/docs/guides/agents/define-agents.md
- Orchestration: https://developers.openai.com/api/docs/guides/agents/orchestration.md
- Running agents / interruptions: https://developers.openai.com/api/docs/guides/agents/running-agents.md
- Guardrails + approvals: https://developers.openai.com/api/docs/guides/agents/guardrails-approvals.md
- Agent Builder: https://developers.openai.com/api/docs/guides/agent-builder.md
- Agent Builder node reference/safety: https://developers.openai.com/api/docs/guides/node-reference.md and `/agent-builder-safety.md`
- MCP/tools/tool search/skills: `/tools-connectors-mcp.md`, `/tools-tool-search.md`, `/tools-skills.md`
- Voice/realtime/server controls: `/voice-agents.md`, `/realtime-server-controls.md`, `/realtime-mcp.md`

Patterns to adopt:
- Start with one focused agent; split only when ownership, policy, tools, or trace clarity require it.
- Use handoffs when another specialist should own the user-facing conversation; use agents-as-tools when a manager should stay in control and call specialists as bounded capabilities.
- Interrupts/human approvals must be resumable, not ad hoc flags.
- Guardrails should exist at input, output, and tool-call levels.
- Tool search/progressive disclosure matters once tool count grows: don't expose every tool to every responder.
- Agent Builder visual workflows should map to code/DB schema cleanly: start, agent, guardrail, MCP, if/else, human approval, transform, set-state.

### 2.3 Other builders

| Builder | Useful pattern for Switchbord |
|---|---|
| LangGraph | Durable graph execution, checkpoints, interrupts, explicit state transitions, router/orchestrator-worker/evaluator patterns. |
| Dify | Workflow/chatflow builder with tool nodes, logic, checkpoint/human input, knowledge retrieval settings. |
| Voiceflow | Separation between global prompt, instructions, playbooks, workflows, KB, and tools. |
| Botpress | Specialized agents (Knowledge, Policy, HITL, Summary, Translator), Autonomous Nodes with explicit variable/tool access. |
| n8n | Human-in-the-loop before AI tool calls for irreversible actions, external communications, purchases, compliance. |
| Retell/Vapi | Voice-specific specialist/subagent routing, dynamic variables, KB per node, transfer patterns, QA over transcripts. |

## 3. GB voice / Travio lessons

Source artifacts:
- `/root/gb/gb-voice2-planning/docs/2026-04-23-gb-voice2-architecture-plan.md`
- `/root/gb/gb-voice2-planning/functional-mvp-linear-plan-2026-04-27.md`
- `/root/gb/gb-voice2-planning/travio-quote-flow.md`
- `/root/gb/gb-voice2-backend/src/services/supervisor-agent.ts`
- `/root/gb/gb-voice2-backend/src/services/finalization-service.ts`
- `/root/gb/gb-voice2-mcp/src/tools/travio.ts`
- `/root/gb/gb-voice-agent/docs/prd/2026-04-22-openai-realtime-mcp-post-call-crm-prd.md`

Critical lessons:

1. Use a supervisor split.
   - Voice plan: realtime agent only talks/listens and calls `ask_supervisor`; backend supervisor does reasoning/tool orchestration.
   - Switchbord text/WhatsApp equivalent: inbound responder should be lightweight and bounded; worker-side supervisor handles multi-step booking/support workflows.

2. Scratchpad is not durable truth.
   - Candidate facts can be stored with provenance/confidence/evidence, but CRM/booking/customer truth changes only through finalization/committer code.
   - Switchbord should treat responder output as proposal/draft/action plan, not as durable CRM or booking state.

3. Travio quote flow is a state machine.
   - Flow: auth -> search -> repeated picks -> cart -> reservation option hold (`status: 0`) -> print/send.
   - “Quote” is not harmless local text; it can create an option/reservation hold.
   - Switchbord should model booking tools as explicit stateful steps with persisted `booking_workflow_runs`, not one free-form `create_quote` tool.

4. Finalization must be deterministic.
   - Build evidence bundle, ask model to propose actions, validate schema/evidence, commit accepted actions in deterministic order with idempotency receipt.
   - Switchbord should use the same pattern before sending external messages, creating booking holds, or writing CRM.

5. Tenant mapping must be explicit.
   - GB/Travio credentials must be workspace-bound, not global.
   - The main customer can be the same GB workspace tenant in Switchbord, but every connector lookup must resolve by `workspace_id`.

## 4. Proposed Switchbord architecture

### 4.1 Mental model

Switchbord should model “agentic responders” as a runtime on top of four existing systems:

1. `/agents` config — who the responder is, what it can know, what it can do, when it can act.
2. Inbound pipeline/outbox — when the responder is invoked and how its side effects are queued.
3. Draft/review/finalization — safety boundary before messages, CRM, booking, or campaign actions become real.
4. Journeys/campaigns — deterministic scaffolding around agentic steps.

The core rule: deterministic workflow owns state transitions; the model proposes content, routing, and bounded tool calls.

### 4.2 Canonical config

Add a canonical responder config contract, stored either as columns plus `policy jsonb`, or as a versioned config table. Suggested shape:

```ts
type AgentResponderConfig = {
  id: string;
  workspaceId: string;
  version: number;
  name: string;
  useCase: 'operator_assistant' | 'customer_response' | 'campaign_followup' | 'support' | 'after_hours' | 'booking';
  modelRef: string; // e.g. openrouter/anthropic/claude-sonnet-4.5, openai/gpt-4.1
  languagePolicy: { defaultLocale: 'it' | 'en'; matchCustomerLanguage: boolean };
  instructions: string;
  structuredOutput: 'responder_v1';
  defaultSendMode: 'draft_only' | 'auto_send_eligible';
  confidenceThreshold: number;
  maxSteps: number;
  toolPolicy: ToolPolicyRef[];
  knowledgePolicy: KnowledgePolicyRef[];
  escalationPolicy: EscalationPolicy;
  businessHoursPolicy: BusinessHoursPolicy;
  whatsappPolicy: WhatsAppPolicy;
  rollout: { status: 'draft' | 'test' | 'active' | 'paused'; trafficPercent: number };
};
```

Important: prefer `modelRef` over separate `provider` + `model`, or enforce a single resolver that keeps them consistent.

### 4.3 Structured responder output

Every responder run should return structured output, not just text:

```ts
type ResponderOutputV1 = {
  replyDraft: string;
  confidence: number;
  intent: string;
  route: 'answer' | 'clarify' | 'handoff' | 'booking_quote' | 'campaign_followup' | 'no_reply';
  handoff?: {
    required: boolean;
    reason: 'low_confidence' | 'complaint' | 'unsafe_request' | 'human_requested' | 'booking_change' | 'outside_scope';
    priority: 'normal' | 'urgent';
    note: string;
  };
  proposedActions: ProposedAction[];
  evidenceRefs: EvidenceRef[];
  modelPolicyHints?: {
    perceivedServiceWindowOk?: boolean;
    perceivedConsentOk?: boolean;
    perceivedBusinessHoursOk?: boolean;
    perceivedOptedOut?: boolean;
  };
};
```

The worker should decide what to do with this output. The model does not decide whether a WhatsApp message is sent.

Authoritative policy checks are computed by the worker/finalizer from database state, never trusted from model output. Postflight must derive workspace/tenant scope validity, `needs_human`, freeform eligibility from both `service_window_state = open` and `service_window_closes_at > now`, template-only behavior outside the 24h window, `contacts.subscriber_status`, `contacts.consent_state`, STOP/opt-out state, business-hours policy, and channel/responder rollout flags. Model-provided policy hints may be logged for evaluation, but they cannot permit auto-send.

### 4.4 Tool risk tiers

| Tier | Examples | Default policy |
|---|---|---|
| 0 Local/no side effect | format, classify, summarize | Allow. |
| 1 Read-only scoped | KB search, contact lookup, conversation history, booking availability search | Allow for approved specialists, audit. |
| 2 Reversible write/draft | create internal note draft, prepare quote draft, create support task draft | Allow in draft mode or require policy approval. |
| 3 External communication | send WhatsApp/email/SMS, deliver quote, customer-facing campaign content | Human or deterministic policy approval. |
| 4 Financial/destructive/legal | confirm booking, cancel booking, refunds, delete records, legal claims | Human approval only. |
| 5 Broad MCP/third-party | Arbitrary MCP tools, webhook tools with secrets | Deny by default; fine-grained allowlist + approval. |

### 4.5 Specialist routing

Use a front-door router plus narrow specialists:

```text
Inbound message
  -> policy preflight (workspace, channel, consent, service window, needs_human, dedupe)
  -> triage/router responder
      -> FAQ/support specialist (read-only KB + contact tools)
      -> campaign follow-up specialist (campaign context + journey state)
      -> booking quote specialist (availability search + quote proposal tools)
      -> after-hours intake specialist (capture + callback/task, no risky writes)
      -> human handoff
  -> structured output
  -> deterministic postflight
      -> draft
      -> auto-send only if strict allowlist passes
      -> journey continuation
      -> booking workflow proposal
      -> human escalation
```

Default implementation choice: manager-as-orchestrator for customer-facing replies. Agent-to-agent handoff can be internal until specialist quality is proven.

### 4.6 Integration with campaigns

Campaign responders should not replace deterministic campaign sends.

Recommended path:
1. Campaign launch remains approved-template/deterministic variable substitution.
2. Response routes start deterministic journey nodes or queue a `responder.run` in draft mode with campaign context.
3. Responder can answer follow-up questions inside the 24h window, qualify interest, or propose a booking workflow.
4. Outside 24h window, responder may draft an approved template follow-up or route to journey/template send, but cannot freeform send.
5. Campaign eval tracks reply quality, opt-outs, blocks, conversion, and escalations.

### 4.7 Integration with after-hours support

After-hours mode should be a separate policy, not just `auto_send`.

Minimum safe after-hours responder:
- Greets in customer language.
- Captures identity, intent, urgency, callback preference.
- Answers only high-confidence FAQ from KB.
- Creates a draft/task for human follow-up.
- Escalates urgent/safety/complaint cases.
- Auto-send allowed only for low-risk acknowledgements inside WhatsApp service window and consent constraints.

### 4.8 Integration with booking / Travio

Booking should use a `booking_workflow_run`, not direct free-form tool calls.

Proposed state machine:

```text
collect_requirements
  -> search_availability (read-only / tier 1)
  -> present_options_draft
  -> customer_selects_option
  -> prepare_quote_proposal (tier 2)
  -> operator/customer confirmation
  -> create_option_hold status=0 (tier 3/4, idempotent)
  -> deliver_quote via approved channel/template (tier 3)
  -> follow-up journey
```

Do not expose `booking.cancel`, `booking.confirm status>=1`, or quote delivery as direct autonomous tools in early phases.

## 5. Roadmap

### Phase A — Contract and safety foundation

Goal: make existing `/agents` and `agent.run` coherent, idempotent, and draft-safe.

1. Normalize agent model/provider/tool config.
2. Add responder policy schema and structured output contract.
3. Add draft idempotency and atomic accept/reject.
4. Add first-class handoff fields and inbox handling.
5. Add run -> draft -> review outcome telemetry.
6. Keep auto-send effectively off except internal tests.
7. Enforce tenant/job scope invariants: `agent.run` must assert `job.workspace_id === conversation.workspace_id`; conversation, channel, contact, agent, draft, execution, campaign recipient, journey run, KB entries, and connector credentials must all resolve under the same `workspace_id`; do not trust workspace IDs from payloads.
8. Do not use Margaret's system-context `ALLOW_ALL` tool path for responders. If no human actor exists, use a dedicated responder runtime role with least privilege, an explicit per-agent/per-specialist allowlist, and `tool_policy_denied` audit events.

### Phase B — Simple customer responder

Goal: reliable simple replies in draft mode.

1. Read-only tools only: conversation/contact/KB.
2. Structured output with confidence/handoff reason/evidence refs.
3. Draft every answer; never direct-send by default.
4. Add evals from real accepted/rejected drafts.

### Phase C — After-hours responder

Goal: safe low-risk auto-acknowledgement and intake.

1. Business hours policy and after-hours channel mode.
2. Auto-send strict allowlist for acknowledgement/FAQ only.
3. Handoff queue with SLA and operator assignment.
4. Repeat/cooldown/rate limits.

### Phase D — Campaign follow-up responder

Goal: agentic follow-up attached to deterministic campaigns.

1. Campaign response route -> journey/responder bridge.
2. Campaign context in prompt and tool scope.
3. Template-safe outside-window behavior.
4. Campaign-specific evals and rollout controls.

### Phase E — Booking/Travio proof of value

Goal: prepare a quote after screening without corrupting booking/CRM state.

1. Workspace connector registry for Travio/booking tools.
2. Booking workflow state table.
3. Search/selection/proposal tools.
4. Option-hold/quote delivery only after confirmation/approval.
5. GB workspace pilot.

### Phase F — MCP/tool marketplace

Goal: vetted tools and skills across tenants.

1. Vault-backed MCP/tool secret references.
2. Tool registry with risk tiers, approvals, timeouts, idempotency, audit schema.
3. Fine-grained allowed tools by specialist.
4. Tool search/progressive disclosure.
5. Connector marketplace UI.

## 6. Implementation principles

1. Draft-first. Human-reviewed drafts are product, not a temporary compromise.
2. Deterministic state owns side effects. Model proposes; worker/finalizer commits.
3. Tenant scoping at every layer. Admin client code must always filter by `workspace_id`.
4. Tool policy is code, not prompt text.
5. WhatsApp policy is non-negotiable: 24h freeform window, templates outside the window, consent/opt-out gates.
6. Evals must include forbidden behavior, not only happy paths.
7. GB/Travio is the first proof point, but architecture must remain multi-tenant.
8. Customer data minimization is part of the product contract: prompts/tool context use least-necessary history and KB snippets, secrets never enter prompts, PII redaction/pseudonymization is configurable per workspace/use case, traces/evidence refs cannot expose cross-tenant data, and prompt/completion/tool-output retention follows workspace policy.

## 7. Linear alignment

Existing relevant Linear issues/projects:
- Project: Margaret — Switchbord AI Agent Layer.
- BORD-124: Agent builder UI — done.
- BORD-125: Agent tools + MCP configuration — done at UI/config level, not execution-safe.
- BORD-126: Agent test chat — done.
- BORD-127: Worker agent execution — still relevant but needs updated acceptance criteria.
- BORD-128: Agent-to-agent handoff and multi-agent pipelines — too broad; should be decomposed.
- BORD-129: Agent evaluation — existing eval/monitoring scope; responder outcome/eval work should update/link this issue rather than duplicate it.
- BORD-66/67/68: FAQ runtime, knowledge upload/eval harness, sandbox — relevant to support automation.
- BORD-431: Campaign response start_journey / campaign-to-journey bridge — already covers deterministic response-to-journey handoff; responder bridge should extend it, not reimplement it.
- BORD-450: Futura campaign follow-up — should use deterministic journey plus responder bridge.
- BORD-420: WhatsApp Flows designer — complements booking/screening flows.

Recommended new epic: `Epic: Agentic responders — campaigns, support, after-hours, booking workflows`.

Sub-issues should focus on uncovered blockers rather than duplicating completed agent-builder work.
