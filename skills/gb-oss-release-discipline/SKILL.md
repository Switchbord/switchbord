---
name: gb-oss-release-discipline
description: Use when preparing releases, version bumps, contributor workflow updates, or OSS-facing repo hygiene changes for GB repositories.
---

# GB OSS Release Discipline

Use this skill when the task touches versioning, release tags, contributor docs, or repository hygiene.

## Core rules

- semver tags are deliberate releases
- `package.json` must match the release tag
- `buildVersion` is deployment identity, not release identity
- docs must describe current behavior, not target state
- PRs should explain verification plus rollout or rollback implications
- after pushing release-affecting or workflow-affecting changes, check the latest GitHub Actions runs with `gh`; if a run failed, summarize the failing job or step and propose the next fix

## Release helpers

```bash
pnpm release:tag
pnpm release:tag:push
```

## Preferred CI check

Use `gh` when available:

```bash
gh run list --limit 5
gh run view <run-id> --log-failed
```

If a run is still in progress, say that explicitly.
If a run failed, report the failing job or step and propose the next remediation instead of just noting that CI is red.

## Before tagging

1. ensure the worktree is clean
2. ensure `pnpm check` passes
3. ensure `package.json` reflects the intended release
4. ensure docs and changelog are coherent enough for public readers
5. after push or tag, inspect the corresponding GitHub Actions run status

## Current policy

- `0.0.x` for early intentional releases
- patch for fixes and hygiene
- minor for meaningful feature slices or compatibility/runtime expansion

## Structural consistency checks

Before calling work release-ready:

1. confirm contributor docs, repo docs, and local skills describe the implemented repo shape truthfully
2. confirm any new app or package follows the repo's next-forge-aligned structure rules
3. confirm env changes updated typed parsing and `.env.example` files
4. confirm reusable shared UI changes have Storybook coverage
5. confirm new docs pages are wired into Mintlify navigation
6. confirm scaffold-only or mock-backed behavior is described as scaffold-only or mock-backed
7. run `pnpm boundaries` when app or package boundaries changed

## Read next

- `apps/docs/contributing/versioning.mdx`
- `apps/docs/contributing/release-process.mdx`
- `docs/CICD.md`
