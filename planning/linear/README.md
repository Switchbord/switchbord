# Linear Planning Pack

This directory is the canonical planning pack for Linear.

It exists to stop planning state from drifting across long-form PRDs, roadmap notes, migration notes, adversarial review logs, and one-off strategy documents.

## Files

- `OPERATING_MODEL.md` – how this product should be managed in Linear
- `PROJECT_BRIEF.md` – concise project brief for the main Linear project overview
- `BACKLOG.yaml` – canonical initiative/project/milestone/issue hierarchy for manual or scripted sync
- `ISSUE_TEMPLATES.md` – issue and project update templates

## Sync commands

Preview the next sync:

```bash
pnpm linear:sync
```

Apply the sync to Linear:

```bash
pnpm linear:sync:apply
```

Apply the sync and seed one initial project update where a project has none:

```bash
pnpm linear:sync:apply:with-updates
```

## How to use this directory

1. Treat the long-form docs in `docs/` as source material, not as the day-to-day execution surface.
2. Keep Linear issues and project updates aligned with the files in this directory.
3. Update this directory when strategy changes, not every time an issue status moves.
4. If a source doc becomes obsolete because the content is now captured in Linear and this pack, archive or reduce it instead of letting parallel plans accumulate.

By default, the sync seeds:

- initiatives
- projects
- project milestones
- one `Overview` document per project
- seed issues

Project updates stay manual unless you explicitly opt in with `pnpm linear:sync:apply:with-updates`.

## Source documents

The current planning pack is derived from:

- `docs/internal-whatsapp-platform-prd.md`
- `docs/NEXT_IMPLEMENTATION_SEQUENCE.md`
- `docs/MIGRATION_PLAN.md`
- `docs/ADVERSARIAL_REVIEW_NOTES.md`
- `docs/FEATURE_FLAG_STRATEGY.md`
- `docs/USER_CUSTOMIZATION_AND_WORKFLOW_BUILDER_REVIEW.md`
- `docs/CHARLES_FEATURE_MATRIX.md`

## Principle

One product.

One canonical backlog file.

One concise planning pack.

One initiative/project portfolio in Linear.
