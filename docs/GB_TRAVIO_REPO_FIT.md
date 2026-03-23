# GB Travio Repo Fit

## Purpose

This memo captures the concrete repository conventions visible in `gb-travio-webhooks` and translates them into working rules for this monorepo.

The goal is not to copy the smaller service mechanically. The goal is to keep the same engineering posture while scaling into a larger `next-forge`-style workspace.

## What the reference repo optimizes for

`gb-travio-webhooks` is opinionated in a useful way:

- the repo has one explicit operational purpose
- the README explains the why, the runtime shape, the endpoints, and the auth model without filler
- health and readiness are treated as first-class operational surfaces
- CI is short, strict, and easy to understand
- releases are tag-driven and semver-disciplined
- deployment is GitHub-driven rather than laptop-driven
- tests stay near the runtime code and cover operational invariants
- infrastructure behavior is documented in-repo rather than left implicit

## Observable patterns worth preserving

### 1. README discipline

The reference README does not start with architecture diagrams or product language. It starts with:

- what the service is
- why it exists
- which endpoints exist
- which headers or inputs matter
- how auth works
- what gets stored
- how to run it locally

This repo should do the same for each critical surface:

- root README for platform purpose and app/package map
- docs for webhook contracts
- docs for runtime state and operator endpoints
- docs for migration and replay behavior

### 2. Operational endpoints are part of the product

The reference service treats `/health`, `/ready`, and internal status endpoints as core surfaces.

This repo should preserve that posture. Every runtime should expose or document:

- `/health`
- `/ready` where durable dependencies matter
- `/internal/runtime`
- `/internal/operations`
- replay or forensic endpoints where webhook ingestion is involved

### 3. Build identity matters

The Travio repo exposes both package version and build version at runtime.

This platform should keep the same distinction:

- semver for intentional releases
- immutable build identity for each deployment
- visible runtime surfaces that report both

### 4. CI is strict and unsurprising

The reference CI does a small number of high-value checks:

- install
- test
- typecheck
- build
- container build

For this monorepo, the equivalent should be:

- dependency install
- lint
- typecheck
- test
- app builds
- docs build
- Storybook build
- container or runtime build where applicable

The important part is not adding more YAML. The important part is that CI remains legible.

### 5. Release flow is explicit

The reference repo uses:

- protected `master`
- pull-request-based delivery
- optional dependency review
- release tags that must match `package.json`

This monorepo should keep the same release intent even if the branch strategy changes later:

- protected mainline branch
- required CI before merge
- dependency review where supported
- semver tags only for real releases
- no hidden local deploy path

### 6. Deployment is repository-led

`gb-travio-webhooks` is explicit that production deployment should come from GitHub into Railway, not from ad hoc local pushes.

This platform should follow the same rule:

- Vercel deploys from GitHub for frontend apps
- Railway deploys from GitHub for long-running runtimes if used
- Supabase changes land through migrations in-repo
- no undocumented local-only deploy flow

## How this monorepo should “fit in”

### Keep prose direct

Documentation should be written like the reference repo:

- direct sentences
- operational wording
- no marketing tone
- no unexplained abstractions

### Keep tests close to the code they defend

The reference repo keeps tests alongside runtime modules.

This repo should keep:

- app tests near app code
- worker tests near worker code
- control-plane tests near control-plane code
- package tests near the package code when behavior is non-trivial

### Prefer typed config over implicit env sprawl

The reference repo uses explicit runtime config parsing.

This repo should keep:

- per-app `env.ts`
- package-local config keys only where they truly belong
- defaults only for local development or mock mode
- no hidden env behavior

### Treat replay, forensics, and audit as product requirements

The reference repo stores rejected deliveries and provides internal feeds.

This platform should preserve the same mindset for:

- webhook events
- outbox jobs
- audit logs
- operator actions
- compatibility endpoint calls

### Keep compatibility layers boring

The reference repo normalizes incoming vendor payloads into an internal envelope.

This platform should do the same:

- compatibility endpoint at the edge
- normalized internal commands/events behind it
- durable storage of both raw and normalized views where needed

## Concrete instructions for future PRs

Every feature PR should include:

- a narrow scope with one main operational concern
- updated docs if a public or internal surface changes
- tests for the main success path and at least one failure path
- explicit notes if mock behavior still stands in for durable behavior
- clear runtime consequences if env vars or deployment config changed

Every new runtime surface should document:

- endpoint path
- auth requirement
- request contract
- response contract
- failure modes
- replay or retry posture

Every deployment-affecting PR should confirm:

- CI still covers the new surface
- release behavior is unchanged or intentionally updated
- docs reflect the new runtime expectation

## Recommended CI/CD carryover

The following should be treated as baseline, not optional:

- required CI checks on pull requests
- dependency review workflow gated by repository capability
- branch protection
- tag-based release workflow
- build-version reporting at runtime
- deploy-from-GitHub only

## Anti-patterns relative to the reference repo

These would be a regression from the current GB style:

- undocumented internal endpoints
- env vars added without typed parsing
- feature work merged without tests
- release tags that do not match declared versioning
- CI that becomes too opaque to audit quickly
- operator workflows that exist only in UI and not in docs or API contracts

## Practical conclusion

To fit with `gb-travio-webhooks`, this repo should feel like operational infrastructure first and product surface second.

That means:

- explicit contracts
- explicit runtime status
- explicit release flow
- explicit docs
- typed code
- small, reviewable PRs

The current monorepo can be much larger than `gb-travio-webhooks` and still fit culturally if it keeps that level of clarity.
