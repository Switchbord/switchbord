---
name: gb-worktree-feature-flow
description: Use when working in GB repositories that need clean parallel feature branches, subagent isolation, or reviewable slices via git worktrees.
---

# GB Worktree Feature Flow

Use this skill when a task should be isolated from the main checkout.

## When to use it

- a feature will span multiple commits
- multiple agents or contributors need parallel branches
- docs, release, and runtime work should not share one dirty tree
- you need a cleaner review boundary than a stacked branch in one checkout

## Default command

From the repo root:

```bash
pnpm worktree:new <branch-name>
```

Examples:

```bash
pnpm worktree:new feat/webhook-durability
pnpm worktree:new docs/contributor-workflow
pnpm worktree:new fix/runtime-versioning --base main
```

## Rules

- one worktree per coherent concern
- one branch per worktree
- do not mix unrelated dependency churn into a feature worktree
- do not revert another worktree's branch history to resolve local confusion

## Repository fit

This follows the `gb-travio-webhooks` posture:

- small PRs
- explicit release flow
- repository-led deployment
- clean operational history

## Read next

- `apps/docs/contributing/worktrees.mdx`
- `docs/GB_TRAVIO_REPO_FIT.md`
