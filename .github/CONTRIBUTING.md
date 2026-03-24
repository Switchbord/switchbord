# Contributing

This repository is maintained as operational infrastructure first and product surface second.

Contributions are welcome, but the bar is intentionally high:

- keep changes narrow
- keep docs truthful
- keep contracts explicit
- keep runtime behavior auditable

## Start here

Read these in order before opening a pull request:

1. `README.md`
2. `apps/docs/contributing.mdx`
3. `apps/docs/contributing/workflow.mdx`
4. `apps/docs/contributing/versioning.mdx`
5. `docs/CICD.md`
6. `apps/docs/operations/repo-fit.mdx`

## Default contribution flow

1. Open or confirm an issue if the change affects behavior, architecture, docs policy, or contributor workflow.
2. Create a focused branch or worktree.
3. Implement one coherent change set.
4. Update tests and docs alongside the code.
5. Run the local verification contract.
6. Open a pull request with rollout and risk notes where relevant.

## Local verification contract

```bash
pnpm lint
pnpm docs:lint
pnpm typecheck
pnpm test
pnpm build
```

## Pull request expectations

Every pull request should state:

- what changed
- why it changed
- which surfaces are affected
- how it was verified
- which docs were updated
- rollout, replay, or rollback implications when applicable

Good pull requests stay small enough that a reviewer can understand them without reconstructing the whole repo.

## Documentation rules

- If you change behavior, update docs in the same pull request.
- If you change a runtime or compatibility contract, update both Mintlify docs and the relevant `docs/*.md` operational note.
- Do not document target-state behavior as if it already exists.

## Versioning and release posture

- Semver tags are for deliberate releases, not routine commits.
- `package.json` must match any release tag.
- Runtime build identity is tracked separately through `buildVersion`.

## Security

Do not file public issues for security vulnerabilities. Follow `.github/SECURITY.md`.

## Code of conduct

By participating, you agree to the repository code of conduct.
