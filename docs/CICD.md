# CI/CD Discipline

This platform follows `gb-travio-webhooks` style discipline, adapted to a multi-app monorepo with Mintlify docs and Supabase backends.

## Branch Flow

1. Open a pull request against `main`.
2. Let GitHub Actions run `CI/verify`.
3. Merge only after: all checks pass, at least one review approves, and docs (Mintlify pages + markdown) are updated for any behavior change.
4. Railway deploys `apps/api` and `apps/worker`; Vercel deploys `apps/app`, `apps/web`, `apps/docs`.
5. Confirm `buildVersion` advanced via `/ready` and that docs link to the new release.

## Checks to Run

- install
- lint
- docs lint
- typecheck
- unit tests
- build (all apps/packages)
- docs smoke (Mintlify site builds)

## Planned hardening checks

These are intended additions, but they are not yet part of the default repo contract:

- production container build (`apps/api`, `apps/worker`)
- migration validation (`supabase` schema)
- secret scan
- dependency review
- release note generation (for tagged releases)

## Releases

- Use semver for deliberate releases (`v*.*.*` tags).
- The release workflow verifies the tag matches `package.json`, reruns all checks, rebuilds containers, and creates a GitHub release with generated release notes.
- `buildVersion` remains the runtime identity exposed via `/ready`.

## Repository Settings

- Protect `main`.
- Require `CI/verify` and `Dependency Review` when supported.
- Block direct pushes.
- Use GitHub Environments (staging, production) with scoped secrets.
- Dependabot updates enablement for workflows and package ecosystems.

## Docs & Operational Notes

- Mintlify documentation is the canonical narrative; keep `apps/docs` pages wired to `docs/*.md`.
- Every change that touches runtime behavior must update at least one doc file (`docs/PLATFORM_ARCHITECTURE.md`, `docs/WEBHOOK_SPEC.md`, `docs/MIGRATION_PLAN.md`, etc.).
- Adversarial review findings belong in `docs/ADVERSARIAL_REVIEW_NOTES.md`.
