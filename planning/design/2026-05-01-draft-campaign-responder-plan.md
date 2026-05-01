# Draft-Only Campaign Responder Implementation Plan

> **For Hermes:** Use subagent-driven-development skill to implement this plan task-by-task. After every module, run an adversarial reviewer subagent before proceeding.

**Goal:** Ship a draft-only, campaign-scoped responder wedge for Futura/WhatsApp inbound replies: structured qualification output + operator draft + deterministic policy finalizer, with no autonomous outbound sends.

**Architecture:** Build on existing `agent.run`, `message_drafts`, campaign attribution, Margaret/agent foundations, and worker outbox. The model proposes structured output; deterministic code creates drafts/handoff markers. Campaign context is resolved from inbound messages via conversation/outbound campaign payloads and existing campaign recipient/message metadata.

**Tech Stack:** TypeScript, pnpm/turbo monorepo, Supabase, Vercel AI SDK/OpenRouter via existing `packages/ai`, Vitest, Next.js App Router, worker outbox jobs.

---

## Non-negotiable safety scope

- Default is **draft-only**. No autonomous WhatsApp sends in this PR.
- No broad MCP execution. MCP remains planning/future gateway only.
- No hardcoded GB/Futura IDs in production code.
- Every DB query is workspace-scoped.
- If campaign attribution is ambiguous, fall back to unsolicited/default context and draft-only.
- STOP/opt-out/human handoff are deterministic and model-independent.
- Add docs close to implementation, plus an operator/dev runbook.

## Current-state findings to preserve

- Margaret operator assistant has mature context/tool/HITL foundations in `apps/app/app/api/ai-assistant/route.ts`, `packages/ai/src/prompts.ts`, `packages/ai/src/tools/index.ts`, `packages/ai/src/tools/permissions.ts`.
- Autonomous `agent.run` exists in `packages/database/src/adapters/outbox.ts`, calling `packages/ai/src/agents/executor.ts`.
- Channel auto-reply columns exist: `channels.auto_reply_mode`, `channels.auto_reply_agent_id`; `message_drafts` exists.
- Existing responder path is unsafe for auto-send: unstructured text, heuristic handoff, thin draft metadata, config drift, tool-policy ambiguity.
- Campaign response routing exists in `packages/database/src/adapters/campaigns.ts`, but campaign-scoped responder bridge is missing.
- Existing docs: `planning/design/2026-04-29-agentic-responder-architecture.md`, `planning/linear/2026-04-29-agentic-responder-roadmap.md`.

## Module plan

### Module 1: Structured responder contract

**Objective:** Add a domain-level structured output contract and pure policy helpers.

**Likely files:**
- Create/modify: `packages/domain/src/agents/responder.ts` or similar.
- Modify export barrel if needed: `packages/domain/src/index.ts`.
- Test: `packages/domain/src/agents/responder.test.ts` or adjacent test.

**TDD:**
1. Write tests for `responderOutputV1Schema` accepting valid `replyDraft/confidence/intent/route/qualification/handoff/evidenceRefs`.
2. Write tests for rejecting invalid confidence, missing reply draft when route requires it, unsafe unknown route, malformed qualification field.
3. Implement minimal zod schema/types.
4. Add helper(s) such as `shouldRequireHumanReview(output, policy)` only if needed for later modules.

**Acceptance:**
- `pnpm exec vitest run packages/domain/src/**/responder*.test.ts` passes.
- `pnpm --filter @repo/domain typecheck` passes.
- No DB/app code touched.

**Adversarial review after module:**
- Reviewer checks schema is strict enough, no auto-send semantics, no hidden workspace/user-controlled scope.

### Module 2: Campaign inbound attribution and context resolver

**Objective:** Resolve campaign-scoped context for inbound messages without invoking an LLM.

**Likely files:**
- Create: `packages/database/src/adapters/campaign-responder-context.ts`.
- Tests: `packages/database/src/adapters/campaign-responder-context.test.ts`.
- Export from `packages/database/src/index.ts` / `impl.ts` only if necessary.

**Resolver inputs:**
- `workspaceId`
- `inboundMessageId` or `conversationId + inbound message row`
- optional `contactId/channelId`

