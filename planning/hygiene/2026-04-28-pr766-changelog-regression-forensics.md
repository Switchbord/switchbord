# PR #766 changelog/nav regression forensics

Date: 2026-04-28

## Question

What happened to the PR that moved GitHub and Changelog under Docs in `/web`, and corrected the changelog to follow actual commit/merge dates rather than fabricated historical dates?

## Finding

PR #766 existed and is recoverable:

- PR: https://github.com/GBVAI/switchbord/pull/766
- Title: `feat: refactor docs nav and fix changelog dates`
- Branch: `feat/web-docs-nav-changelog-fix`
- Head SHA: `8bffc5b15b930566f8583f2b18f37989edb78dd0`
- State: closed, not merged
- Closed by: `mlenarciak`
- Closed at: 2026-04-28 09:49 UTC
- Branch was deleted when closed.

The exact commit is still fetchable via GitHub's PR ref:

```bash
git fetch origin pull/766/head:refs/heads/recovery/pr-766-docs-nav-changelog
```

Evidence that it did not land on `main`:

```bash
git merge-base --is-ancestor 8bffc5b15b930566f8583f2b18f37989edb78dd0 origin/main; echo $?
# => 1

git cherry origin/main recovery/pr-766-docs-nav-changelog
# => + 8bffc5b15b930566f8583f2b18f37989edb78dd0
```

## What #766 changed

Files:

- `CHANGELOG.md`
- `apps/web/components/landing-nav.tsx`

Intended behavior:

- Group `Documentation`, `API Reference`, `Changelog`, and `GitHub` inside a `Docs` dropdown in the web landing nav.
- Replace the overlong / partly inconsistent root `CHANGELOG.md` with a shorter version aligned to actual git history and true dates.

The PR body explicitly says it reconciled `CHANGELOG.md` with actual `git log` history and fixed inaccurate dates.

## Why it was closed

CI failed, then the PR was closed instead of fixed/replaced.

The failing `verify` job was not caused by the changelog logic itself. The logs show mostly hygiene issues:

- `apps/web/components/landing-nav.tsx`: Biome import ordering (`assist/source/organizeImports`).
- Existing repo-wide Biome issues in unrelated files, e.g. `packages/database/src/adapters/webhook.ts` optional-chain warnings/errors and `scripts/backfill-inbound-media.mjs` unused import.
- `dependency-review` also failed due to the known GHAS/dependency-review configuration noise.
- Vercel `switchbord-web` preview errored, likely downstream of the same branch/verify/build issues and should have been inspected rather than closing the PR.

## Is the concrete changelog recoverable?

Yes.

Recoverable sources:

1. PR #766 head commit: `8bffc5b15b930566f8583f2b18f37989edb78dd0`.
2. The fetched recovery branch: `recovery/pr-766-docs-nav-changelog`.
3. GitHub PR diff remains available.

The root `CHANGELOG.md` correction is directly recoverable by cherry-picking #766 into a fresh branch and resolving any current conflicts.

The public web MDX changelog dates are a separate issue. Current `apps/web/content/changelog/*.mdx` still contain fabricated historical dates from PR #416:

- v0.8.0: `2026-01-15`
- v0.9.0: `2026-02-03`
- v0.10.0: `2026-02-28`
- v0.11.0: `2026-03-20`

Those files were created by PR #416 on 2026-04-17 and the dates do not match the actual repo commit/merge dates. #766 fixed the root `CHANGELOG.md`, not these MDX frontmatter dates. A follow-up recovery PR should update the web MDX dates too.

## Prevention added

The Hermes skill `switchbord-repo-hygiene-autonomous-playbook` was patched with two new guardrails:

1. **Regression recovery before rebuilding** — always search/fetch closed PR heads and determine if the commit landed before rebuilding from memory.
2. **Changelog and public-doc factuality gate** — every changelog date must be backed by `git log` / `gh pr view` evidence; unmerged factual-correction PRs must not be closed without merging, replacing, or preserving a recovery branch.

## Recommended next implementation

Create a fresh PR from `origin/main` that cherry-picks `8bffc5b`, then patch conflicts/current CI failures. Scope should include:

1. Re-land the `/web` nav dropdown from #766.
2. Re-land the root `CHANGELOG.md` factual rewrite from #766.
3. Correct `apps/web/content/changelog/*.mdx` frontmatter dates to actual commit/merge dates, or explicitly mark them as release-bucket dates with evidence.
4. Add a lightweight changelog factuality script/check if practical.

Do not manually rewrite the lost work from memory; start from the recovered commit.
