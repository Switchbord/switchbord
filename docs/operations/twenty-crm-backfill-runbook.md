# Twenty CRM Backfill Runbook

**Status:** DESIGN + DRY-RUN tooling only.
**Audience:** operators landing the Switchbord → Twenty CRM person backfill and the unified timeline (`contact_touchpoints`) backfill.
**Companion tooling:**

- `scripts/twenty-crm-backfill-dry-run.mjs` — read-only production analyzer (incapable of writing to Twenty)
- `scripts/contact-touchpoints-backfill-plan.sql` — read-only timeline sizing queries

This runbook deliberately does **not** authorize a live write path. A separate PR owns the worker processor that can call Twenty. Do not improvise a one-off write script from this document.

---

## 1. Verified production scale (baseline)

Use these numbers for capacity planning. They were verified before this runbook shipped; re-run the dry-run analyzer before every live attempt because counts drift.

| Metric | Count |
|---|---:|
| `contacts` | **267,974** across 6 workspaces |
| Distinct `phone_e164` | **267,962** (~**12** phones shared by more than one contact row — almost always cross-workspace) |
| `conversations` | **262,560** |
| `call_events` | **0** (empty today; timeline backfill from calls is a no-op until ingest lands) |

Nearly all contact mass sits in a single production workspace (`gb-viaggi-tikn`). Smaller/dev workspaces are the correct canary surface.

---

## 2. Preconditions (hard gates — do not skip)

Before **any** live backfill worker is pointed at a workspace:

### 2.1 Identity field must already exist in Twenty

Twenty Person has **no unique index on phones**. A phone-driven upsert **silently double-writes**.

Therefore, before the first live create:

1. Provision custom field `switchbordContactId` (`TEXT`, **`isUnique: true`**, indexed) on Person in the **target** Twenty workspace.
2. Provision `switchbordWorkspaceId` (`TEXT`, indexed) for multi-tenancy audits.
3. Confirm the unique constraint is live (attempt a duplicate create in a sandbox workspace; Twenty must reject it).

Identity for every Person write is:

```
filter: { switchbordContactId: { eq: <contacts.id> } }
```

Phone is a **first-touch search hint only**, never the join key. When matching by phone, match the **full PHONES triple**

```
(primaryPhoneNumber, primaryPhoneCountryCode, primaryPhoneCallingCode)
```

Matching only `primaryPhoneNumber` is unsafe.

Person `name` is a **FULL_NAME** composite. Writes must be:

```ts
{ name: { firstName, lastName } }
```

A plain string is silently ignored.

### 2.2 Settings mode

Per-workspace `twenty_crm_settings.mode` must be:

1. `disabled` while scaffolding, then
2. **`dry_run`** during canary observation (ledger rows, zero external HTTP), then
3. `live` only after canary verification passes.

Never flip all workspaces to `live` in one change.

### 2.3 Rate limit measured empirically

`twenty-client-sdk` has **no `Idempotency-Key` header**. Idempotency is entirely our ledger (`twenty_crm_sync_events` unique on `(workspace_id, event_id)`).

Twenty's effective R (records/sec our workspace can sustain without 429 storms) is **unknown until measured** against the real target workspace. Before going live:

1. Run a short probe (sandbox or canary workspace) of ~50–200 create calls with the production payload shape.
2. Record p50/p95 latency, 429 rate, and sustained R without backoff.
3. Cap the live worker at ≤ 50% of that measured R.
4. Re-measure after any Twenty plan/tier change.

### 2.4 Preflight tooling green

```bash
# Read-only inventory + collision report (no Twenty credentials required)
SUPABASE_DB_URL=… node scripts/twenty-crm-backfill-dry-run.mjs --json-out /tmp/twenty-backfill-dry-run.json

# Timeline sizing (read-only SELECT)
psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f scripts/contact-touchpoints-backfill-plan.sql
```

Abort if the dry-run reports unexpected phone-collision counts, a workspace with zero parseable phones that you intended to migrate, or ledger/schema preconditions missing.

### 2.5 Schema assumptions (owned by other PRs)

