# v0.15.53 Follow-ups Handoff

Date: 2026-05-10
Baseline: `origin/main` after the v0.15.53 release PR merges.

## Product language

- **Margaret** is the internal copilot: helps operators build workflows, draft content, understand context, and navigate the app.
- **Switch** is the customer-facing automation layer: interacts with WhatsApp users/customers under opt-out, policy, confidence, and channel constraints.

## Recently merged foundations

- PR #1196: `/settings/usage` Meta usage and cost monitor.
- PR #1198: metadata-backed WhatsApp Groups inbox foundation and Groups-only filter.
- PR #1199: Flow answers render in chat.

## Follow-ups: Meta usage monitor

1. Replace the first estimate table with a complete, versioned Meta rate table by category, country/calling-code, and effective date.
2. Add unknown-country reporting instead of silently leaning on defaults.
3. Add Meta billing export reconciliation so finance can compare Switchbord estimates with Meta invoices.
4. Move richer category/country/campaign metadata closer to `messaging_events` write time to reduce fallback joins.
5. Add CSV export for customer-success and finance reviews.
6. Add Italian Mintlify/localized help content once the public docs i18n tree is complete.

## Follow-ups: WhatsApp Groups

1. Group-first UI polish:
   - Show `conversation.group.name` in the inbox row and thread header.
   - Show group id and participant count in the detail pane.
   - Avoid rendering arbitrary placeholder contact identity as the primary group identity.
2. Selected-state behavior:
   - When Groups-only is toggled while a direct thread is selected, reselect the first visible group or show an empty group state.
   - Ensure keyboard navigation uses the group-filtered list.
3. Group send lifecycle:
   - Disable or constrain unsupported message types for group threads.
   - Implement group recipient routing explicitly; do not reuse one-to-one `contact.phoneNumber` semantics.
   - Add template separation for group use because Meta does not expose the same template analytics for group templates.
4. Meta Groups API ingestion:
   - Confirm OBA eligibility for the pilot WABA.
   - Add group import/sync helpers.
   - Persist participant counts and group ids in a dedicated schema when the metadata foundation is outgrown.
5. Invite/participant management:
   - Treat invite links as capability-bearing secrets; return them only for explicit privileged actions.
   - Add audit logs for invite link reads/refreshes and participant mutations.

## Verification reminders for next agent

- Use a dedicated worktree from `origin/main`.
- Keep workspace scoping on every query.
- Do not run `vercel deploy`; push to GitHub and inspect app/api/web Vercel projects.
- For groups, review Meta docs before implementing sends: OBA eligibility, max 8 participants, supported message types, and unsupported interactive/auth/commerce/calling cases.
