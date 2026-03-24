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

## next-forge Boundary Split

When choosing worktree scope in `gb-fu-charles`, split by app or package boundary first.

Preferred split:

- one worktree for `apps/app` UI and directly supporting shared UI
- one worktree for `apps/api` ingress or API contracts
- one worktree for `apps/worker` or `apps/control-plane`
- one worktree for `supabase/` schema or durable data work
- one worktree for docs, process, or skills only

If a change crosses multiple boundaries, center the PR on the shared package or contract that actually owns the behavior.

Before handoff on structural work, run:

```bash
pnpm boundaries
```

## Repository fit

This follows the `gb-travio-webhooks` posture:

- small PRs
- explicit release flow
- repository-led deployment
- clean operational history

## Read next

- `apps/docs/contributing/worktrees.mdx`
- `apps/docs/operations/repo-fit.mdx`
