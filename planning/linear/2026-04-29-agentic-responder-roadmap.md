# Linear Roadmap Seed — Agentic Responders

Date: 2026-04-29
Design doc: `planning/design/2026-04-29-agentic-responder-architecture.md`

## Parent epic

Title: Epic: Agentic responders — campaigns, support, after-hours, booking workflows
Priority: High
Team: BORD

Description summary:
Build Switchbord's customer-facing agentic responder runtime on top of `/agents`, Margaret tools, outbox, drafts, journeys, campaigns, and workspace-scoped integrations. The first safe wedge is draft-first customer responses with structured output, idempotent review, handoff, and evaluation. Later phases add after-hours support, campaign follow-up, GB/Travio booking quote workflows, and vetted MCP/tool access.

## Existing issues to reference / avoid duplicating

- BORD-124 — Agent builder UI — done.
- BORD-125 — Agent tools + MCP server configuration in agent builder — done at UI/config level; execution remains future work.
- BORD-126 — Agent test chat — done.
- BORD-127 — Worker agent execution — old scope; should be updated/linked, not duplicated blindly.
- BORD-128 — Agent-to-agent handoff and multi-agent pipelines — old broad scope; should become child/future phase.
- BORD-129 — Agent evaluation — existing eval/monitoring scope; responder outcome/eval work should update/link this issue.
- BORD-66 — FAQ agent runtime with handoff thresholds — relevant.
- BORD-67 — Knowledge upload/versioning/evaluation harness — relevant.
- BORD-68 — Agent test sandbox — relevant.
- BORD-431 — Campaign response start_journey / campaign-to-journey bridge — already covers deterministic response-to-journey handoff; responder bridge should extend this, not duplicate it.
- BORD-450 — Futura campaign follow-up after interested replies — related campaign wedge.
- BORD-420 — WhatsApp Flows visual designer — related screening/booking flow infrastructure.

## Proposed new child issues

### 1. Normalize `/agents` config contract for responder execution

Priority: High
Estimate: 1-2 days

Scope:
- Replace provider/model drift with canonical `modelRef` or enforce provider+model consistency.
- Make `/api/agents` read/write responder config, but treat MCP as disabled metadata only until the gateway exists. Do not accept, expose, execute, or log raw MCP auth headers for responder runtime; migrate to Vault-backed secret refs in the MCP/tool gateway issue.
- Decide whether `enabled_tools` replaces `tools` or is compiled into `tools` at save time.
- Ensure worker `agent.run` hydrates exactly the same contract the UI edits.
- Add regression tests for creating an OpenAI model agent and running it without Anthropic mismatch.

Acceptance:
- A newly created `/agents` responder has coherent provider/model config.
- Tool toggles visible in UI are the same toggles used during worker execution.
- MCP config remains stored but not executable until later policy work.
- Raw MCP header secrets are ignored/redacted and are treated as unsafe legacy config until migrated to Vault-backed secret refs.
- `agent.run` asserts `job.workspace_id === conversation.workspace_id`; conversation, channel, contact, agent, draft, execution, campaign recipient, journey run, KB entries, and connector credentials all resolve under the same `workspace_id`.

### 2. Add structured responder output and policy gate

Priority: High
Estimate: 2 days

Scope:
- Define `ResponderOutputV1` with `replyDraft`, `confidence`, `intent`, `route`, `handoff`, `proposedActions`, `evidenceRefs`, and `policyChecks`.
- Update `executeAgent` / `agent.run` to parse structured output and fall back safely to draft on parse failure.
- Add deterministic postflight policy: consent, opt-out, service window, business hours placeholder, needs_human, confidence threshold.
- Audit every decision as allow/draft/handoff/deny.

Acceptance:
- Low confidence or handoff outputs never auto-send.
- Parse failure creates a draft with reason `invalid_structured_output` or equivalent.
- Policy gates use DB-computed values only; model policy hints cannot permit auto-send.
- Freeform auto-send requires both open service window state and unexpired `service_window_closes_at`.
- Auto-send is disabled unless a workspace/channel feature flag, responder rollout status, send mode, confidence threshold, policy gate, and WhatsApp eligibility all pass.
- Auto-send uses the centralized send eligibility path as human sends, or an equivalent shared validator including `consent_state`.
- Responder runtime does not use Margaret's system-context `ALLOW_ALL` tool path; no default core tools are injected unless responder policy allows them.
- Denied tool calls are audited as `tool_policy_denied`.
- `agent.run` summary includes route/reason.

### 3. Make message drafts idempotent and accept/reject atomic

Priority: High
Estimate: 2 days

Scope:
- Add `inbound_message_id`, `agent_execution_id`, `reason`, `confidence`, `handoff_reason`, `reviewed_by`, `rejected_at`, `rejected_reason`, `expires_at` columns to `message_drafts`.
- Add uniqueness to prevent duplicate draft per workspace/conversation/inbound_message/agent.
- Implement RPC or transactional adapter for accept: claim pending draft -> append outbound message -> mark accepted -> audit.
- Persist rejection reason and reviewer.
- Link accept/reject outcome to `ai_agent_executions` or evaluation table.

Acceptance:
- Accept atomically claims a pending draft before creating/dispatching an outbound message.
- Accept uses a stable idempotency key/client_message_id derived from draft id or inbound message id.
- Double-click accept cannot send two outbound messages.
- If send eligibility fails, the draft is not marked accepted; it remains pending or moves to blocked with reason.
- Worker retry after draft insert cannot create duplicate drafts for same inbound message.
- Reject stores `reviewed_by`, `rejected_at`, and `rejected_reason`; rejection does not reuse accepted-field semantics.
- Reject reason appears in telemetry/eval data.

