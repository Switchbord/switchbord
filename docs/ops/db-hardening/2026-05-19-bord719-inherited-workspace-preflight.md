# BORD-719 inherited workspace_id preflight

Generated: 2026-05-19T09:54:10Z

## Scope

This live preflight checks inherited child/link tables that currently derive tenant scope through parent joins instead of carrying direct `workspace_id`. The first BORD-719 migration slice intentionally targets the lowest-blast-radius table: `campaign_mm_metrics`.

## Target table summary

| Table | Rows | Has workspace_id | Missing parent | Cross-workspace mismatches | Decision |
| --- | ---: | --- | ---: | ---: | --- |
| `ai_thread_messages` | 6 | False | 0 | 0 | defer: user/thread ownership policy needs product/auth review before direct workspace RLS rewrite. |
| `campaign_mm_metrics` | 0 | False | 0 | 0 | first migration slice: empty table, single parent campaign, service-role-only policy; low blast radius. |
| `contact_tag_links` | 112977 | False | 0 | 0 | defer: high-row-count link table; needs dedicated cross-parent trigger and lock/backfill plan. |
| `conversation_label_links` | 17269 | False | 0 | 0 | defer: non-empty link table; needs dedicated cross-parent trigger and RLS rewrite. |
| `journey_versions` | 3 | False | 0 | 0 | defer: small, but RLS policy rewrite and created_by auth path should be isolated. |

## BORD-719 first-slice implementation

`campaign_mm_metrics` receives:

- direct `workspace_id uuid NOT NULL`;
- backfill from `campaigns.workspace_id`;
- FK to `workspaces(id)`;
- composite FK `(workspace_id, campaign_id)` to `campaigns(workspace_id, id)` to reject cross-workspace parent pairs;
- index `(workspace_id, campaign_id, date DESC)`;
- trigger `trg_campaign_mm_metrics_workspace_id` to derive/validate workspace on future inserts/updates;
- column comment documenting denormalized tenant scope.

## Raw artifact

- `docs/ops/db-hardening/artifacts/2026-05-19-bord719-inherited-workspace-preflight.json`
