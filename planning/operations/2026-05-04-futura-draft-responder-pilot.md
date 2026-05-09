# Futura Draft Responder Pilot — Operator Runbook

Date: 2026-05-04
Linear: BORD-567
Branch: feat/bord-567-futura-draft-runner
Related: BORD-564, BORD-565, BORD-566, BORD-450

---

## Purpose

Run a controlled, manual pilot of the Futura campaign auto-responder.

The runner samples recent inbound replies to a specific campaign and runs
each through the full classification -> LLM execution -> draft creation
pipeline. All output lands in `message_drafts` as pending rows — no
outbound messages are sent automatically.

Operators review each draft in the inbox and accept, edit, or reject it.

---

## Prerequisites

### Environment variables

```
NEXT_PUBLIC_SUPABASE_URL=https://<project>.supabase.co
SUPABASE_SERVICE_ROLE_KEY=<service-role-key>
```

For live runs, also one of:

```
ANTHROPIC_API_KEY=<key>      # for --model-provider anthropic (default)
OPENAI_API_KEY=<key>         # for --model-provider openai
OPENROUTER_API_KEY=<key>     # for --model-provider openrouter
```

Set these in your shell or in `.env.local` at the repo root. The script
loads `.env.local` automatically if the Supabase env vars are not already
present in the environment.

### Node.js and tsx

Node 20+ is required. The script is ESM (.mjs) and uses top-level await.

The workspace packages (`@repo/database`, `@repo/domain`, `@repo/ai`) are
TypeScript source. The script registers the `tsx` ESM loader at runtime
(picked up from root `node_modules/tsx`). If tsx is not available at root,
run the script via:

```bash
npx tsx scripts/run-futura-campaign-responder-pilot.mjs [options]
```

### Required IDs

You need two UUIDs before running:

- `--workspace-id`: the workspace that owns the campaign
- `--campaign-id`: the Futura campaign whose inbound replies to process

For live runs you also need:

- `--agent-id`: the agent UUID associated with this responder

Retrieve these from the Supabase dashboard or from:

```sql
-- Find workspace and campaign IDs
select id, name, workspace_id, status
from campaigns
where name ilike '%futura%'
order by created_at desc
limit 10;

-- Find agent ID
select id, name, workspace_id
from agents
where workspace_id = '<workspace-id>'
limit 20;
```

---

## Step-by-step: pilot procedure

### Step 1 — Dry run first (always)

```bash
node scripts/run-futura-campaign-responder-pilot.mjs \
  --workspace-id <workspace-uuid> \
  --campaign-id  <campaign-uuid> \
  --since 2026-04-15T00:00:00Z \
  --limit 20
```

Dry-run is the default. No DB writes occur. Review the output:

- How many messages were sampled?
- How many excluded (needs_human, unsubscribed, not_opted_in)?
- How many context-skipped (attributed to a different campaign)?
- What classifier routes were predicted (dry-run shows classifier output)?
- Are the counts reasonable for the campaign size?

If the numbers look wrong, stop and investigate before proceeding.

### Step 2 — Review dry-run output

Check each logged line:

```
[DRY-RUN] msg=<uuid> kind=campaign classifier.resolved=true
  classifier.route=draft_reply classifier.intent=high_intent_ideas
```

Verify:
- `kind=campaign` (not `unsolicited` or `ambiguous`) for most messages
- `classifier.route` matches your expectations for the campaign content
- No unexpected `opt_out` spikes

### Step 3 — Live run (creates drafts)

Once dry-run looks correct:

```bash
node scripts/run-futura-campaign-responder-pilot.mjs \
  --workspace-id <workspace-uuid> \
  --campaign-id  <campaign-uuid> \
  --agent-id     <agent-uuid> \
  --since 2026-04-15T00:00:00Z \
  --limit 10 \
  --live
```

The script will:

1. Print a warning banner and pause 3 seconds (Ctrl-C to abort).
2. Process up to 10 eligible messages.
3. For each: classify -> call LLM executor -> write message_drafts row.
4. Print an audit summary.
5. Verify the outbound messages count did not change (invariant check).

Start with a small limit (10) for the first live run. Inspect results
before running a larger batch.

### Step 4 — Verify results in the database

