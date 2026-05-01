# Futura Draft Campaign Responder Runbook

Date: 2026-05-01
Branch: `feat/campaign-draft-responder`
Worktree: `/root/sb-campaign-responder`
Status: implementation wedge / not globally enabled

## Purpose

This branch adds the first safe wedge for campaign-scoped responders: structured responder output, deterministic campaign attribution, and a draft-only finalizer that writes `message_drafts` metadata for operator review.

The branch does **not** enable autonomous outbound sends.

## What shipped in this branch

### Module 1 — Domain contract

Files:
- `packages/domain/src/agents/responder.ts`
- `packages/domain/src/agents/responder.test.ts`
- `packages/domain/src/index.ts`

Adds `responderOutputV1Schema` and TypeScript types for a structured responder output.

Important constraints:
- Routes are limited to draft/review/no-reply/opt-out semantics.
- No route means “send externally.”
- `draft_reply` requires a non-empty `replyDraft`.
- Confidence is bounded `0..1`.
- Qualification and evidence references are first-class.

### Module 2 — Campaign attribution/context resolver

Files:
- `packages/database/src/adapters/campaign-responder-context.ts`
- `packages/database/src/adapters/campaign-responder-context.test.ts`
- `packages/database/src/index.ts`
- `packages/database/tsconfig.json`

Attribution precedence:
1. WhatsApp reply context provider message id -> outbound campaign message payload.
2. Inbound payload campaign ids/button context.
3. Recent campaign outbound in the same conversation within attribution window, only if unambiguous.
4. Otherwise `unsolicited` or `ambiguous`.

Every query is workspace-scoped. The resolved context includes `workspaceId`, inbound/contact/conversation summaries, campaign/campaignRecipient/outbound/template summaries, attribution evidence, service-window/needs-human/consent booleans.

### Module 3 — Draft-only finalizer

Files:
- `packages/database/src/adapters/campaign-responder-drafts.ts`
- `packages/database/src/adapters/campaign-responder-drafts.test.ts`
- `packages/database/src/index.ts`

Adds `runCampaignResponderDraftInSupabase(admin, input)`.

Behavior:
- Resolves or validates campaign responder context.
- Rejects caller-provided context whose `workspaceId` does not match input.
- Checks for existing draft via idempotency key before calling the responder executor.
- Blocks before executor call if contact consent is not OK or conversation already `needs_human`.
- Validates executor output with `responderOutputV1Schema`.
- Creates `message_drafts` only for `draft_reply` / `human_review` with valid replyDraft.
- Marks `conversations.needs_human = true` for human-review/handoff routes.
- Does not insert into `messages`.
- Does not queue `outbox_jobs`.
- Does not call MCP.

Idempotency:
- Current `message_drafts` schema has no unique campaign-responder idempotency column/constraint.
- This branch uses workspace/conversation-scoped read-before-insert and scans all pages of existing drafts for metadata `idempotencyKey`.
- Before high-concurrency production use, add a DB column/unique index.

## How to pilot safely

Recommended first pilot is manual/draft-only:

1. Choose a recent inbound message from a campaign conversation.
2. Resolve campaign context with `resolveCampaignResponderContextInSupabase`.
3. Call `runCampaignResponderDraftInSupabase` with a controlled executor that returns `ResponderOutputV1`.
4. Inspect the created `message_drafts` row in the inbox.
5. Operator accepts/rejects/edits the draft.
6. Feed review outcome into evals later.

Do not enable `auto_reply_mode = auto_send` for this responder.

## Data passed to LLM

Module 3 finalizer is model-agnostic. The executor receives only what the caller passes. The intended campaign-context payload includes:
- workspace id
- inbound message id/body/type/button
- contact summary
- conversation summary
- campaign id/name/slug/status
- campaign recipient id/status
- outbound campaign message summary
- template summary
- attribution evidence
- service-window/consent/needs-human flags

Before enabling with a real LLM executor, review PII policy and provider configuration.

## Deterministic safety gates

The finalizer blocks before executor call when:
- `context.consentOk === false`
- `context.needsHuman === true`
- caller-provided context workspace mismatches input workspace
- inbound id mismatch
- an idempotent draft already exists

The finalizer never auto-sends. It creates drafts only when output route allows it and replyDraft exists.

## Verification commands

Run from `/root/sb-campaign-responder`:

```bash
pnpm exec vitest run \
  packages/domain/src/agents/responder.test.ts \
  packages/database/src/adapters/campaign-responder-context.test.ts \
  packages/database/src/adapters/campaign-responder-drafts.test.ts

pnpm --filter @repo/domain typecheck
pnpm --filter @repo/database typecheck
pnpm lint
```

## Follow-up backlog

1. Add real DB idempotency:
   - `message_drafts.inbound_message_id`
   - `message_drafts.agent_execution_id`
   - `message_drafts.idempotency_key`
   - unique `(workspace_id, idempotency_key)`.

2. Add AI execution adapter in `packages/ai` without database dependency cycles.
   - Keep `@repo/database` from depending on `@repo/ai`.
   - Worker/app should compose database finalizer + AI executor.

3. Wire a disabled-by-default `campaign.responder.draft` outbox job.
   - Do not globally enqueue from webhooks until policy/rollout is explicit.

4. Extend draft review metadata/UI.
   - Show route, confidence, qualification fields, campaign attribution, and handoff reason.

5. Add eval harness.
   - Use accepted/rejected drafts as feedback.
   - Add policy evals: opt-out, needs-human, ambiguous campaign, closed window, unsupported request.

6. MCP gateway later.
   - Vault-backed connector secrets.
   - Tool registry/risk tiers.
   - Read-only pilot before write tools.

## Operator interpretation

A campaign responder draft is not “the bot replied.” It is a proposed operator reply with structured metadata. Operators remain the final sender until a later narrow auto-send phase is explicitly approved.