### 4. First-class human handoff for responders

Priority: High
Estimate: 1-2 days

Scope:
- Add structured handoff fields/reasons and stop relying on text heuristic.
- Make webhook auto-trigger skip conversations with `needs_human = true` unless an operator resumes automation.
- Add inbox banner/filter/action for `needs_human` conversations.
- Add “clear handoff / resume automation” action with audit log.

Acceptance:
- Once a responder escalates, no further `agent.run` jobs are auto-enqueued for that conversation until cleared.
- Operators can see why the conversation needs a human.

### 5. Close the evaluation loop from draft outcomes

Priority: Medium
Estimate: 2 days

Scope:
- Connect `ai_agent_executions` -> `message_drafts` -> accepted/rejected outbound message.
- Populate agent evaluations or run-level labels from accept/reject outcomes.
- Add basic dashboard/API for acceptance rate, rejection reasons, handoff rate, low confidence, latency, cost.
- Add golden eval scenarios for responder safety: opted-out user, closed service window, complaint, human requested, booking quote request, campaign reply.

Acceptance:
- Agent Runs/Evaluation UI can show accepted vs rejected draft outcomes.
- CI includes at least one forbidden-behavior eval for responder output/policy gate.

### 6. After-hours responder policy and pilot mode

Priority: Medium
Estimate: 2-3 days

Scope:
- Add channel/responder business hours policy.
- Add after-hours-only mode.
- Auto-send only strict acknowledgements/FAQ inside WhatsApp service window and consent gates.
- Create callback/task draft for human follow-up.
- Add cooldown/max-replies per conversation.

Acceptance:
- During business hours, after-hours responder does not run.
- After hours, safe acknowledgement may auto-send only when workspace/channel feature flag, rollout status, send mode, policy gate, cooldown, consent, and WhatsApp eligibility all pass.
- Outside the 24h freeform window, the responder may only draft/select an approved template path; it must not freeform send.
- Auto-send writes are idempotent using a stable key tied to inbound message/run/draft, not a random UUID.
- Policy denial creates draft/handoff/no-reply with audited reason, not best-effort sending.
- Complex questions create draft/handoff.

### 7. Campaign response -> responder bridge, linked to BORD-431/BORD-450

Priority: Medium
Estimate: 2 days

Scope:
- Attach responder config to campaign response route or journey step.
- Pass campaignId, campaignRecipientId, buttonId, inboundMessageId, segment metadata into responder context.
- Keep deterministic journey/campaign precedence for opt-outs.
- Draft all generated follow-ups by default.

Acceptance:
- A Futura interested reply can queue responder draft with campaign context and no global channel auto-reply dependence.
- If BORD-431 start_journey is already shipped, this issue does not reimplement it; it adds a responder/journey node or route action with stable dedupe, opt-out precedence, and campaign context.
- Campaign responder runs are scoped by `campaign_id`, `campaign_recipient_id`, `button_id`, `inbound_message_id`, and workspace.
- Opt-out routes always take precedence over responder/journey actions.
- Duplicate webhook delivery does not duplicate responder runs, journey starts, drafts, or sends.
- Outside freeform window, responder drafts template-safe next step rather than sending freeform.

### 8. GB/Travio booking workflow design + state table

Priority: Medium
Estimate: 2-3 days

Scope:
- Create detailed implementation plan for workspace-scoped Travio connector and booking workflow state.
- Add DB design for `booking_workflow_runs` and `booking_workflow_events` or equivalent.
- Define tool contracts: search_availability, advance_selection, prepare_quote_proposal, create_option_hold, deliver_quote_draft.
- Identify Vault secret bindings for Travio credentials/proxy.
- Use GB workspace as pilot tenant without hardcoding GB globally.

Acceptance:
- Design has exact schema, tool contracts, idempotency keys, and approval gates.
- No live booking mutation is implemented before policy/approval is accepted.

### 9. Vetted MCP/tool gateway for responders

Priority: Medium
Estimate: 3 days

Scope:
- Move MCP/tool auth from raw JSON headers to Vault-backed secret refs.
- Add tool registry with risk tiers, allowed roles/specialists/channels, timeout, retry, idempotency, approval mode.
- Add runtime allowlist enforcement and `tool_policy_denied` audit events.
- Keep MCP disabled for autonomous responders until gateway exists.

Acceptance:
- A responder cannot call a tool just because it appears in DB JSON.
- Every denied/allowed tool call has an audit record.

### 10. Specialist routing / multi-agent handoff v1

Priority: Low/Medium
Estimate: 2-3 days

Scope:
- Implement internal router that classifies intent and selects specialist profile.
- Start with manager-as-orchestrator rather than user-visible agent handoff.
- Specialists: FAQ/support, campaign follow-up, booking quote, after-hours intake.
- Add trace showing selected specialist and reason.

Acceptance:
- One inbound message can route to a specialist without broadening that specialist's tool/KB surface.
- Low confidence routes to clarification/human rather than random specialist.

## Suggested sequencing

1. Config contract.
2. Structured output + policy gate.
3. Draft idempotency + atomic accept/reject.
4. Human handoff.
5. Evaluation loop.
6. After-hours pilot.
7. Campaign responder bridge.
8. GB/Travio booking workflow.
9. Tool/MCP gateway.
10. Specialist routing.

## Notes for Linear creation

- Use one parent issue as epic, not a Linear project unless we want progress bars and project roadmap view.
- Link old BORD-127/128/129/66/67/68/431/450/420 in parent description.
- Do not mark old BORD-125 complete scope as “MCP execution”; it is only UI/config safe today.