```sql
-- Count drafts created by this run (by agent version)
select
  status,
  (metadata->>'route') as route,
  (metadata->>'agentVersion') as agent_version,
  count(*)
from message_drafts
where workspace_id = '<workspace-uuid>'
  and source = 'ai_agent'
  and (metadata->>'agentVersion') = 'futura-pilot:v1'
  and proposed_at >= '2026-05-04T00:00:00Z'
group by status, route, agent_version
order by count desc;

-- Inspect individual drafts
select
  id,
  conversation_id,
  status,
  content,
  (metadata->>'route') as route,
  (metadata->>'intent') as intent,
  (metadata->>'confidence')::float as confidence,
  (metadata->>'campaignId') as campaign_id,
  proposed_at
from message_drafts
where workspace_id = '<workspace-uuid>'
  and source = 'ai_agent'
  and (metadata->>'agentVersion') = 'futura-pilot:v1'
order by proposed_at desc
limit 50;

-- Verify no outbound messages were created (safety invariant)
select count(*) as outbound_after
from messages
where workspace_id = '<workspace-uuid>'
  and direction = 'outbound'
  and created_at >= '2026-05-04T17:00:00Z';  -- use the run start time
```

### Step 5 — Operator review

In the Switchbord inbox, open each conversation that has a pending AI draft.
For each draft:

- Read the draft content and the original inbound message.
- If the draft is correct: Accept (sends the message to the customer).
- If the draft needs edits: Edit then Accept.
- If the draft should not be sent: Reject (provide a reason for evals).

Accepted drafts queue an outbound via the normal outbox path.
Rejected drafts feed back into the evaluation dataset.

---

## Safety invariants

1. Outbound message count must not change during the run.
   The script asserts this automatically. If the invariant fails, it
   exits with code 2 and prints a warning. Investigate immediately.

2. Only `message_drafts` rows with `status=pending` are created.
   No `outbox_jobs` with type `message.dispatch` are queued.

3. Every DB query is scoped to `workspace_id`. Cross-workspace contamination
   is structurally impossible.

4. Conversations with `needs_human=true` are excluded before the LLM is
   called. The finalizer also enforces this as a hard block.

5. Contacts with `subscriber_status=unsubscribed` or
   `consent_state != 'opted_in'` are excluded. The finalizer also enforces
   consent as a hard block.

6. Duplicate idempotency: rerunning the same command against the same
   messages produces `duplicate_skipped` for already-drafted messages.
   No second draft row is inserted.

7. The responder is not globally scheduled or enabled. It only runs when
   this script is invoked manually by an operator.

---

## How to stop if something goes wrong

### During the run

Ctrl-C at any point. The script is not transactional end-to-end, so some
drafts may already be written. Check the DB:

```sql
select id, conversation_id, status, proposed_at
from message_drafts
where workspace_id = '<workspace-uuid>'
  and source = 'ai_agent'
  and (metadata->>'agentVersion') = 'futura-pilot:v1'
  and proposed_at >= now() - interval '10 minutes'
order by proposed_at desc;
```

Reject any drafts you do not want sent. They will stay pending until an
operator takes action.

### If the invariant fires (outbound_created != 0)

Stop immediately. Do not run again. Investigate which code path inserted
into `messages`. Check:

1. `outbox_jobs` table for any `message.dispatch` rows created in the run window.
2. The `runCampaignResponderDraftInSupabase` implementation — it must never
   insert into `messages`.
3. Any background workers that may have picked up a pending draft and
   auto-sent it (check if auto-send is enabled in agent config).

Coordinate with the engineering team before re-enabling.

---

## Tuning guidance

| Flag              | Recommended first run | Notes                                 |
|-------------------|-----------------------|---------------------------------------|
| --limit           | 10                    | Increase to 50 after first successful run |
| --since           | 30 days ago           | Narrow window avoids stale context    |
| --model-id        | claude-3-5-haiku-20241022 | Faster/cheaper for pilot; upgrade later |
| --agent-version   | futura-pilot:v1       | Change to signal new eval cohort      |

---

## Relevant files

| Path                                                          | Purpose                           |
|---------------------------------------------------------------|-----------------------------------|
| scripts/run-futura-campaign-responder-pilot.mjs               | This runner script                |
| packages/domain/src/agents/futura-responder-classifier.ts     | Deterministic reply classifier    |
| packages/ai/src/campaign-responder/futura-executor.ts         | LLM execution layer               |
| packages/database/src/adapters/campaign-responder-drafts.ts   | Draft finalizer (DB writes)       |
| packages/database/src/adapters/campaign-responder-context.ts  | Campaign attribution resolver     |
| planning/operations/2026-05-01-futura-draft-responder-runbook.md | Prior runbook (BORD-564 wedge) |
