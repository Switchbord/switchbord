# BORD-732 conversation_label_links workspace_id preflight

Date: 2026-05-19
Linear: BORD-732
Base commit: `03d31487124df0eeaecd9db0878d681d503d14a7`
Repository version at preflight: `0.16.26`
Target table: `public.conversation_label_links`

## Purpose

This is the second inherited/link-table workspace-denormalization slice after BORD-719's `campaign_mm_metrics` hardening. The target is the smaller two-parent link table `conversation_label_links`, before applying the same pattern to the much larger `contact_tag_links` table.

The preflight is live production catalog/aggregate evidence only. It intentionally stores no row-level samples, message content, contact data, phone numbers, emails, or stable hashes.

## Live aggregate result

| Check | Value |
| --- | ---: |
| Total link rows | 17292 |
| Missing parent conversations | 0 |
| Missing parent labels | 0 |
| Cross-workspace parent pairs | 0 |
| Distinct parent workspaces represented | 1 |
| Existing `workspace_id` column count | 0 |

## Existing table shape

`conversation_label_links` currently has only:

- `conversation_id` uuid nullable=NO
- `label_id` uuid nullable=NO

Existing constraints:

- `2200_35852_1_not_null` (CHECK): `conversation_id IS NOT NULL`
- `2200_35852_2_not_null` (CHECK): `label_id IS NOT NULL`
- `conversation_label_links_conversation_id_fkey` (FOREIGN KEY): `FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE`
- `conversation_label_links_label_id_fkey` (FOREIGN KEY): `FOREIGN KEY (label_id) REFERENCES conversation_labels(id) ON DELETE CASCADE`
- `conversation_label_links_pkey` (PRIMARY KEY): `PRIMARY KEY (conversation_id, label_id)`

Existing indexes:

- `conversation_label_links_conversation_id_idx`: `CREATE INDEX conversation_label_links_conversation_id_idx ON public.conversation_label_links USING btree (conversation_id)`
- `conversation_label_links_label_id_idx`: `CREATE INDEX conversation_label_links_label_id_idx ON public.conversation_label_links USING btree (label_id)`
- `conversation_label_links_pkey`: `CREATE UNIQUE INDEX conversation_label_links_pkey ON public.conversation_label_links USING btree (conversation_id, label_id)`

Existing RLS policies:

- `Workspace members can delete conversation label links` (DELETE)
- `Workspace members can insert conversation label links` (INSERT)
- `Workspace members can read conversation label links` (SELECT)

Existing triggers: 0

## Parent readiness

Parent columns are present on both `conversations` and `conversation_labels`:

- `conversation_labels.id` uuid nullable=NO
- `conversation_labels.workspace_id` uuid nullable=NO
- `conversations.id` uuid nullable=NO
- `conversations.workspace_id` uuid nullable=NO

Composite parent-index scan found:

- `conversations.conversations_workspace_id_id_unique`: `CREATE UNIQUE INDEX conversations_workspace_id_id_unique ON public.conversations USING btree (workspace_id, id)`

`conversations` already has a unique `(workspace_id, id)` index suitable for a composite FK. `conversation_labels` has `id` as the primary key and `workspace_id` is NOT NULL, but it does not yet have a dedicated unique `(workspace_id, id)` index. The migration should add `conversation_labels_workspace_id_id_unique` before adding the composite FK from `conversation_label_links`.

## Migration decision

Proceed with a narrow migration because live production preflight confirmed:

- 0 missing conversation parents.
- 0 missing label parents.
- 0 cross-workspace parent pairs.
- The table does not already have `workspace_id`.
- Existing RLS policies scope through parent subqueries, so adding direct `workspace_id` is a tenant-boundary simplification and hardening step, not a policy relaxation.

The migration must fail closed if any NULL backfill remains or if parent workspaces ever mismatch during validation.

## Artifact

Machine-readable aggregate/catalog artifact:

`docs/ops/db-hardening/artifacts/2026-05-19-bord732-conversation-label-links-preflight.json`
