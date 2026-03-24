# Linear Operating Model

## Goal

Use Linear as the active execution surface for this product without letting Linear become a second source of truth that drifts from the repository.

## Recommended Linear structure

### Team

Use one primary team for the product execution surface unless real team autonomy becomes necessary later.

Suggested team:

- `Platform`

This avoids splitting issues across multiple team backlogs before the product itself is stable.

### Initiative layer

Use Initiatives for the long-running strategic streams that span multiple projects.

Suggested initiatives:

1. Control plane and durable runtime
2. Inbox and operator workflows
3. Compatibility and migration
4. Customization and audience model
5. Journeys, builder, and automation
6. Operations, security, and OSS readiness

### Project layer

Use Projects for concrete outcome-oriented slices that can complete.
Do not add a redundant umbrella project unless Linear starts needing a workspace-level status object that initiatives cannot express cleanly.

A project should answer:

- what outcome is being delivered
- what success means
- what is out of scope
- how status will be updated

Projects should not be used as generic buckets like "backend" or "frontend".

### Milestone layer

Use project milestones for outcome checkpoints, not calendar theater.

Suggested milestone shape:

- Durable ingress live in staging
- Compatibility slice durable
- Operator inbox beta
- One real template send path
- Custom attributes and segments
- Journey builder alpha
- Cutover-ready beta

### Issue layer

Use issues for reviewable implementation slices.

An issue should usually map to:

- one coherent PR or
- one small bundle of tightly related PRs

## Workflow

Recommended status categories:

1. `Triage`
2. `Backlog`
3. `Planned`
4. `In Progress`
5. `In Review`
6. `Blocked`
7. `Done`

Rules:

- new work starts in `Triage`
- accepted work moves to `Backlog`
- only work ready for the next cycle or current focus moves to `Planned`
- `Blocked` is explicit
- hardening and adversarial-review work stays in the same workflow as feature work

## Cycles

Use cycles only for near-term execution, not for the entire roadmap.

Recommended rule:

- keep strategic sequencing in Initiatives and Projects
- pull only the next smallest complete slices into cycles

Do not stuff the whole roadmap into active cycles.

## Labels

Use labels for orthogonal slicing, not as a replacement for projects.

### Type labels

- `feature`
- `bug`
- `spike`
- `hardening`
- `docs`
- `migration`

### Track labels

- `control-plane`
- `inbox`
- `compatibility`
- `provider`
- `customization`
- `builder`
- `campaigns`
- `journeys`
- `ops`
- `oss`

### Surface labels

- `app`
- `api`
- `worker`
- `control-plane`
- `supabase`
- `design-system`
- `docs`

### Risk labels

- `provider-risk`
- `schema-risk`
- `runtime-risk`
- `auth-risk`
- `migration-risk`

## Documents in Linear

Use Linear project documents for:

- the concise project brief
- decision logs
- project updates
- short specs for a specific project

Current repo rule:

- `pnpm linear:sync:apply` seeds one `Overview` document for each backlog project if it is missing
- project updates remain deliberate and opt-in via `pnpm linear:sync:apply:with-updates`

Do not duplicate the full repo PRD in Linear.

The repository remains the place for:

- architecture
- API specs
- migration mechanics
- detailed implementation notes

## What to consolidate

The current repo has too many overlapping planning surfaces.

The active execution model should become:

1. `planning/linear/PROJECT_BRIEF.md`
2. `planning/linear/BACKLOG.yaml`
3. Linear initiatives, projects, milestones, documents, and issues
4. deep source docs in `docs/`

## What to stop doing

- do not create new roadmap docs for every refinement
- do not keep parallel "next steps" lists in multiple files
- do not let hardening notes become an uncategorized dumping ground
- do not use issues as substitutes for project briefs

## Repo-to-Linear mapping

- `docs/internal-whatsapp-platform-prd.md` → source narrative only
- `docs/CHARLES_FEATURE_MATRIX.md` → source for parity priorities and continuity scope
- `docs/PLATFORM_ARCHITECTURE.md` → source for runtime boundaries and data-plane ownership
- `docs/WEBHOOK_SPEC.md` → source for webhook/event and replay issues
- `docs/INTERNAL_API_SPEC.md` → source for internal and compatibility API work
- `docs/CICD.md` → source for CI, release, and repo-hardening issues
- `apps/docs/*` → published summaries only; do not treat Mintlify pages as a second planning system

## Best-practice rule

If a planning artifact does not clearly map to:

- initiative
- project
- milestone
- issue
- project document

then it probably should not exist as a separate planning artifact.
