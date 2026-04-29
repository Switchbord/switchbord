# BORD-452 i18n foundation glossary and checklist

This document gives Switchbord agents a shared vocabulary and a small localization PR checklist. It is intentionally scoped to foundation work: do not translate large UI surfaces in the same PR that changes tooling or glossary rules.

## Glossary

| Term | Preferred usage | Notes |
| --- | --- | --- |
| Switchbord | Product name | Never translate. Keep the spelling with no second `a`. |
| Margaret | AI teammate name | Never translate. Use as the assistant/persona name. |
| workspace | workspace | A customer/team tenant. Avoid `organization` in user-facing copy unless the data model specifically requires it. |
| inbox | inbox | The operator conversation queue. Do not translate as email inbox. |
| conversation | conversation | Thread between contacts/operators/agents. Prefer over `chat` for platform surfaces. |
| contact | contact | End customer or traveler record. Prefer over `customer` when referring to CRM objects. |
| operator | operator | Human Switchbord user handling work. Prefer over `agent` when distinguishing from AI agents. |
| AI agent | AI agent | Automated assistant/tool executor. Keep `AI` uppercase. |
| template | template | WhatsApp message template. Add `WhatsApp` only when context is ambiguous. |
| campaign | campaign | Outbound marketing/operations send. |
| journey | journey | Automation flow/canvas. Avoid `workflow` unless referring to GitHub/CI. |
| broadcast | broadcast | One-to-many send. |
| channel | channel | Messaging connection/provider route. |
| consent | consent | User/contact permission state. Do not weaken to `preference`. |
| opt in / opt-in | opt in as verb, opt-in as noun/adjective | Example: `Contacts opt in`; `opt-in status`. |
| opt out / opt-out | opt out as verb, opt-out as noun/adjective | Example: `Opt out contact`; `opt-out keyword`. |
| service window | service window | WhatsApp 24-hour customer-service window. |
| webhook | webhook | Lowercase unless sentence start. |
| vault | vault | Secret storage. Use `Vault` only for a named product/surface. |
| API key | API key | Keep API uppercase. |
| Meta | Meta | Company/platform name. Do not translate. |
| WhatsApp | WhatsApp | Product name. Do not translate. |
| Futura | Futura | Customer/program name. Do not translate. |

## Copy/key conventions

- Source locale is English (`en`). Treat it as the canonical key shape for parity checks.
- Prefer sentence case for labels and buttons: `Create template`, not `Create Template`.
- Keep product names, provider names, environment variable names, and route segments untranslated.
- Prefer ICU-ready phrasing and named variables: `{count} contacts`, `{workspaceName}`.
- Avoid concatenating translated fragments. Use one complete message with variables instead.
- Use stable, namespaced keys that describe meaning, not the exact English words.
- Keep accessibility strings, toast text, empty states, and validation copy in scope for localization.
- Do not move API response strings, logs, enum values, CSS classes, routes, or test fixtures into UI message catalogs unless they are displayed directly to users.

## Hardcoded UI string audit

Run the non-blocking candidate report before and after localization sweeps:

```bash
pnpm audit:i18n
node scripts/audit-hardcoded-i18n.mjs --area app --top 20
node scripts/audit-hardcoded-i18n.mjs --areas app,web,docs --top 10
```

The audit reports likely human-facing strings and top files by area. It intentionally excludes tests/stories, generated files, message catalogs, imports, API paths, CSS/class utilities, env names, URLs, routes, and file paths. Use the output for prioritization, not as a merge-blocking pass/fail gate.

## Subagent localization PR checklist

Before opening a localization PR, verify:

- [ ] Scope is small and named in the PR title/body (area, route, or component family).
- [ ] No broad UI rewrite is mixed with message extraction.
- [ ] New or changed message keys exist for every supported locale file, even if non-English copy is a reviewed placeholder.
- [ ] Glossary terms above are followed consistently.
- [ ] Dynamic values use variables, not string concatenation.
- [ ] User-visible empty states, toasts, aria labels, form errors, and button text are included for the touched surface.
- [ ] Provider names, environment variables, API routes, enum values, and log messages are not accidentally translated.
- [ ] `pnpm audit:i18n` passes and the hardcoded audit before/after note is included in the PR body.
- [ ] Relevant lint/typecheck commands pass for touched packages.
- [ ] PR body includes the Linear issue link and any intentionally deferred string-heavy files.
