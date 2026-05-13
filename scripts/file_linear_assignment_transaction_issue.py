#!/usr/bin/env python3
"""Create a Linear ticket for transactional inbox assignment persistence follow-up.

Usage:
  LINEAR_API_KEY=... python3 scripts/file_linear_assignment_transaction_issue.py

This script is intentionally self-contained because the current Hermes terminal
may not have egress to api.linear.app. It creates one BORD issue with full context.
"""

from __future__ import annotations

import json
import os
import sys
import time
import urllib.error
import urllib.request

API_URL = "https://api.linear.app/graphql"
TEAM_KEY = "BORD"
BACKLOG_STATE_ID = "2d933b4f-5933-4aaa-bb27-04e2dd32d11c"

TITLE = "Make inbox assignment persistence transactional"
DESCRIPTION = r"""
## Context

PR #1261 shipped the fast/snappy `/inbox` assignee dropdown and explicit `remove_assignee` intent. It preserves additive multi-assignee semantics while maintaining the legacy `conversations.assignee_user_id` compatibility column.

Current code paths:
- UI: `apps/app/components/conversation-assign.tsx`
- API: `apps/app/app/api/conversations/[conversationId]/assign/route.ts`
- DB adapter: `packages/database/src/adapters/conversation-routing.ts`
- Exports: `packages/database/src/impl.ts`, `packages/database/src/index.ts`
- Tests: `apps/app/components/conversation-assign.test.tsx`, `apps/app/app/api/conversations/[conversationId]/assign/route.test.ts`, `packages/database/src/adapters/conversation-routing.test.ts`

The current adapter writes are deliberately compatible with the existing pattern, but they are not transactional:
- `assignConversation()` validates membership, updates `conversations.assignee_user_id`, then upserts `conversation_assignees`.
- `unassignConversation()` clears `conversations.assignee_user_id`, then deletes additive rows.
- `removeConversationAssignee()` reads the conversation, deletes one additive row, reads remaining additive rows, then may update the legacy column.
- `autoAssignConversationIfUnassigned()` updates the legacy column first, then upserts the additive row.

This means partial DB/network failures can temporarily diverge the legacy column and additive table. The UI and API now behave correctly from the user's perspective, but the data layer should eventually make the assignment mutation atomic.

## Goal

Move assignment persistence to an atomic database operation so `conversations.assignee_user_id` and `conversation_assignees` never diverge after assign/unassign/remove-assignee/auto-assign mutations.

## Proposed implementation path

1. Add Supabase SQL RPC(s) under `supabase/migrations` for assignment mutations, or a single RPC with an `intent` enum/text parameter:
   - `assign`
   - `unassign`
   - `remove_assignee`
   - optionally `auto_assign_if_unassigned`
2. The RPC must run all relevant operations in one transaction and preserve current behavior:
   - workspace-scoped conversation lookup (`workspace_id` + `conversation_id`)
   - workspace membership validation for target operator
   - additive multi-assignee table writes
   - legacy `conversations.assignee_user_id` compatibility update
   - when removing the legacy assignee, choose the latest remaining assignee by `assigned_at desc`, or clear legacy column if none remain
3. Update `packages/database/src/adapters/conversation-routing.ts` to call RPC(s) instead of performing multi-step writes client-side.
4. Keep existing public TypeScript function names stable unless there is a compelling reason to change:
   - `assignConversation`
   - `unassignConversation`
   - `removeConversationAssignee`
   - `autoAssignConversationIfUnassigned`
5. Add/extend tests:
   - membership rejection is atomic (no writes)
   - missing conversation is atomic (no writes)
   - assign writes both sources
   - unassign clears both sources
   - remove-assignee preserves other assignees and updates legacy column deterministically
   - remove last assignee clears legacy column
   - auto-assign race semantics preserved (`WHERE assignee_user_id IS NULL` behavior)

## Security / tenant scoping requirements

- Every mutation must be scoped by `workspace_id`.
- Do not trust browser-provided workspace IDs; API route must continue using authenticated operator workspace access.
- Target operator must be a member of the same workspace before any write.
- RPC must not allow cross-workspace conversation or operator mutation.
- If using SECURITY DEFINER, set safe `search_path` and explicit grants.
- RLS/grant behavior must be reviewed with `switchbord-security-precommit` and `multi-tenant-workspace-scoping` skills.

## Verification checklist

- `pnpm --filter database exec vitest run src/adapters/conversation-routing.test.ts`
- `pnpm --filter app exec vitest run app/api/conversations/[conversationId]/assign/route.test.ts`
- `pnpm --filter app exec vitest run components/conversation-assign.test.tsx`
- `pnpm --filter app typecheck`
- `pnpm release:hygiene` if the PR includes a version bump
- Supabase migration should be applied/tested in the intended environment before production reliance.

## Non-goals

- Do not change additive multi-assignee product semantics.
- Do not remove `conversations.assignee_user_id` yet; it is a legacy compatibility column for existing call sites.
- Do not block the snappy optimistic UI on the transactional refactor.
"""


def graphql(token: str, query: str, variables: dict | None = None) -> dict:
    payload = json.dumps({"query": query, "variables": variables or {}}).encode()
    headers = {
        "Authorization": token,
        "Content-Type": "application/json",
    }
    last_error: Exception | None = None
    for attempt in range(3):
        req = urllib.request.Request(API_URL, data=payload, headers=headers, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=30) as response:
                data = json.loads(response.read().decode())
                if data.get("errors"):
                    raise RuntimeError(json.dumps(data["errors"], indent=2))
                return data
        except (urllib.error.URLError, urllib.error.HTTPError, RuntimeError) as exc:
            last_error = exc
            if attempt < 2:
                time.sleep(2 * (attempt + 1))
                continue
            raise
    raise RuntimeError(last_error)


def main() -> int:
    token = os.environ.get("LINEAR_API_KEY") or os.environ.get("LINEAR_KEY")
    if not token:
        print("Set LINEAR_API_KEY or LINEAR_KEY", file=sys.stderr)
        return 2

    teams = graphql(token, "query { teams { nodes { id key name } } }")
    team = next((t for t in teams["data"]["teams"]["nodes"] if t["key"] == TEAM_KEY), None)
    if not team:
        print(f"Team {TEAM_KEY} not found", file=sys.stderr)
        return 3

    mutation = """
    mutation($input: IssueCreateInput!) {
      issueCreate(input: $input) {
        success
        issue { id identifier title url }
      }
    }
    """
    variables = {
        "input": {
            "teamId": team["id"],
            "title": TITLE,
            "description": DESCRIPTION,
            "priority": 3,
            "stateId": BACKLOG_STATE_ID,
        }
    }
    created = graphql(token, mutation, variables)
    issue = created["data"]["issueCreate"]["issue"]
    print(json.dumps(issue, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