This runbook assumes the following will exist before live mode, but **neither the dry-run script nor the sizing SQL imports/depends on them at runtime**:

- `public.twenty_crm_settings`
- `public.twenty_crm_sync_events` with `unique (workspace_id, event_id)`
- `public.contact_touchpoints` (unified timeline projection)

If those tables are absent, stay on `dry_run` tooling only.

---

## 3. Phasing

**Never backfill all workspaces at once.**

| Phase | Scope | Mode | Exit criteria |
|---|---|---|---|
| 0 | Dry-run analyzer + sizing SQL | N/A (DB read-only) | Counts understood; collision set exported |
| 1 | **Smallest workspace by contact count** with a real Twenty destination | `dry_run` then `live` | Ledger row counts match contact count; spot-check Persons in Twenty UI |
| 2 | Next-smallest non-prod / low-traffic workspace | `live` | Error rate under abort criteria for full duration |
| 3 | Remaining small workspaces one at a time | `live` | Same |
| 4 | Large production workspace (`gb-viaggi-tikn`, ~268k) | `live`, throttled | Canary-stable R, resume-ready batches, on-call present |

**Canary rule:** pick the smallest workspace **that has contacts and a configured Twenty destination**. Empty workspaces prove nothing. Do not start with the ~268k workspace.

Recommended order of real workspaces by contact mass (reconfirm with dry-run; slugs change):

1. Smallest non-empty slug
2. Other tiny workspaces
3. Large production last

---

## 4. Batching and throughput math

Let:

- \(N = 267{,}974\) contacts (full estate)
- \(R\) = sustained successful Person create/match rate (records/sec)

Wall-clock lower bound (ignoring retries, notes, and timeline events):

\[
T_{\text{seconds}} = \frac{N}{R},\quad T_{\text{hours}} = \frac{N}{R \times 3600}
\]

| Assumed \(R\) (rec/s) | Seconds | Hours (1 dp) |
|---:|---:|---:|
| 5 | 53,595 | **14.9 h** |
| 10 | 26,797 | **7.4 h** |
| 25 | 10,719 | **3.0 h** |
| 50 | 5,359 | **1.5 h** |

**Plain statement:** \(R\) is **UNKNOWN** until measured against a real Twenty workspace. This runbook **cannot promise a duration**. Treat the table as a planning aid only. At free/low tiers, real \(R\) may be closer to single digits once 429 backoff is included; at higher tiers it may exceed 50. Recompute after the empirical probe.

Operational batching defaults (tuning knobs for the future live worker — not implemented here):

- Batch size: 50–200 contacts per claim window
- Inter-batch sleep derived from measured R
- One workspace at a time
- Person-create events first; note/timeline events second (or a later pass)

Remember: each historical message that becomes a Twenty Note is **additional** writes (note + noteTarget). Person-only math above understates total API volume if you also backfill notes/timeline in the same window.

---

## 5. Resume semantics (idempotent ledger)

### 5.1 Key

Idempotency lives in `twenty_crm_sync_events`:

```text
unique (workspace_id, event_id)
```

Canonical event ids (from the integration plan):

```text
twenty-crm:create-or-update:{workspaceId}:{contactId}
twenty-crm:note:{workspaceId}:{messageId}
```

There is **no** SDK-level Idempotency-Key. Re-driving the same event id must insert-nothing / no-op update, never create a second Person.

### 5.2 How to resume after abort

1. Leave `mode` as-is (do not flip to disabled mid-flight unless abort criteria fire).
2. Inspect in-flight / failed rows:

```sql
select status, count(*)
from public.twenty_crm_sync_events
where workspace_id = :workspace_id
group by 1
order by 1;
```

3. Re-queue only rows with `status in ('failed')` (and optionally stale `in_flight` past the lease TTL) by resetting them to `pending` and clearing `last_error` — **do not mint new event_ids**.
4. Restart the worker. Completed rows are skipped because the unique key prevents duplicate ledger inserts, and the processor looks up Person by `switchbordContactId` before create.
5. Confirm no duplicate Persons:

