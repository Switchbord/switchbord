# Meta Alpha Blocker Evidence Template (BORD-196 / BORD-197 / BORD-198)

Use this template to capture execution evidence for Meta alpha blockers before moving issues to Done.

Primary source context:
- `planning/evaluations/2026-04-17-meta-surface-audit.md`

Operator usage:
1. Copy this template into a dated execution note (example: `planning/progress/YYYY-MM-DD-meta-alpha-blockers.md`).
2. Fill every placeholder.
3. Attach screenshots/log snippets and add links in the tables.
4. Post a concise Linear comment using `planning/linear/META_ALPHA_BLOCKER_LINEAR_COMMENT_TEMPLATE.md`.

---

## Run metadata

- Date (UTC):
- Operator:
- Workspace:
- Environment: production / staging
- Related Linear issues: BORD-196, BORD-197, BORD-198
- Evidence bundle location (Drive/Notion/S3/etc):
- Reviewer:

---

## BORD-196 — Template submission evidence

### 1) Submission matrix

| Template name | Category | Locale | Internal template ID | Meta template ID | Current status | Submitted at (UTC) | Last checked at (UTC) | Status proof |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `<name>` | `<AUTHENTICATION/UTILITY/MARKETING>` | `<en/it/...>` | `<uuid-or-row-id>` | `<meta-template-id>` | `<PENDING/APPROVED/REJECTED>` | `<timestamp>` | `<timestamp>` | `<screenshot/log link>` |

### 2) Screenshot evidence checklist

- [ ] Meta template list screenshot showing all submitted templates and statuses
- [ ] Per-template detail screenshot for any non-approved template
- [ ] Evidence that template IDs were returned by Meta (UI/API/log proof)

### 3) Smoke-send proof

| Template name | Locale | Recipient (redacted) | Send reference (job/request ID) | Meta message ID | Delivery/read state | Proof link |
| --- | --- | --- | --- | --- | --- | --- |
| `<name>` | `<locale>` | `<+39*********>` | `<outbox-job-id or request-id>` | `<wamid...>` | `<sent/delivered/read>` | `<chat screenshot + log link>` |

Notes:
- Keep recipient numbers redacted.
- If a smoke send fails, include the error payload and remediation status.

---

## BORD-197 — Display name remediation evidence

### 1) Rejection snapshot

- Phone Number ID:
- Requested display name:
- Current `name_status`:
- Rejection reason (verbatim from Meta):
- Rejection proof (screenshot/API payload):

### 2) Resubmission payload (redacted)

```json
{
  "phone_number_id": "<id>",
  "display_name": "<name>",
  "business_case": "<why this matches legal business identity>",
  "supporting_evidence": [
    "<trademark-or-registration-proof-link>",
    "<website-or-brand-proof-link>"
  ]
}
```

### 3) SLA timestamps

| Event | Timestamp (UTC) | Proof |
| --- | --- | --- |
| Rejection observed | `<timestamp>` | `<screenshot/log>` |
| Resubmission sent | `<timestamp>` | `<request payload/log>` |
| Meta SLA target | `<timestamp>` | `<policy/SLA reference>` |
| Meta response received | `<timestamp>` | `<notification/screenshot>` |
| Approval confirmed | `<timestamp>` | `<status proof>` |

### 4) Approval proof

- [ ] `name_status` is no longer `DECLINED`
- [ ] Screenshot from WhatsApp Manager confirms approved/reviewed name state
- [ ] API/log proof includes resulting `name_status` and `verified_name`

Optional proof snippet:

```json
{
  "id": "<phone-number-id>",
  "name_status": "<APPROVED|PENDING_REVIEW|...>",
  "verified_name": "<value>"
}
```

---

## BORD-198 — Webhook validation evidence

### 1) Callback and token configuration snapshot

| Config item | Recorded value (redact secret values) | Proof |
| --- | --- | --- |
| Callback URL | `<https://.../webhooks/meta>` | `<app dashboard screenshot>` |
| Verify token key/source | `<env key or secret manager ref>` | `<settings screenshot>` |
| App secret key/source | `<env key or secret manager ref>` | `<settings screenshot>` |
| Last successful verify challenge | `<timestamp + response code>` | `<log/screenshot>` |

### 2) Subscribed fields

| Field | Subscribed? | Proof |
| --- | --- | --- |
| messages | `<yes/no>` | `<screenshot>` |
| message_status | `<yes/no>` | `<screenshot>` |
| message_template_status_update | `<yes/no>` | `<screenshot>` |
| account_alerts | `<yes/no>` | `<screenshot>` |
| account_update | `<yes/no>` | `<screenshot>` |
| phone_number_quality_update | `<yes/no>` | `<screenshot>` |
| business_status_update | `<yes/no>` | `<screenshot>` |

### 3) Test payload proof

| Test case | Delivery/Event ID | Endpoint response | Persisted record | Proof |
| --- | --- | --- | --- | --- |
| Verification challenge (GET) | `<challenge id or trace>` | `<200 + challenge echo>` | `N/A` | `<request/response log>` |
| Inbound message event (POST) | `<delivery_id>` | `<200>` | `<webhook_event_id>` | `<log link>` |
| Message status event (POST) | `<delivery_id>` | `<200>` | `<webhook_event_id>` | `<log link>` |
| Template status event (POST) | `<delivery_id>` | `<200>` | `<webhook_event_id>` | `<log link>` |

### 4) Log excerpts

```text
[<timestamp>] webhook_received source=meta delivery_id=<...>
[<timestamp>] webhook_validated signature=ok event_id=<...>
[<timestamp>] webhook_queued outbox_job_id=<...>
[<timestamp>] webhook_processed webhook_event_id=<...> status=processed
```

---

## Closeout gate (all three blockers)

- [ ] BORD-196 evidence complete
- [ ] BORD-197 evidence complete
- [ ] BORD-198 evidence complete
- [ ] Linear issues updated with evidence links
- [ ] Any unresolved risk tracked as a follow-up issue
