# GitHub PR fallback helper (BORD-624)

`gh pr create`, `gh pr merge`, and `gh pr checks` can fail in this repository with:

```text
GraphQL: Could not resolve to a Repository with the name 'GBVAI/switchbord'. (repository)
```

Git push can still work because the git remote authenticates with an HTTPS token, while these `gh` commands resolve the repository through GitHub GraphQL. BORD-624 tracks that repo-resolution failure. Until the underlying `gh` authentication or GraphQL visibility issue is fixed, use the repo-local REST fallback helper:

```bash
node scripts/github-pr-fallback.mjs <command> [options]
```

The helper intentionally defaults to `Switchbord/switchbord`. It reads the token embedded in the local `origin` remote URL only in memory, uses it for `https://api.github.com/repos/Switchbord/switchbord/...` REST calls, redacts token material from output, and never writes the token.

## Diagnose

Run this first when `gh` cannot resolve the repo:

```bash
node scripts/github-pr-fallback.mjs diagnose
```

To avoid network calls and only check local parsing / tool availability:

```bash
node scripts/github-pr-fallback.mjs diagnose --no-network
```

## Create a PR

The helper tries `gh pr create --repo Switchbord/switchbord` first. If `gh` fails, it falls back to REST:

```bash
node scripts/github-pr-fallback.mjs pr-create \
  --title "fix: handle GitHub PR fallback" \
  --head fix/bord-624-gh-fallback \
  --base main \
  --body "BORD-624"
```

Useful options:

- `--draft` creates a draft PR.
- `--body-file <path>` reads the PR body from a file.
- `--rest-only` skips the `gh` attempt and uses REST immediately.

## Check a PR

The helper tries `gh pr checks` first. If `gh` fails, it fetches the PR head SHA via REST and lists check-runs plus commit statuses:

```bash
node scripts/github-pr-fallback.mjs pr-checks 1142
```

REST fallback exit codes:

- `0`: all reported checks/statuses are successful, skipped, or neutral, or no checks were reported.
- `1`: at least one check/status failed.
- `2`: at least one check/status is pending or in progress.

## Merge a PR

Merging is conservative: an explicit numeric PR number is required, and squash merge is the default.

```bash
node scripts/github-pr-fallback.mjs pr-merge 1142 --delete-branch
```

Equivalent explicit form:

```bash
node scripts/github-pr-fallback.mjs pr-merge 1142 --merge-method squash --delete-branch
```

Useful options:

- `--merge-method squash|merge|rebase` selects the GitHub merge method; default is `squash`.
- `--sha <expected-head-sha>` asks GitHub to merge only if the PR head SHA still matches.
- `--commit-title <title>` and `--commit-message <text>` customize the merge commit/squash message.
- `--rest-only` skips the `gh` attempt and uses REST immediately.

When `--delete-branch` is used, the helper deletes only same-repository PR head branches after GitHub reports the merge succeeded. It skips deletion for forked PRs.

## Notes

A previous direct-to-main workaround was documented during the website widget channel work. Prefer this helper instead: it preserves PR review/CI workflows and uses GitHub REST only for the failing PR operation.
