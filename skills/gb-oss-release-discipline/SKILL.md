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

## Release helpers

```bash
pnpm release:tag
pnpm release:tag:push
```

## Before tagging

1. ensure the worktree is clean
2. ensure `pnpm check` passes
3. ensure `package.json` reflects the intended release
4. ensure docs and changelog are coherent enough for public readers

## Current policy

- `0.0.x` for early intentional releases
- patch for fixes and hygiene
- minor for meaningful feature slices or compatibility/runtime expansion

## Read next

- `apps/docs/contributing/versioning.mdx`
- `apps/docs/contributing/release-process.mdx`
- `docs/CICD.md`