```sql
-- ledger side
select count(*) filter (where action = 'create' and status = 'completed') as creates_completed,
       count(distinct contact_id) filter (where status = 'completed') as distinct_contacts_completed
from public.twenty_crm_sync_events
where workspace_id = :workspace_id
  and event_id like 'twenty-crm:create-or-update:%';
```

If `creates_completed` ever exceeds distinct contacts for that workspace, stop and investigate Twenty-side duplicates before continuing.

### 5.3 Safe to re-run

- Re-running the **dry-run analyzer** is always safe (DB read-only, no Twenty client).
- Re-running a future live worker is safe **only if** every write is keyed by `event_id` + `switchbordContactId` as above.

---

## 6. Phone collisions (~12 shared phones)

### 6.1 What “collision” means here

`contacts` has `unique (workspace_id, phone_e164)`, so two rows in the **same** workspace cannot share a phone. The ~12 surplus of contact rows over distinct phones is almost entirely **the same E.164 appearing in more than one workspace** (or rare historical anomalies). Global distinct count:

```text
contacts − distinct(phone_e164) ≈ 12
```

### 6.2 Detection

The dry-run script reports:

- per-workspace contact counts
- global cross-workspace phone collision groups (same `phone_e164`, >1 contact)
- contacts with missing/unparseable phone
- contacts with empty/missing name

Manual SQL (read-only):

```sql
select phone_e164,
       count(*) as contact_rows,
       array_agg(workspace_id::text order by workspace_id) as workspace_ids,
       array_agg(id::text order by workspace_id, id) as contact_ids
from public.contacts
group by phone_e164
having count(*) > 1
order by contact_rows desc, phone_e164;
```

### 6.3 Policy (do not auto-merge)

**First-write-wins on `switchbordContactId`.** Each Switchbord contact is its own Person in its target Twenty workspace. Phone is not authoritative.

For the collision set:

1. Export the group (phone, workspace_ids, contact_ids, names).
2. Flag for **human review**.
3. **Do not auto-merge** customer records. Merges in a CRM are not safely reversible; wrong merges destroy sales history attribution.
4. If two workspaces genuinely share one human and one Twenty workspace, a human decides which `switchbordContactId` is canonical and whether the second should link or stay separate.

---

## 7. Name fallback (FULL_NAME)

Twenty ignores a string `name`. The future live mapper must always send:

```ts
name: { firstName, lastName }
```

Recommended fallback when `contacts.name` is null/blank:

