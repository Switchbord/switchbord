# BORD-720 preflight — canonical phone-number identity source

Date: 2026-05-20
Issue: BORD-720
Decision selected in this slice: Option B (`phone_number_routing` canonical for identity/routing)

## Why Option B

- Webhook ingress tenant resolution already treats `phone_number_routing` as first source of truth and only falls back to `channels`.
- `channels.phone_number_id` can collide across workspaces in live data; using it as canonical identity is unsafe for multi-tenant webhook routing.
- Outbound dispatch currently uses `message.channel_id -> channels.phone_number_id` (channel-level send configuration), which is compatible with Option B when routing ownership is authoritative and synchronized.

## Live aggregate-only findings (before apply)

```json
{
  "meta_channels_total": 7,
  "meta_channels_numeric_phone_id": 6,
  "routing_total_before": 2,
  "routing_active_before": 2,
  "channels_missing_routing": 5,
  "routing_missing_channel": 0,
  "routing_phone_id_mismatch_vs_channel": 1,
  "cross_workspace_same_phone_in_channels": 1,
  "cross_workspace_same_phone_in_routing": 0,
  "routing_non_numeric_phone_ids": 0,
  "routing_null_workspace": 0,
  "routing_null_channel": 0,
  "active_unique_channel_violations_before": 1,
  "active_phone_channel_mismatch_before": 1,
  "active_workspace_channel_mismatch_before": 0,
  "ambiguous_phone_ids_in_channels_before": 1
}
```

Interpretation:
- `channels_missing_routing > 0` confirms historical sync gaps from channels to routing.
- `routing_phone_id_mismatch_vs_channel > 0` confirms at least one routed channel pair drift.
- `cross_workspace_same_phone_in_channels > 0` confirms `channels` cannot be sole canonical identity source.
- `active_unique_channel_violations_before > 0` confirms pre-existing active routing duplication for at least one channel.

## Rehearsal results (transactional apply + rollback)

Executed `BEGIN; \i supabase/migrations/20260529000000_phone_routing_canonical_hardening.sql; ...; ROLLBACK;` against production-linked DB URL.

```json
{
  "routing_total_after": 4,
  "routing_active_after": 3,
  "active_unique_channel_violations_after": 0,
  "format_violations_after": 0,
  "active_phone_channel_mismatch_after": 0,
  "active_workspace_channel_mismatch_after": 0
}
```

Interpretation:
- Migration resolves active duplicate-channel routing violations in rehearsal.
- Migration resolves active routing/channel phone mismatches in rehearsal.
- Ambiguous duplicate phone IDs in `channels` remain intentionally deferred (follow-up cleanup), but no active routing invariant violations remain after rehearsal.

Adversarial review note:
- Delegated adversarial reviewer timed out (600s). We used deterministic live checks plus transactional rehearsal as compensating verification for this slice.

## Code evidence (line refs)

- `packages/database/src/impl.ts:1542` — resolveWorkspaceByPhoneNumberId docs: routing first.
- `packages/database/src/impl.ts:1560` — explicit channels fallback.
- `packages/database/src/adapters/webhook.ts:728` — webhook event storage resolves by routing.
- `packages/database/src/adapters/webhook.ts:739` — fallback to channels only when routing misses.
- `packages/database/src/adapters/messages.ts:1538` — outbound dispatch loads channel by `message.channel_id`.
- `packages/database/src/adapters/messages.ts:1982` — outbound uses `channel.phone_number_id` in Graph API endpoint.
- `packages/database/src/adapters/channels.ts:390` — channel writes guard routing conflict.
- `packages/database/src/adapters/channels.ts:423` — channel writes upsert routing.
- `packages/database/src/adapters/channels.ts:1354` — explicit sync intent in comments.
- `supabase/migrations/20260415030000_phone_number_routing.sql:4` — routing table introduced for webhook tenant routing.

## Scope for this PR

- Add DB constraints/triggers to enforce Option B invariants (without dropping compatibility fields on `channels`).
- Keep outbound dispatch path unchanged in this slice.
- Document decision and migration compatibility explicitly.

## Deferred in this slice

- Ambiguous `channels.phone_number_id` duplicates (cross-workspace collisions) are intentionally not auto-reassigned here.
- This migration only backfills unique, safe phone IDs and hardens invariants around canonical rows.
- Follow-up cleanup is required before fully converging every legacy channel row into canonical routing.