**Resolver output:**
- `kind: "campaign" | "unsolicited" | "ambiguous"`
- campaign/campaignRecipient/outbound message/template/campaignSlug where available
- inbound message summary
- contact/conversation summary
- attribution evidence: `button_payload`, `reply_context`, `recent_campaign_outbound`, etc.
- safety fields: `serviceWindowOpen`, `needsHuman`, `consentOk` if cheap to resolve.

**Attribution precedence:**
1. Explicit WhatsApp reply context/provider id -> outbound campaign message payload.
2. Button/list payload already carrying campaignId/campaignRecipientId.
3. Most recent campaign outbound in same conversation within configured attribution window, only if unambiguous.
4. Otherwise unsolicited/ambiguous.

**TDD:**
- Use fake Supabase harness or focused pure resolver if the existing adapter test pattern is easier.
- Cover explicit reply context, recent campaign outbound, multiple recent campaigns ambiguous, no campaign -> unsolicited, workspace scoping.

**Acceptance:**
- `pnpm exec vitest run packages/database/src/adapters/campaign-responder-context.test.ts` passes.
- `pnpm --filter @repo/database typecheck` passes.
- No worker side effects yet.

**Adversarial review after module:**
- Reviewer checks multi-tenant scoping, ambiguity handling, attribution precedence, no PII logging.

### Module 3: Draft-only responder execution/finalizer bridge

**Objective:** Queue/execute a draft-only campaign responder from inbound context and write a message draft with structured metadata.

**Likely files:**
- Modify/create in `packages/ai/src/agents/` for `executeResponder` wrapper or structured output adapter.
- Modify `packages/database/src/adapters/outbox.ts` or add a new job handler `agent.responder.run` / `campaign.responder.run` if lower-risk.
- Modify webhook enqueue path only if safe and narrow; otherwise expose a callable adapter and docs, not auto-enable globally.
- Tests: adapter/executor tests with fake model/tool where possible.

**Execution contract:**
- Input: `workspaceId`, `conversationId`, `inboundMessageId`, optional `campaignContext`.
- Model prompt must include campaign context if scoped.
- Output parsed with Module 1 schema.
- Finalizer creates a `message_drafts` row only.
- Metadata includes: inboundMessageId, executionId, route, confidence, intent, qualification, campaignId, campaignRecipientId, evidenceRefs, policy decisions.
- If handoff required, set/record `needs_human` deterministically; do not auto-send.
- Idempotency: repeated run for same workspace/conversation/inboundMessageId/agentVersion should not create duplicate drafts.

**TDD:**
- Draft created for campaign reply with structured output.
- Duplicate job does not create duplicate draft.
- Low confidence/handoff sets handoff metadata and still draft/no send.
- Opt-out/needs_human blocks responder or marks no-reply depending on policy.

**Acceptance:**
- Targeted tests pass.
- `pnpm --filter @repo/database typecheck`, `pnpm --filter @repo/ai typecheck` if package exists, `pnpm --filter worker typecheck` pass.
- No auto-send.

**Adversarial review after module:**
- Reviewer checks no external communication, idempotency, workspace scoping, consent/handoff gates, no unsafe tool exposure.

### Module 4: Operator/dev documentation and PR readiness

**Objective:** Document how to pilot the responder on Futura campaign replies and how to review outcomes.

**Files:**
- Create/update `planning/design/2026-05-01-draft-campaign-responder-plan.md` with implementation notes and decisions.
- Create `planning/operations/2026-05-01-futura-draft-responder-runbook.md` or similar.
- Optional: Linear seed doc if Linear API is blocked.

**Docs must cover:**
- How to enable in draft mode.
- How campaign attribution works.
- What data is passed to LLM.
- What is never auto-sent.
- How operator reviews drafts.
- How to evaluate accepted/rejected drafts.
- Future MCP gateway recommendations.

**Final verification:**
- `pnpm biome format --write <touched files>`.
- Targeted tests from modules.
- Package typechecks for touched packages.
- `pnpm release:hygiene` only if version bump is included.
- Adversarial final integration review.

## Initial implementation wave

For the first few hours, prioritize Modules 1-3. If time is short, ship a PR with:
- structured contract
- attribution resolver
- draft-only finalizer path behind explicit/manual queue or disabled flag
- thorough docs

Do not rush auto-enabling webhook trigger globally.
