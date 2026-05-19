# BORD-716 phone/email format-constraint preflight

Generated: 2026-05-19T06:36:12Z

## Scope

This read-only live Supabase preflight checks high-risk phone/email columns before adding database CHECK constraints. The raw artifact intentionally stores aggregate counts and catalog metadata only; no row-level samples, phone numbers, or email addresses are stored in this document or artifact.

Patterns used:

- Phone/E.164: `^\+[1-9]\d{1,14}$`
- Basic email: `^[^@\s]+@[^@\s]+\.[^@\s]+$`

## Row counts at preflight time

| Table | Rows |
| --- | ---: |
| `broadcast_outbox` | 0 |
| `channels` | 7 |
| `contacts` | 28209 |
| `phone_number_routing` | 2 |
| `website_widget_visitors` | 0 |
| `workspace_invites` | 18 |

## Dirty-count decision matrix

| Column | Dirty rows | Decision | Notes |
| --- | ---: | --- | --- |
| `contacts.phone_e164` | 5 | deferred | 5 historical values exceed E.164 length; no row is blank/null. |
| `contacts.email` | 148 | deferred | 148 historical values fail the basic email shape; cleanup needs a product/data decision. |
| `channels.phone_number_e164` | 0 | constrained | Nullable for website-widget channels; Meta channels still require nonblank identity via existing provider check. |
| `website_widget_visitors.verified_phone_e164` | 0 | constrained | Clean and nullable; table currently empty in production. |
| `website_widget_visitors.verified_email` | 0 | constrained | Clean and nullable; table currently empty in production. |
| `website_widget_visitors.email` | 0 | constrained | Clean and nullable; anonymous freeform field currently has no dirty rows. |
| `workspace_invites.email` | 0 | constrained | Clean and non-null. |
| `broadcast_outbox.phone_number` | 0 | constrained | Clean; table currently empty, so this prevents future non-E.164 queue entries. |


## Aggregate classification for deferred contact fields

`contacts.phone_e164` dirty rows are all plus-prefixed digits but exceed the E.164 length limit; the observed invalid values have 17-19 characters. `contacts.email` dirty rows include blanks, missing-at values, whitespace-polluted values, and values that would become valid only after trimming/removing whitespace. These are aggregate-only observations; no raw contact values are stored.

## Decisions

- Add `NOT VALID` then `VALIDATE CONSTRAINT` checks only for clean fields, so production and future environments fail clearly if invalid values are present.
- Defer `contacts.phone_e164` and `contacts.email` because live historical data is dirty. BORD-716 should not mutate or delete PII without a separate cleanup decision.
- Do not constrain `phone_number_routing.display_phone_number` in this slice because it is display-formatted by name and may intentionally differ from canonical E.164.
- Do not introduce domains/enums in this slice; use narrow table-local CHECK constraints first.

## Raw artifact

- `docs/ops/db-hardening/artifacts/2026-05-19-bord716-phone-email-preflight.json`
