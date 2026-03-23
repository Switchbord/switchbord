## Summary

Describe the change in 2-5 sentences.

## Problem

What problem, risk, or missing capability does this PR address?

## Scope

List the main surfaces touched:

- app / api / control-plane / worker / docs / shared package
- runtime contract changes
- compatibility or webhook changes

## Verification

List the commands you ran and any targeted checks.

```bash
pnpm lint
pnpm docs:lint
pnpm typecheck
pnpm test
pnpm build
```

## Docs

Which docs changed, and what contract or workflow do they now describe?

## Rollout and rollback

- rollout impact:
- rollback path:
- replay / migration concerns:

## Risks

Call out any known gaps, mock behavior, or follow-up work.

## Checklist

- [ ] The PR is one coherent change set.
- [ ] I updated docs for any changed behavior or workflow.
- [ ] I added or updated tests for the main affected path.
- [ ] I called out rollout or rollback implications when relevant.
- [ ] I did not document target-state behavior as if it already exists.
