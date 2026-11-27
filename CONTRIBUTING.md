# Contributing to Switchbord

Thanks for your interest in contributing to Switchbord.

This repository is an internal-first, open-source-ready WhatsApp control plane. We welcome improvements that make the platform clearer, safer, easier to operate, and easier to contribute to.

## Start here

Read these in order before opening a PR:

1. `README.md`
2. `apps/docs/contributing.mdx`
3. `apps/docs/contributing/architecture.mdx`
4. `apps/docs/contributing/workflow.mdx`
5. `apps/docs/contributing/issue-pr-etiquette.mdx`
6. `apps/docs/contributing/release-process.mdx`
7. `apps/docs/environment.mdx`

If you prefer the published docs experience, start with the Mintlify docs in `apps/docs/`.

## Ground rules

- Keep pull requests small and reviewable.
- Update docs for any contract, runtime, or workflow change.
- Include explicit verification notes.
- Include rollout or rollback notes when runtime behavior changes.
- Do not rely on undocumented local-only deploy steps.
- Treat auditability, replay, and operational clarity as product requirements, not nice-to-haves.

## Local development

Basic setup:

```bash
pnpm install
cp apps/app/.env.example apps/app/.env.local
cp apps/api/.env.example apps/api/.env.local
cp apps/web/.env.example apps/web/.env.local
pnpm lint
pnpm docs:lint
pnpm typecheck
pnpm test
```

If you are working on queue or worker behavior, also configure:

- `apps/worker/.env.example`

## Verification contract

Before asking for review, run the strongest relevant checks you can for your change.

Default repository contract:

```bash
pnpm lint
pnpm docs:lint
pnpm typecheck
pnpm test
pnpm build
```

In GitHub Actions, the normal and production-shaped test suites run in parallel on separate runners. The normal job also runs lint, docs checks, typecheck, and the repository build. The production-shaped job runs with synthetic settings and disables Turbo's test cache. Each job has a 45-minute timeout. The `verify` check passes only when both jobs succeed; a failure, cancellation, or skipped job is not a pass.

If your change only affects one surface, include the scoped command you used as well.

## Pull requests

Every feature PR should include:

- typed code
- tests for the primary path and at least one failure path where appropriate
- docs for new or changed runtime surfaces
- explicit notes where mock behavior still stands in for durable persistence

## Architecture note

Current alpha hosting assumptions:

- `apps/web`, `apps/app`, `apps/api`: Vercel
- `apps/worker`: Railway
- Postgres/Auth/Realtime/Storage: Supabase

`apps/api` is the canonical ingress owner. `apps/control-plane` was removed (2026-04-09).

## Security

Please do not report security vulnerabilities in public issues. See `SECURITY.md`.

## Code of conduct

By participating in this project, you agree to follow `CODE_OF_CONDUCT.md`.
