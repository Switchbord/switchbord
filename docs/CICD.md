# CI/CD Discipline

This platform follows `gb-travio-webhooks` style discipline, adapted to a multi-app monorepo with Mintlify docs and Supabase backends.

## Branch Flow

1. Open a pull request against `main`.
2. Let GitHub Actions run `CI/verify`.
3. Merge only after: all checks pass, at least one review approves, and docs (Mintlify pages + markdown) are updated for any behavior change.
4. Vercel deploys `apps/web`, `apps/app`, and `apps/api`; Railway deploys `apps/worker`; Supabase remains the data/auth/realtime control plane.
5. Confirm `buildVersion` advanced via `/ready` and that docs link to the new release.

## Checks to Run

- install
- lint
- docs lint
- docs hygiene (strict links, SEO metadata audit, spelling, markdown style)
- typecheck
- unit tests
- build (all apps/packages)
- docs smoke (Mintlify site builds)

## Planned hardening checks

These are intended additions, but they are not yet part of the default repo contract:

- production container build (`apps/api`, `apps/worker`)
- migration validation (`supabase` schema)
- enforce licensed gitleaks scanning by setting `GITLEAKS_LICENSE` repository secret (currently optional-gated to avoid hard-fail)
- enforce dependency review by setting repository variable `ENABLE_DEPENDENCY_REVIEW=true` after enabling required GitHub security features
- docs translation pipeline (locale sync + QA)
- release note generation (for tagged releases)

## Releases

- Use semver for deliberate releases (`v*.*.*` tags).
- Keep semver separate from runtime `buildVersion`.
- The release workflow verifies the tag matches `package.json`, reruns all checks, rebuilds containers where configured, and creates a GitHub release with generated release notes.
- `buildVersion` remains the runtime identity exposed via `/ready`.

## Versioning Policy

- `package.json` is the intentional release version, not a per-commit counter.
- `0.1.x` is the current pre-1.0 release line.
- patch bumps are for bug fixes, contract corrections, and release hygiene
- minor bumps are for significant feature slices or compatibility/runtime expansions
- major bumps should be reserved for deliberate contract breaks once the project is stable enough for 1.0 semantics

Preferred release flow:

1. open a normal pull request that updates `package.json`
2. merge to `main`
3. create a matching tag such as `v0.1.1`
4. let GitHub Actions create the release artifact and notes

Repository helpers:

- `pnpm release:tag`
- `pnpm release:tag:push`

## Repository Settings

- Protect `main`.
- Require `CI/verify` and `Dependency Review` when supported.
- Block direct pushes.
- Use GitHub Environments (staging, production) with scoped secrets.
- Dependabot updates should target the root pnpm workspace rather than per-app or per-package subdirectories.
- Dependabot is configured for weekly grouped updates across GitHub Actions, npm workspace dependencies, and Dockerfiles with scoped labels and conventional commit prefixes.
- `deleteBranchOnMerge` is enabled to keep merged hygiene branches from accumulating.

## Docs & Operational Notes

- Mintlify documentation is the canonical narrative; keep `apps/docs` pages wired to `docs/*.md`.
- Every change that touches runtime behavior must update at least one durable technical doc (`docs/PLATFORM_ARCHITECTURE.md`, `docs/WEBHOOK_SPEC.md`, `docs/INTERNAL_API_SPEC.md`, etc.).
- Execution follow-ups and hardening findings belong in `planning/linear/BACKLOG.yaml` and synced Linear issues, not in one-off planning notes under `docs/`.