1. Trim and split on whitespace.
2. `firstName` = first token (or entire string if one token).
3. `lastName` = remainder, or `""` if absent.
4. If still empty after trim: `firstName = "Unknown"`, `lastName = last 4 digits of phone (or `"contact"`).

Rationale: operators can search/repair “Unknown” rows; an empty FULL_NAME produces unusable CRM records. The dry-run script counts how many rows need this path.

---

## 8. Rollback — what you can and cannot undo

### 8.1 Can undo / contain

- Flip `twenty_crm_settings.mode` to `disabled` or `dry_run` → stops new writes immediately.
- Cancel pending outbox / ledger rows still `pending` / `in_flight`.
- Delete ledger rows for events that never reached Twenty (status never `completed`).
- For a **tiny canary**, manually delete the handful of Persons created (UI or API) if tagged with known `switchbordContactId`s.

### 8.2 Cannot casually undo

- Once ~268k Persons exist in a customer’s Twenty workspace, bulk deletion is itself a high-risk bulk operation (API rate limits, accidental over-delete, lost salesperson-owned edits that landed on the same records).
- Twenty-side notes and activity created during backfill are not automatically rolled back by disabling Switchbord mode.
- There is no transactional cross-system rollback between Postgres and Twenty.

**This is exactly why canary-first is non-negotiable.** Prove the mapper, constraints, and resume path on tens of records before hundreds of thousands.

### 8.3 If you must purge a canary

1. Disable mode.
2. Select Persons where `switchbordContactId` is not null and `switchbordWorkspaceId = <canary>`.
3. Delete in small batches with a human watching counts.
4. Reset ledger rows for that workspace only.
5. Do **not** attempt a prod-wide delete without an executive go-ahead and a backup/export of the Twenty workspace.

---

## 9. Abort criteria (hard stop)

Stop the worker, leave mode at `disabled` or `dry_run`, and page the owner when any of the following hold:

| Signal | Threshold | Action |
|---|---|---|
| Error rate | ≥ **2%** of attempts in a rolling 5-minute window, or ≥ **50** consecutive failures | Hard stop |
| HTTP 429 | Backoff with full jitter; if still 429 after **5** consecutive exhausted backoff cycles | Hard stop; lower R; re-measure |
| HTTP 401/403 | Any burst (>3) | Hard stop; credentials/permissions |
| Duplicate Person evidence | Ledger creates > distinct contacts, or Twenty search returns >1 Person per `switchbordContactId` | Hard stop; do not “fix forward” |
| Schema / unique constraint missing | First create does not enforce `switchbordContactId` uniqueness | Hard stop; fix Twenty app install |
| Operator uncertainty | Any unresolved question about which Twenty workspace is redirected | Hard stop |

Backoff sketch (for the future live worker): exponential with full jitter, base 1s, cap 60s, honor `Retry-After` when present.

---

## 10. Verification

### 10.1 Before live

- [ ] Dry-run analyzer run saved under `/tmp` (or ops artifact store)
- [ ] Collision set reviewed
- [ ] `switchbordContactId` unique confirmed in target Twenty workspace
- [ ] Settings row exists with `mode = 'dry_run'` then promoted deliberately
- [ ] Empirical R measured; worker cap configured
- [ ] On-call knows abort criteria

### 10.2 During / after canary (ledger vs contacts)

```sql
-- Per-workspace contacts vs completed person-ensure events
with contacts_by_ws as (
  select workspace_id, count(*)::bigint as contact_count
  from public.contacts
  group by workspace_id
),
ledger_by_ws as (
  select workspace_id,
         count(*) filter (
           where event_id like 'twenty-crm:create-or-update:%'
             and status = 'completed'
         )::bigint as person_events_completed,
         count(*) filter (
           where event_id like 'twenty-crm:create-or-update:%'
             and status = 'failed'
         )::bigint as person_events_failed,
         count(*) filter (
           where event_id like 'twenty-crm:create-or-update:%'
             and status in ('pending', 'in_flight')
         )::bigint as person_events_open
  from public.twenty_crm_sync_events
  group by workspace_id
)
select w.slug,
       c.contact_count,
       coalesce(l.person_events_completed, 0) as person_events_completed,
       coalesce(l.person_events_failed, 0) as person_events_failed,
       coalesce(l.person_events_open, 0) as person_events_open,
       c.contact_count - coalesce(l.person_events_completed, 0) as remaining
from public.workspaces w
join contacts_by_ws c on c.workspace_id = w.id
left join ledger_by_ws l on l.workspace_id = w.id
order by c.contact_count asc;
```

**Expect for a finished workspace:** `remaining = 0`, `person_events_failed = 0`, `person_events_open = 0`.

### 10.3 Spot checks in Twenty UI / API

- Random sample of 10 canary contacts: Person exists, FULL_NAME populated, PHONES triple present, `switchbordContactId` matches.
- One deliberate resume: abort mid-canary, restart, confirm no duplicate Persons.
- phone-collision export still flagged, none auto-merged.

### 10.4 Timeline backfill (later pass)

Use `scripts/contact-touchpoints-backfill-plan.sql` to size rows, date ranges, and max-per-contact skew before projecting into `contact_touchpoints`. Do not start timeline projection until Person backfill for that workspace is verified.

---

## 11. Related references

- Integration plan: `.hermes/plans/2026-07-11_twenty-crm-integration.md` (when present in the operator checkout)
- Skill/references (Hermes): Twenty data model — FULL_NAME, PHONES triple, no phone unique index, no SDK Idempotency-Key
- Outbound settings pattern: follow existing connector settings (`mode` / encrypted credentials) conventions used by other workspace integrations

---

## 12. Explicit non-goals of this package

- No live Twenty HTTP client in-repo as part of this runbook’s scripts
- No bulk Person delete automation
- No automatic cross-workspace contact merge
- No CHANGELOG/version bump for docs-only landing
