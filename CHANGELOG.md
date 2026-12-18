# Changelog

All notable repository-level releases are tracked here. Dates are derived from the merge/commit dates of the work described in each section, not invented marketing buckets.

## v0.18.232 — 2026-12-18

### Fixed

- **Campaigns loads for workspaces with hundreds of campaigns.** The list and Performance page now request delivery totals per campaign instead of putting every campaign ID into one oversized request. This keeps empty drafts visible and preserves the existing totals.

## v0.18.231 — 2026-12-18

### Added

- **Needs-a-reply triage (AI), in Settings → Inbox.** When a customer writes, an AI model reads the chat's latest 1–5 messages and decides whether the business still owes an answer. Chats that do get a red **!** next to the name in the inbox list, on desktop and mobile; hovering it shows the model's short reason. The ! goes away when the business replies, or when the customer's latest message is a closing one such as "thanks".
  - Off by default. Workspace owners and admins turn it on, pick the model from a searchable list of OpenRouter models with estimated cost per 1,000 chats, and choose how many messages it reads.
  - Runs on the workspace's own OpenRouter key from Settings → AI providers. The server's `OPENROUTER_API_KEY` is used for workspaces without one only when `REPLY_TRIAGE_PLATFORM_KEY_FALLBACK=1` (self-hosted installs), so tenants cannot spend the platform's key. Respects the workspace's PII pseudonymization setting.
  - The worker checks for new customer messages every 5 seconds (`REPLY_TRIAGE_SWEEP_INTERVAL_MS`), waits until a burst of messages has been stored for 4 seconds, classifies at most 10 chats per workspace per round, and skips WhatsApp groups. If the business wrote last, no model is asked. A key without credits, a removed model or a rate limit pauses the workspace and shows in Settings; a chat the model cannot answer for is skipped without holding up the others.
  - Turning it off removes every ! at once.
  - Default model `google/gemini-2.5-flash-lite`. Reasoning is switched off where the model allows it, or kept at its lowest level.
  - Needs the migration `20261218120000_inbox_reply_triage.sql`. Until it is applied, the setting shows as unavailable and nothing else changes.

## v0.18.230 — 2026-12-18

### Fixed

- Inbox chats no longer show gaps where messages are missing. The causes were all in the browser's message cache, not the database:
  - The background status check (delivered/read ticks) wrote any changed message into the open chat, including old ones that were not loaded. A late read receipt or a backfill on an old message made it appear alone at the top of the thread, above a jump of days or weeks. Messages older than the loaded window are now ignored.
  - The hourly cache cleanup deleted messages older than 30 days from chats still in use, and they were never loaded again. Long-running chats were cut short and could show that jump too. The cleanup now only removes whole chats with no activity for 30 days.
  - The status check guessed where to resume when it had no saved position. That guess skipped messages the worker stored late: an inbound message keeps the customer's send time, so it can sort before messages already shown. It now reloads the latest messages instead of guessing.
  - When more than 200 messages had arrived since a chat was last opened, the thread showed the old messages, a hole, then the newest ones. Each refresh filled only 200 more. Refreshes now read page after page, up to 1,000 messages. Beyond that the thread starts over at the latest 200.
  - A failed refresh when opening a chat (network error, server error) left the hole until the next message arrived. It is now retried twice.
  - Two refreshes of the same chat (for example on opening it and on returning to the window) could overwrite each other's work. They now run one after the other.
- The browser's message cache is cleared once on the first load of this version, so threads that already have gaps load fresh. The first open of each chat afterwards takes one normal load.

## v0.18.229 — 2026-12-01

### Fixed

- **Mark as unread** in the inbox works again. It closes the chat, as before, but closing a chat also marked it read, which undid the unread mark at once. Operators were clicking it several times in a row. Closing the chat after Mark as unread no longer marks it read.

## v0.18.228 — 2026-12-01

### Infrastructure

- The worker on AWS (ECS `sb12-worker`) now deploys itself. Every push to main that changes the worker or a package it uses builds its image, pushes it to ECR and rolls the ECS service to it. The old worker finishes its in-flight jobs before the new one starts, and ECS rolls back a version that fails its health check (`.github/workflows/worker-image.yml`, `infra/aws/scripts/deploy-worker-image.sh`).
- GitHub Actions reaches AWS through OIDC with a narrow role, `sb12-github-worker-deploy`: only runs on main of this repository, worker image and worker service only, no stored keys. `infra/aws/foundation/github_worker_deploy.tf` codifies it, and its import blocks adopt the role and provider created on 2026-12-01. The plan gate (`review_plan.py`) allowlists exactly that issuer and subject.
- The ECS worker moved from the 2026-11-17 build (about v0.18.156) to v0.18.227. It is the first deploy made with the new script.

## v0.18.227 — 2026-11-28

### Fixed

- The app and the marketing site no longer log a next-intl `ENVIRONMENT_FALLBACK` error ("There is no `timeZone` configured") on the first page render of each server instance. That happened dozens of times a day, mostly on /inbox and the site's home page. next-intl now gets an explicit UTC time zone on the server and in the browser. Neither app formats dates through next-intl, so nothing on screen changes.

## v0.18.226 — 2026-11-28

### Security

- Upgraded Next.js from 16.2.6 to 16.4.6 in the app, API, website, storybook and the shared packages. This fixes the critical advisories: remote code execution in the Image Optimization API with AVIF and SVG files, in `use cache` functions that return typed arrays, and in `next/og`. It also fixes the Server Action denial of service, middleware/proxy bypass, SSRF and cache-poisoning advisories reported against 16.2.
- Upgraded `@sentry/nextjs` to 10.78 (fixes a middleware bypass through the Sentry tunnel route), Storybook to 10.6.9 (fixes code injection into the preview and dev server), Mintlify to 4.3.98 and `@vercel/toolbar` to 0.2.7. Pinned `zod` 4.6.7 in `@repo/queue` (fixes memory exhaustion on oversized collections).
- Patched vulnerable transitive packages with version-range overrides that stay inside what each parent package asks for: tar, shell-quote, @xmldom/xmldom, brace-expansion, undici, fast-uri, node-forge, js-yaml 3, protobufjs, ws, nanoid, postcss, linkify-it, browserslist, fast-xml-builder, @babel/plugin-transform-modules-systemjs, source-map-js, compression, zod and follow-redirects. The dev toolchain now uses Vite 8.4.
- `pnpm audit` goes from 350 to 69 advisories (212 to 46 in production dependencies), and none is critical any more.

### Changed

- `@repo/observability` now imports `withSentryConfig` from `@sentry/nextjs/config`. Sentry 10.78 deprecated the old import from `@sentry/nextjs` and printed a warning on every Vercel build.

### Fixed

- Four docs links ("Draft with me" in English, Italian and Portuguese, and Italian workspace memory) now point to the anchors the docs site actually renders. Those headings contain quotes or an apostrophe, and the site's anchors keep them as curly quotes. The links never jumped to their section, and the newer Mintlify link checker now reports them.

## v0.18.225 — 2026-11-28

### Performance

- The Margaret assistant panel now loads the first time you open it, instead of with every signed-in page. Its download starts when you point at or focus the Margaret button. It then stays loaded, so closing and reopening it keeps the conversation and your draft. Page context updates no longer re-render the whole sidebar.
- PostHog analytics now loads when the browser is idle, where it was already started, instead of with every page. Analytics calls made before it has loaded are queued and sent once it is ready. Before, calls made that early (identify, workspace and fingerprint properties) were dropped.
- First-load JavaScript on a production build, compared with v0.18.230: every page is about 181 KB smaller without PostHog. Signed-in pages are about 685 KB smaller, because zod leaves with Margaret (for example /contacts 2278 → 1594 KB and /inbox 2618 → 1949 KB). Sign-in goes from 1422 to 1241 KB.

### Fixed

- If Margaret fails to load (for example after a deploy, or on a flaky connection) or crashes, a message offers to reload the page. Before, the error replaced the whole page. Opening Margaret again starts a fresh panel.
- Inbox cache and realtime bridge analytics events (`inbox_cache_*`) now reach PostHog. They were never sent: they looked for a global PostHog object that the app never set.
- The Sentry ↔ PostHog link properties (`$sentry_dsn`, `$sentry_organization`, `$sentry_project_id`) are now registered when PostHog starts. The function that registered them was never called.

## v0.18.224 — 2026-11-28

### Performance

- Opening the inbox no longer reloads the conversation list twice. The page sends the first 60 conversations. The browser used to fetch 250 right away, then another 250 when the saved filters arrived, even when they had not changed. Now it fetches 250 once, after the live updates connect, so changes made between page load and connection still show up, and the tabs and filters (Assigned to me, Resolved, campaign, unresponded) see the same conversations as before. Older conversations still load as you scroll.
- The inbox no longer asks for your saved filters and notification settings after it opens. The page already reads them while it loads, so it now sends them along. Saved filters still win over the ones remembered in this browser.
- Typing in the composer no longer rewrites browser storage on every keystroke. The remembered filters are only saved when they change. The draft is saved to the browser database when you pause typing (after 0.3 s, and at least every 2 s while you type), and right away when you leave the text box, switch conversation, leave the inbox or close the tab. Typing 20 characters made 20 storage writes and 20 database writes; now it makes none and one.
- Switching conversation no longer reloads the workspace's label list for the label picker. The inbox already has it. The picker still loads the conversation's own labels, and refreshes the list when you open it.

## v0.18.223 — 2026-11-28

### Performance

- Campaigns, Contacts, Journeys, Templates, Insights, Operations, Agents, Workflows and the other pages with the app sidebar now sign you in and check your workspace access once per page load, not two or three times. The sidebar and the "finish setup" reminder reuse the page's lookups, and its profile, workspace list and settings reads start alongside the page's own data. /journeys goes from 31 database and sign-in calls in 16 sequential steps to 16 calls in 6.
- Every Settings page loads about a third of what it did: sign-in, access and the settings overview once each (they ran two or three times), and no more queue, webhook and campaign counts that the page never showed. Layout and sidebar go from 44 calls in 19 sequential steps to 15 calls in 6.
- User settings and Welcome no longer run those counts either, and User settings reads your profile once.

### Fixed

- Getting Started showed a second sidebar and header inside the Settings page. It now renders inside Settings like every other section, with its title and the "Go to inbox" button at the top.
- The warning about a deprecated `WHATSAPP_PROVIDER_API_VERSION` that conflicts with `WHATSAPP_META_API_VERSION` is now logged once per process, not on every page render, health check and send. The worker picks this up on its next deploy.
- With the optional `INBOX_SETTINGS_CACHE_TTL_MS` cache on, a settings save no longer shows the old settings on other pages (sidebar, setup reminder, inbox) for up to 30 seconds. Opening Settings refreshes the cached copy.

## v0.18.222 — 2026-11-28

### Fixed

- API keys now record "last used". The update was built but never sent, because a Supabase query only runs when it is awaited, so `last_used_at` stayed empty. It is now sent without delaying the API request, at most once every 5 minutes per key. A failed write is logged, and that key waits a minute before the next attempt.
- Exporting all contacts no longer stops silently at 1,000 rows. The export reads page by page by contact id, so a contact created or renamed during the export is neither repeated nor skipped, up to 10,000 contacts (the first 10,000 by id, listed by name). Beyond that it says so: the response carries `X-Export-Truncated: true`, and the contacts page shows a notice.
- A bulk contact action (tag, segment, delete, export of a selection) accepts at most 1,000 contacts, the most the contacts page can select. More returns a 400 that says the limit, and the page says so before sending.

### Performance

- Bulk contact actions send contact ids in batches of 150 instead of one long request URL. Adding contacts to a segment updates up to 10 contacts at a time instead of one after another. If one update fails, no new one starts, the ones already running finish first, and the error says how many contacts are in the segment; the contacts page shows that count.

## v0.18.221 — 2026-11-28

### Changed

- Removed seven next-forge leftovers that were never part of the pnpm workspace, so nothing installed or imported them: `packages/cms`, `packages/collaboration`, `packages/internationalization`, `packages/notifications`, `packages/webhooks`, `apps/email` and `apps/studio`. Three of them pinned `next` 16.2.6, which Dependabot reported as about 75 alerts. `apps/studio` pointed at a `prisma.config.ts` that does not exist. The stale `workspaces` field in the root `package.json` (pnpm ignores it), their Biome excludes, the Languine path for the old dictionaries and the Knock and Svix environment variables only those packages read (in the `.env.example` files, `docker-compose.yml` and the self-hosting docs) are gone too.
- Removed dependencies that nothing imports: `@ai-sdk/anthropic`, `@ai-sdk/openai`, `@repo/ai`, `@vercel/analytics` and `posthog-node` from the API; `@monaco-editor/react`, `fuse.js`, `posthog-node` (its only importer was removed in v0.18.207), and the app's own copies of `cmdk`, `next-themes` and `libphonenumber-js` from the app (it uses the design system's); `three` and `@types/three` from the website; `react-moveable`, `@hookform/resolvers` and `zod` from the design system; and `streamdown` from `@repo/ai`. The lockfile is about 1,000 lines shorter (Monaco, Mermaid, D3 and Three.js no longer install). Nothing changes at runtime.

## v0.18.220 — 2026-11-28

### Performance

- The outbound send-guard tests (`message-dispatch-guard.test.ts`) run on fake timers. They no longer sleep 1.15 s, wait for a real 1 s deadline, or wait through the real 0 / 250 / 1,000 ms retry of the accepted-send write. The deadline test checks that the send is aborted at exactly `META_SEND_TIMEOUT_MS` instead of measuring elapsed time. The 1,000 identical runs of the timeout scenario became three cases (1, 2 and 5 worker retries). The file's tests take about 0.15 s instead of 6 to 11 s. `messages.ts` is unchanged.
- The AWS transport-bound tests (`packages/queue/src/transport-bounds.test.ts`) check timeouts on a fake clock. The real SDK clients and the local HTTP server stay real. These tests used to wait for real timeouts and fail when a busy CI runner overshot a wall-clock bound ("expected 1341.97 to be less than 1300"). Each attempt is now checked to be still pending 1 ms before `requestTimeoutMs` and to time out exactly at it, with an exact attempt count. The `signal` deadline is checked the same way. The file's tests take about 0.7 s instead of about 8 s.

### Fixed

- The webhook-processing suite that had been skipped since 2026-04-17 runs again. It now uses the shared in-memory Supabase fake (`createFakeSupabase`), and the incomplete hand-written fake it needed is gone. It covers account alerts, inbound messages and statuses in one delivery, the audit log row, and that replaying the delivery adds no duplicate alert, message or message event.

## v0.18.219 — 2026-11-28

### Fixed

- App unit tests now unmount what they render after every test. The vitest config ran without globals, so Testing Library's automatic cleanup never ran, and later tests in a file could pass on DOM left by earlier ones. A setup file now runs `cleanup` after each test and gives `findBy*` / `waitFor` a 3 s budget.
- Two tests that only passed on leaked DOM now test the real behavior: the command palette's ⌘K shortcut is dispatched on `document`, where the component listens, and the label picker checks that a stale response for the previous conversation adds no label badge.
- The WhatsApp pairing settings tests wait for each request's result instead of relying on user-event's internal timers, so they no longer fail at random when the machine is busy.

### Performance

- The "draft with me" hook tests no longer wait the real 1.5–4.5 s retry backoff: the backoff is read from an exported `draftStreamTiming.retryBackoffMs()` that tests set to 0. Production keeps the same jittered wait. The file's tests take about 0.2 s instead of about 19 s.
- The WhatsApp pairing settings tests paste drafts instead of typing them key by key and run user-event without per-step delays. The one single-character type that checks invalidation stays.
- Removed the empty, skipped `journey-editor` canvas test placeholder.

## v0.18.218 — 2026-11-28

### Performance

- The inbox, journeys and template pages no longer download a browser copy of Node's crypto, stream, util and buffer modules. `@repo/domain` used Node's `crypto` for job IDs, and client pages import that package. It now uses the browser's built-in Web Crypto, and the package is marked side-effect free so unused modules are left out of page bundles.
- Sign-in and the other signed-out pages no longer download the zod validation library. The browser Supabase client and the browser PostHog setup read their public settings directly instead of through the server's zod check. That check still runs on the server and at build time. A malformed setting still stops with an error that names it. Signed-in pages still get zod from the Margaret assistant panel until that panel loads on demand.
- React Flow's stylesheet now loads only on the journey editor. Before, every page loaded it before it could render.
- The app no longer preloads two monospace fonts on every page. JetBrains Mono, which the app never uses, is gone from the app (the marketing site keeps it). Geist Mono, used only for monospace text, now loads when a page needs it.
- First-load JavaScript on a production build: /inbox 3105 → 2618 KB (905 → 761 KB gzipped), the journey and template pages about 480 KB less, and sign-in 1688 → 1422 KB (491 → 427 KB gzipped). Pages now preload one font file (40 KB) instead of three (142 KB).
- `pnpm --filter app bundle:check` checks a finished build: it fails if /inbox ships the crypto polyfill or /sign-in ships zod.

## v0.18.217 — 2026-11-28

### Performance

- New opt-in switch `INBOX_PREVIEW_EMBED=1` (off by default): the conversation list loads the latest-message preview of up to 200 conversations with one database request, instead of one request per conversation in rounds of 20. A 250-conversation list refresh goes from 269 requests in 17 rounds to 21 requests in 7 rounds. The previews are the same. If the combined request fails, that part of the list falls back to the old per-conversation requests.

## v0.18.216 — 2026-11-28

### Performance

- The inbox refresh that runs when you open or leave a chat, and after every realtime event, now loads all requested conversations with one read and one shared lookup per detail (assignees, labels, flags, channels and so on), with the same one-message preview as the conversation list. It used to load each conversation on its own, including its whole message history, and keep only the last message. For five conversations that is 19 database requests instead of 68.
- Opening a chat's message history no longer waits for the conversation check before reading the messages; both run together (one round trip less).

### Fixed

- In chats with more than 1,000 messages, the conversation list could show the 1,000th message as the latest after a refresh. It now shows the newest one.
- The internal inbox summary (`/internal/inbox/summary`, `/internal/conversations`) counted contacts, templates and running campaigns across all workspaces. It now counts only the workspace's own. Its conversation counts now cover all of the workspace's listed conversations (not only the latest 50) and are read as counts, without loading conversations.

## v0.18.215 — 2026-11-28

### Performance

- CI keeps Turbo's local cache between runs of the standard job. Before, every run missed every task, because remote caching is off without `TURBO_TOKEN`. Now test, typecheck and build tasks whose inputs did not change replay their result. The saved cache is pruned to the tasks of the current run, so it does not grow. The production-shaped job stays uncached (BORD-1109).
- Each docs check now runs exactly once. `mintlify broken-links` ran three times and now runs once, in its strict form inside `docs:hygiene`. `mintlify validate` ran twice and now runs once, as `docs#build` in the build.
- The secret scan checks out one commit instead of the full history, because it scans only the working tree.

## v0.18.214 — 2026-11-28

### Changed

- Tests and docs examples no longer contain realistic personal data. Real-looking Italian and German mobile numbers, a consumer email address and the name attached to it are replaced with sequential placeholders that are still valid numbers (`+39333 1234567`, `+49151 12345678`), `@example.com` addresses and generic names. The Meta surface audit and the planning templates no longer show production Meta IDs or the business phone line. Git history still contains the old values.
- Operator Onboarding docs describe the real first-run flow, **Settings → Getting started** (`/settings/getting-started`). The old `/setup` page only redirects there. The Environment page no longer lists `DEFAULT_WORKSPACE_SLUG`, which was removed in BORD-191, and names the Settings pages that store workspace secrets. The Italian and Portuguese pages match.
- The API middleware comment now says how internal routes pick a workspace, instead of pointing to the removed `readSingleWorkspace()`.

## v0.18.213 — 2026-11-28

### Changed

- Removed five unused package files (1,415 lines): the old broadcast engine (`processOutboxBatch` / `createBroadcastJob`), the A/B testing and agent evaluation database adapters, the `email-sender` placeholder and the unused pino logger. Nothing imported them, so nothing changes for operators or the worker.
- The observability guide no longer points at the removed pino logger for Better Stack log forwarding.

## v0.18.212 — 2026-11-28

### Performance

- Meta webhook ingest makes fewer sequential database round trips per delivery. Looking up the workspace's signing secret no longer reads the whole workspace row: it checks that the workspace exists with an id-only read. When the number's routing names the workspace, that check runs at the same time as the secret read. A workspace named only in the callback URL (`?w=`) is still checked first, so an id that names no workspace never reaches the secret store. A missing workspace still fails the same way.
- Storing a webhook no longer reads the workspace's settings and the full channel row only to confirm the routed channel. One id-only channel read does the same check (same workspace, active). Webhook processing in the worker gets the same saving once the worker runs this release.
- Webhook ingest no longer reads back each stored delivery's raw body, request headers and signature header, which it never used.
- Before the outbox enqueue, one verified delivery for a routed number now takes 6 sequential round trips instead of 8 (7 database calls instead of 8). Routing and signature checks are unchanged.

## v0.18.211 — 2026-11-28

### Performance

- The settings overview (loaded by the app shell on every page, by 19 settings and inbox API routes, and by the gb-agent checks before each draft) now reads the workspace row once instead of four or five times. The channel helpers reuse the metadata the overview already read, and the members list no longer reads the row again just for its id.
- Member emails in the overview come from a 5-minute in-process cache keyed by user id, so a repeated overview no longer makes one Supabase Auth admin call per member. At most 10 lookups run at once on a cold cache, and a failed lookup is not cached. An email changed in Supabase Auth can take up to 5 minutes to show in the members list. The invite duplicate check bypasses the cache and compares against the emails Supabase Auth holds at that moment.
- The operator access check that runs on every authenticated request now selects only `metadata->logoUrl` for each membership (the app shell's legacy logo fallback) instead of the whole `workspaces.metadata` column. The workspace switch response and the workspaces settings page no longer carry the full metadata either.

## v0.18.210 — 2026-11-28

### Performance

- Arcjet protection no longer opens a new connection to Arcjet on every guarded request. The webhook POST, the v1 API routes, the website widget poll and invite email validation used to build a new Arcjet client per call, and each one did its own TLS and HTTP/2 handshake and started with an empty deny cache. Each server process now keeps one connection and one client per rule set, built on first use, so repeat requests skip the handshake and repeated denials can be answered from the local cache. The rules, limits and responses are unchanged.
- The clients are rebuilt every 10 minutes and keep the same connection. Arcjet's local deny cache has no size limit, so a flood of denied requests can no longer grow a server's memory for the life of the process.

### Security

- The website widget API's per-workspace rate limit (120 requests per minute) is now keyed on the workspace that owns the widget, looked up from its slug. The `x-switchbord-workspace-id` header could choose the workspace before the widget was found. Anyone who knew a workspace ID could use up that workspace's widget limit with a slug that does not exist. Such requests now get "widget not found" without touching any workspace's limit. They are still limited per IP address.

## v0.18.209 — 2026-11-28

### Fixed

- `GET /api/v1/messages` now pages through a whole conversation. It used to load the conversation with all its messages and page them in memory, but a single database read returns at most 1000 rows, so `pagination.total` stopped at 1000 and newer messages could not be reached. It now reads only the requested page (oldest first, with message id as the tiebreak) and counts every message for `total`. The response shape and order are unchanged.

### Performance

- `GET /api/v1/messages` reads one page and one count instead of hydrating the whole conversation (contact, labels, templates, flags, attribution and every message): 3 database reads instead of 14 or more.
- The public `/health` check makes one database read instead of four. It no longer runs three exact counts it never returned. The one workspace lookup it keeps is the database check, so it still answers 503 `no_workspace` when the database is unreachable or empty, and 200 with the same body otherwise.

## v0.18.208 — 2026-11-28

### Performance

- The website chat widget polls for new messages every 10 seconds per visible tab, and every 3 seconds while the chat is open. Each poll now waits for fewer database round trips:
  - The widget and its channel are loaded in one request instead of two.
  - After the session is found, its conversation and visitor are read at the same time instead of one after the other.
  - When the widget requires a verified identity, the session is read once per request instead of twice.

  A poll now waits for 4 sequential database requests. Before, it waited for 6, or 9 when the widget requires a verified identity. Session token checks, slug and channel checks and the identity check are unchanged.

## v0.18.207 — 2026-11-28

### Changed

- Removed 30 unused files (7,792 lines) from the operator app: the old all-in-one settings admin screen and the setup wizard (with the provider secrets and members panels they used), plus other components, hooks and helpers that nothing imported. `/setup` still redirects to Getting Started. Nothing visible changes.
- Removed the translation strings that only those files used (the `setup`, `settings.admin` and `inbox.workspace.archive` groups) from all seven languages.

## v0.18.206 — 2026-11-27

### Changed

- WhatsApp Settings now follows the setup order: Credentials, Numbers & registration (the separate "Channel identity" section is merged in), Webhook & subscription, Auto-reply, Marketing (Marketing Messages API and Meta Ads), Growth tools (QR code and click-to-chat) and the setup checklist. A connection status summary at the top links each check to the section that fixes it. Each section is its own component.
- Data retention: the retention sweep no longer deletes Embedded Signup marker rows from `audit_logs`. These are rows whose action is `whatsapp.embedded_signup_completed`, `phone_registration_attempt` or `phone_registered` and whose `metadata.source` is `embedded_signup`. Settings needs them to recognize an Embedded Signup number, so they are kept beyond the workspace retention window. Every other audit row is still deleted at the cutoff, including the same actions from any other source.

### Fixed

- The "Connected" badge no longer appears just because a phone number ID and a WhatsApp Business Account ID are saved. It now requires Meta to accept the access token, the token to see the WhatsApp Business Account, the number to be registered on the Cloud API, the account to be subscribed to the token's app, and the callback URL to point to Switchbord. Otherwise it shows "Needs attention" (also when no access token is saved), "Not fully verified" or "Checking…". Changing the phone number ID or WhatsApp Business Account ID starts new checks instead of keeping the old result, and seeded placeholder IDs count as not set up.
- Credentials has a real token check: a read-only Meta call shows whether the token works, which app it belongs to, and whether it can see the WhatsApp Business Account. It uses the workspace's own token for that account, never a hosted token, and changes nothing.
- Quality rating and throughput were always empty because Switchbord never stored them. They now come live from Meta, and are hidden when Meta does not report them.
- The Meta Ads panel now opens with the saved ad account, the masked token hint and the last validation, instead of an empty form.
- The setup checklist no longer blocks Embedded Signup workspaces on an App Secret they cannot have (Switchbord's Meta app signs their webhooks), so they are not sent back to Getting Started. An Embedded Signup number is recognized only from audit rows the server writes, which members cannot write, for the workspace's current default number. The Embedded Signup exchange now records one for every imported number. If that lookup fails, the overview is not cached. The checklist is translated into all seven languages and explains each item for the way the workspace connected.
- The Getting Started webhook step used to run the token validation and call it a webhook check. It now asks Meta whether the WhatsApp Business Account is subscribed and where the callback points, can subscribe the account, and only blocks Continue when the account is not subscribed or the callback clearly points elsewhere.
- Saving auto-reply settings is now one request. Mode and agent are validated together and written in one update, so a refused agent saves nothing and says so. The agent picker lists only active agents and flags a saved agent that is inactive. If the agent list cannot be read, the saved agent is kept and the picker says why.
- The webhook delivery check accepts every callback URL Switchbord's ingest serves. A URL on Switchbord's API origin at `/webhooks/meta` or `/webhooks/whatsapp` without `?w=` reaches Switchbord, and the panel only suggests adding the hint. A URL that names another workspace is shown as unknown. Only another host or path is a mismatch.
- Phone number list spinners follow the request in flight. They were chosen by matching English message text, so they never appeared in other languages.

## v0.18.205 — 2026-11-28

### Fixed

- Campaign sends can no longer flood the top of the inbox, once the owner turns this on. It needs two manual migrations, a trigger switch, a backfill and a flag; until then the inbox behaves exactly as before and nothing adds write cost. A new sort key, `conversations.inbox_sort_at`, is advanced by every message except a campaign send. Conversations a campaign reaches keep their place. Conversations a campaign created are listed after all others, as read, until the contact replies, and then move to the top at the reply's arrival time. Replies, inbox composer template sends and agent auto-replies still move a conversation to the top, as before.
- With the new order, each inbox page is one indexed range read per tier. There are no extra requests, even with tens of thousands of campaign-only conversations.
- When the new order is on, a message arriving over realtime no longer re-sorts the sidebar on its own. The row moves when the conversation refresh brings its sort key. A campaign send no longer clears an unread customer message.
- A template sent by an operator whose profile is named "Campaign" is no longer mistaken for a campaign send. The legacy author match only applies to messages from before 2026-05-15.

### Owner rollout (manual)

1. Apply `20261128010000_conversations_inbox_sort_at.sql`. It is one short transaction: it takes the `messages` lock first, then adds the column only if it is missing. It also adds the trigger (switched off), the label/assignee RPC and the backfill function.
2. Apply `20261128010100_conversations_inbox_sort_at_indexes.sql`. It is non-transactional and runs `CREATE INDEX CONCURRENTLY`, so writes are not blocked. It refuses to run, and fails loudly, if an index is INVALID.
3. Turn the trigger on: `update public.inbox_sort_settings set trigger_enabled = true, updated_at = now();`
4. Run the backfill loop from the migration header, with realtime capture off.
5. Set `INBOX_SORT_KEY=inbox_sort_at` on the app. Set it on the worker too, once the worker runs this release: the inbound path then writes the key itself, and the trigger no longer adds a write there.

To roll back, unset the flag and switch the trigger off. The migration header has the SQL to drop the trigger.

## v0.18.204 — 2026-11-27

### Fixed

- Switching between chats in the inbox no longer jumps to the first message. A chat now opens on its latest message. If you scrolled up in that chat earlier in the session, it reopens on the row you were reading. The old pane saved Virtuoso's first rendered row, including 800px of overscan above the screen, every time the visible rows changed, even at the bottom. For a short chat that row is always the first message. One list was also shared by all chats, so a save during a switch could be filed under the wrong chat. Each chat now gets its own list, and the pane saves the first visible row with its pixel offset, in memory per chat, only while you are scrolled up.
- Incoming messages no longer pull you down while you read older messages. At the bottom, new messages, and media that finishes loading, keep the view on the latest message. Sending a message still brings you back to the bottom.
- Older messages that load above the current view keep the visible rows in place.
- The mobile inbox chat now behaves the same way. Before, it always opened at the first message, and one scroll position was shared by every chat. It now uses the same list as desktop, one per chat, so it opens on the latest message or where you left off, follows new messages at the bottom and stays put while you read older ones. Like the desktop chat, it now renders only the messages near the screen, so the browser's find-in-page can't find messages further away. Date headers in the mobile chat no longer stay pinned to the top while you scroll.
- Opening a chat no longer stops 24px short of the latest message for each date separator, because the separator's margin is now included in the row's measured height.
- A message search result, or the message you were reading, now stays on screen when a chat's full history loads more than 1.5 seconds after you open it. Before, the view slid to the latest message.
- While a chat is being positioned on open, or on a search result, its scroll events don't decide whether you are at the bottom. When positioning ends, the chat checks where it really is. A scroll in that time that we can't detect, such as from a screen reader, therefore still counts: the button appears and new messages don't pull you down. If you are near the bottom, the chat scrolls the latest message fully into view. Moving focus into the chat ends positioning early. So does a scroll key pressed in the chat, or pressed on the page with the pointer over the chat. A key held down elsewhere, such as in the conversation list, doesn't.
- Using the scroll-to-bottom button, or sending a message, ends positioning straight away, so the next message is followed. In Safari, where clicking a button doesn't focus it, a message arriving soon after could be missed and the button could come back.
- Leaving a chat before its full history has loaded no longer forgets where you were reading in it.

### Added

- A round scroll-to-bottom button appears in the chat, on desktop and mobile, while you are scrolled up, like on WhatsApp. It shows how many messages from the customer arrived since you left the bottom; your own and your team's replies are not counted. Clicking it scrolls to the latest message and clears the count: smoothly for a short distance, instantly for a long one. It can be used with the keyboard, and after it is used focus moves to the chat instead of the page. It has a label in all 7 languages. On mobile it sits above the message composer and keeps clear of the right safe area. Sending a photo that joins a group of photos also brings you back to the bottom.

## v0.18.203 — 2026-11-28

### Security

- Workspace members can no longer write `channels`, `phone_number_routing` or `whatsapp_provider_accounts` from the browser's Supabase session. The `channels` row-level security policy allowed every write to any member, including agents. So a member could point its own channel at a number that no workspace routed yet, and the routing trigger then gave it that number's webhooks. Pointing the channel at another tenant's WhatsApp Business Account also broke that tenant's template and account webhooks. The new migration `20261128000000_routing_tables_server_only_writes` leaves members read access only. It runs one short transaction per table, so each table is locked only briefly. It is not applied automatically.
- A webhook delivery that the API verifies with a workspace's signing secret is refused, with a retriable 503, if any phone number in it belongs to another workspace or to no workspace. Each phone is judged by the same rule that webhook storage uses: the number's route decides; without a route, the workspace's own active channel counts, even when another workspace also has the number. An entry with no phone number is also refused if its WhatsApp Business Account is used only by other workspaces. A batch with several entries can no longer slip another tenant's number past the check, and legacy numbers without a route, or channels with an outdated account ID, keep receiving messages.
- In hosted mode, webhook processing never creates a channel or a route for a phone number the workspace doesn't already have. It also never saves the payload's WhatsApp Business Account ID on a channel or route. This takes effect when the worker is deployed.
- In hosted mode, claiming a number that no workspace routes yet also needs Meta's ownership confirmation. This includes reactivating a channel after its number moved away. The settings routes run the check when it is needed. A save that changes only the display name, auto-reply or Marketing Messages API settings is not a claim: it never calls Meta and leaves the number's routing alone. Reactivating a channel always needs Meta's confirmation, even when the channel still holds an inactive route of its own. Deactivating a channel can leave such a route behind, so without this check, deactivating and then reactivating could take over a legacy number that another workspace also uses.
- A move of a number is undone if the new owner's save fails, so the number never ends up unrouted. The previous owner's audit entry is written as soon as the number is released.
- `SELF_HOSTED=true` now relaxes these checks, and lets environment credentials stand in for a workspace's own, only for the workspace named by `SELF_HOSTED_WORKSPACE_ID` or, without it, while at most one workspace has members. The seeded `default` workspace has none, so a fresh install still counts as single-tenant. When the setting is refused, every decision is logged, and webhooks that can't be verified are answered with a 503 instead of being lost.

- A workspace admin can no longer take over another workspace's WhatsApp number. Saving a phone number ID in Settings → Channels → WhatsApp → Identity used to overwrite the number's webhook routing with no ownership check. The number's inbound messages were then verified against the wrong workspace's signing secret and rejected, or, for workspaces that share the platform app secret, stored in the wrong workspace. Every routing writer now refuses a number that another workspace owns, and the app answers HTTP 409 `phone_number_claimed`. This covers the identity fields, the channel inventory, the welcome wizard, the Meta phone import and Embedded Signup.
- Before a phone number ID or WhatsApp Business Account ID is saved, Switchbord checks it with Meta using the workspace's own access token. The phone number must be listed in the channel's WhatsApp Business Account. The platform token is never used for this check. The identity fields run the check before saving and show why an ID was refused, in all seven languages.
- "Re-validate credentials" no longer falls back to the platform WhatsApp access token. Without a workspace token, it now says the workspace must save its own token first.

### Changed

- A number can move to another workspace only after the workspace that had it deactivates or deletes its channel, or points the channel at another number. The new workspace must also prove that its own WhatsApp Business Account owns the number. Both workspaces get an audit log entry for the move. Before this change, a deactivated channel kept its number for good.

## v0.18.202 — 2026-11-27

### Fixed

- Account-level WhatsApp webhooks are now stored and processed. These are `account_update`, `account_alerts`, `account_review_update`, `business_capability_update`, `phone_number_name_update` and `phone_number_quality_update`. They carry no phone number ID, so they were rejected with a 503, and Meta kept retrying them. When a delivery has no phone number, each is now routed by its WhatsApp Business Account to the workspace that owns it. For `account_update`, that account is read from `waba_info` when present, because on Marketing Messages API events `entry.id` is a business portfolio ID; otherwise `entry.id` is used. The existing rules still apply: the `?w=` hint never overrides the owning workspace, a lookup error is retried, and storage is pinned to the verifying workspace.
- A signed webhook delivery is now refused if an `account_update` in it names a WhatsApp Business Account that another workspace actively uses. The worker applies Marketing Messages API activation and ad-account links by account alone, so before this fix a batch routed by one workspace's phone number could turn on the Marketing Messages API for another tenant. Deactivated channels don't count, so an account that moved workspaces keeps receiving its webhooks.
- Marketing Messages API activation is limited to the workspace that verified the event, and a failed write is now reported. Previously it updated every channel with the payload's WhatsApp Business Account ID and ignored write errors.
- Removed the Marketing Messages API "Get onboarding link" button. It called a Graph endpoint that does not exist (`/{waba}/mm_lite_intent`). Meta's Intent API is only available to Solution Partners. When a business uses its own Meta app, an admin accepts the terms in WhatsApp Manager or in the App Dashboard Quickstart.

### Added

- WhatsApp Settings → Marketing Messages API shows the live onboarding status of the WhatsApp Business Account and its business portfolio. It links to WhatsApp Manager and the App Dashboard for the account. "Refresh from Meta" turns the Marketing Messages API on in Switchbord once Meta reports the account as onboarded, so activation no longer depends on the confirmation webhook arriving.
- WhatsApp Settings → Connection shows whether Meta can deliver webhooks: whether the WhatsApp Business Account is subscribed to the app that issued the access token, and whether the callback URL Meta uses for the number points to Switchbord. "Subscribe WABA to app" fixes the subscription, and setup steps cover the callback. Switchbord subscribes only after confirming the account is not already subscribed, so an existing callback override is never replaced. Requests, including "Refresh from Meta", are signed with the App Secret only when the Meta app requires it.

## v0.18.201 — 2026-11-27

- CI: run the standard and production-shaped test suites in parallel with a 45-minute limit per job. Both suites and the repository build must pass for Verify to succeed.

## v0.18.200 — 2026-11-27

- WhatsApp Getting Started can sign read-only phone discovery with the Meta App Secret configured for the workspace default token. The terminal checker supports the same read with `--app-secret-proof` and hidden prompts. An explicit proof error is reported separately from an unavailable account; a failed or partial read is not a phone match.

## v0.18.199 — 2026-11-26

### Added

- Operators who already know their WhatsApp Business Account ID, Phone Number ID and full international number can now check them in Getting Started or from the terminal. The read-only check confirms a match only after reading the complete account list. It does not select or register the number.

## v0.18.198 — 2026-11-26

### Fixed

- Getting Started distinguishes an incorrectly formatted WhatsApp Business Account ID from a Meta access or request error. The phone picker shows safe numeric diagnostic codes and either finishes listing the account’s numbers or explains that the list could not be completed.

## v0.18.197 — 2026-11-26

### Fixed

- WhatsApp Settings now saves the replacement you type rather than the masked hint for an existing credential. Failed saves preserve the draft for retry, and replacing a token no longer shows its previous validation as successful.

## v0.18.196 — 2026-11-26

### Fixed

- WhatsApp Getting Started now shows that the access token was saved, without claiming it was verified before a phone number is configured.
- Phone discovery now gives actionable Meta errors and returns available phone numbers even when optional status checks stall. Unavailable status remains unknown.

## v0.18.195 — 2026-11-26

### Added

- **WhatsApp number registration:** Workspace owners and admins can see Meta’s registration status in Settings and the welcome wizard, verify eligible numbers, and register them for Cloud API. If registration fails after import, the channel stays saved so they can recover without reconnecting it.

## v0.18.194 — 2026-11-25

### Fixed
- **CI:** two flaky tests no longer turn main's CI red: the inbox popup test now unmounts what it renders, and one CPU-bound storage test gets a 30 s timeout backed by CI timing data. Test-only; no product change.

## v0.18.193 — 2026-11-25

### Added
- **Worker:** an edge-key set export CLI for the ingress Lambda (`pnpm --filter worker edge-keys:export`). It is dry-run by default, writes only with `--write`, and prints counts and key ids only, never secret values (BORD-1110).

## v0.18.192 — 2026-11-25

### Added
- **Worker (off by default):** the SQS ingest consumer for the new webhook path (`WORKER_INGEST`, default `off`). It re-checks the signature, dedupes by body hash and pins storage to the workspace whose secret verified the delivery, the same rule as BORD-1131: lookup errors go to the dead-letter queue and never fall back to a hint, and every phone and WABA in the payload must belong to that workspace (BORD-1110).

## v0.18.191 — 2026-11-25

### Added
- **Ingress (not deployed):** the `apps/ingress` Lambda for Meta webhooks. It verifies the HMAC signature, stores the raw body in S3, enqueues the C3 ingest message and answers fast, with a 3 MiB body cap (BORD-1110). The Meta webhook URL does not change until cutover.

## v0.18.190 — 2026-11-25

### Added
- **Worker (off by default):** SQS doorbell dispatch with a next-due safety sweep (`WORKER_DISPATCH`, default `poll`, unchanged). In SQS mode a burst behind one doorbell wakes the parked loops, repeated claim failures make `/healthz` go stale, and a hung due-time probe is aborted after 10 s (BORD-1091). The ECS worker picks this up only after an image rebuild.

## v0.18.189 — 2026-11-25

### Added
- **Queue (off by default):** a post-commit SQS doorbell on every outbox enqueue path (`OUTBOX_DOORBELL`, default `off`, which makes no SQS calls). On Vercel it requires its own OIDC role and refuses the default credential chain (BORD-1091).

## v0.18.188 — 2026-11-25

### Added
- **Queue (SQS, off by default):** the `@repo/queue` package with the C3 doorbell/ingest message contract and its AWS SQS transport (BORD-1091). Nothing sends to SQS unless the new flags are set.

## v0.18.187 — 2026-11-25

### Added
- **Infra:** Terraform for the PostgREST bridge on ECS behind an API Gateway HTTP API with a private VPC link and a single route, `desired_count = 0` (BORD-1108). It is not applied.

## v0.18.186 — 2026-11-25

### Added
- **Database (off by default):** `DB_BACKEND=bridge` routes supabase-js PostgREST calls to the Aurora bridge with short-lived server-minted HS256 tokens (BORD-1108). The default `supabase` returns the original fetch unchanged. Bridge mode fails closed, refuses redirects, and keeps every request inside `BRIDGE_URL`'s host and base path.

## v0.18.185 — 2026-11-25

### Added
- **Infra:** the PostgREST v14.18 bridge image with an nginx/njs request filter serving `/rest/v1` (BORD-1108). The filter accepts only HS256 bridge tokens with an allowlisted role, audience and expiry, and matches stock PostgREST on query-string splitting (`&`, `;`, `#`), duplicate JSON keys and path normalisation (300/300 conformance vectors). It is not deployed.

## v0.18.184 — 2026-11-25

### Added
- **Infra:** Terraform for the KMS key `alias/sb12-tenant-secrets` with a runtime-scoped key policy and the plan-gate rule for it (BORD-1113). It is not applied.

## v0.18.183 — 2026-11-25

### Added
- **Tenant secrets:** a Vault-to-KMS migration script, dry-run by default, that never overwrites a newer envelope (BORD-1113). It has not been run.

## v0.18.182 — 2026-11-25

### Added
- **Tenant secrets (off by default):** `VAULT_BACKEND=kms` stores tenant secrets as KMS envelopes with an audit row on every read, including misses (BORD-1113). Default `supabase` keeps today's Vault behaviour. Its migration targets Aurora and is **not applied** to the current production database (see the migration ledger).

## v0.18.181 — 2026-11-25

### Added
- **Infra:** Aurora auth-compat SQL (an `authenticator` role, Supabase-equivalent grants, and `auth.uid()`/`auth.jwt()`/`auth.role()` reading the per-request JWT claims), plus a restore-rehearsal harness and its CI workflow (BORD-1107). It is applied to Aurora only, at rehearsal; nothing runs against the production database.

## v0.18.180 — 2026-11-25

### Added
- **Infra:** Terraform for the SQS doorbell lanes and dead-letter queues, the ingest queue, and the Meta webhook ingress (Lambda at 1024 MB, HTTP API with per-route throttles totalling 50 requests/s), plus alarms on dead-letter depth, the ingress 401 rate and handled 503s, and raw-body lifecycle variables (90 days Standard, then Glacier Instant Retrieval, deleted at 400 days). It is not applied (BORD-1110).

## v0.18.179 — 2026-11-25

### Added
- **Infra:** Terraform for the AppSync Events API `sb12-events`, the ticket authorizer Lambda and publish roles, plus a plan gate. It is not applied (BORD-1111).

## v0.18.178 — 2026-11-25

### Added
- **Realtime (off by default):** relay wiring: the `broadcastEvent()` hook, catch-up and ticket routes, a worker safety sweep (every 30 s or more), and `packages/realtime` in the worker image (BORD-1111).

## v0.18.177 — 2026-11-25

### Added
- **Realtime (off by default):** the AppSync Events client adapter, with sequence-gap detection and catch-up instead of whole-conversation refetches (BORD-1102).

## v0.18.176 — 2026-11-25

### Added
- **Realtime (off by default):** a ticket-verified AppSync subscribe authorizer. Each ticket authorizes exactly one workspace channel, and tenant-isolation tests prove it (BORD-1111).

## v0.18.175 — 2026-11-25

### Added
- **Realtime (off by default):** a SigV4 publisher for AppSync Events and a change relay with at-least-once delivery and lease/cursor flushing (BORD-1111).

## v0.18.174 — 2026-11-25

### Added
- **Realtime:** a change-capture migration with a change table, a per-workspace sequence number and triggers (BORD-1102). It targets Aurora and is **not applied** to the current production database (see the migration ledger).

## v0.18.173 — 2026-11-25

### Added
- **Realtime (AppSync Events, off by default):** the event contract v2 constants, the `REALTIME_BACKEND` flag resolvers (default `supabase`, unchanged) and the `@repo/realtime` v2 scaffold (BORD-1102).

## v0.18.172 — 2026-11-25

### Added
- **Infra:** Terraform for the Cognito user pool, the trigger Lambda and the admin role, plus a Cognito plan gate. It is not applied (BORD-1112).

## v0.18.171 — 2026-11-19

### Changed
- **Auth:** the v1 sign-in, sign-up, reset and invite pages and `/auth/callback` now route through the `AUTH_BACKEND` adapter. The markup is byte-identical to v0.18.163, and the Supabase behaviour is unchanged while the flag is unset (BORD-1112).

## v0.18.170 — 2026-11-19

### Added
- **Auth (Cognito, off by default):** server-side Cognito flows and auth server actions for sign-in, sign-up and confirm, reset, invite acceptance, sign-out and refresh. They are behind `AUTH_BACKEND`, so the Supabase path is unchanged (BORD-1112).

## v0.18.169 — 2026-11-19

### Security
- **Meta webhooks: a delivery can no longer be stored or processed for a workspace other than the one whose signing secret verified it** (BORD-1131).
  - Before, an event signed with one workspace's own secret could be routed to another workspace through the WABA id in its payload.
  - A workspace lookup error used to fall back to the `?w=` hint. It now returns a retriable 503, and the hint's secret is never used.
  - Storage is pinned to the verified workspace. The payload's phone and WABA must both route to that workspace, otherwise the delivery is rejected with nothing stored.
  - Lookups now treat database errors as errors, instead of "not found".
  - Unchanged: payloads with no phone or WABA, `?w=` registrations (BORD-298) and self-hosted `WEBHOOK_SIGNATURE_SECRET`.

## v0.18.168 — 2026-11-18

### Added
- **Auth:** an `AUTH_BACKEND` flag (default `supabase`, unchanged behaviour) and the Cognito session core: access-token verification against JWKS, `__Host-` httpOnly session cookies and refresh (BORD-1112).

## v0.18.167 — 2026-11-18

### Added
- **Auth (Cognito, off by default):** the `apps/cognito-triggers` Lambda: user migration that checks existing bcrypt hashes so nobody has to reset a password, pre-sign-up, post-confirmation, pre-token-generation V2 (uid and role claims) and custom messages (BORD-1112). It is not deployed yet.

## v0.18.166 — 2026-11-18

### Added
- **Auth (Cognito, off by default):** an HMAC-protected identity endpoint and service-role-only identity functions for the upcoming Cognito triggers (BORD-1112). The endpoint returns 404 unless `AUTH_BACKEND=cognito`. The migration targets Aurora and is not applied to the current production database.

## v0.18.165 — 2026-11-17

### Fixed
- **Settings API: signed-out and non-admin calls now get 401/403 instead of 500** (BORD-1130). This covers the workspace logo (GET, POST, DELETE) and asset delete. These auth failures are no longer reported to Sentry as errors.
  - A shared `settingsAuthErrorResponse()` helper (`apps/app/lib/settings-auth-errors.ts`) maps the exact `unauthenticated`/`forbidden` errors. Every other error path is unchanged.
  - The inbox-flags handlers use the helper, with no change in behaviour.

## v0.18.164 — 2026-11-17

### Fixed
- **Inbox: Escape in a popover, dialog, menu or the ⌘K palette now closes only that overlay** (BORD-1129). Before, it also deselected the open conversation.
  - The inbox shortcut handler now ignores keys an overlay already handled (`defaultPrevented`).
  - The draft reject-reason field marks its Escape as handled.
- **Inbox: plain-key shortcuts no longer fire while focus is inside an open menu, popover, dialog or listbox.** Shortcuts like `e` (archive), `s` (star), `j`/`k` and Enter were firing there, because Radix typeahead doesn't mark letter keys as handled.
  - Typing in a conversation-actions menu no longer archives or stars the conversation.
  - Enter on a button inside a popover clicks that button.
  - Escape and modifier shortcuts (Ctrl/Cmd+E, Ctrl/Cmd+., Alt+[ / ]) are unchanged.

## v0.18.163 — 2026-11-17

### Changed
- **Sign-in and sign-up pages: removed the logo above the card and the green "account created" restyle.** Both came in with #1025 (v0.15.19). The card is otherwise unchanged.
  - Removed `AuthWordmark`. The wordmark images are still used by the sidebar and the auth emails.
  - Kept: the form lock and redirect after sign-up, the invite name fields (#1192) and localization (#814).

## v0.18.162 — 2026-11-17

### Fixed
- **Workspace logos and contact avatars display again under private media (BORD-1128).** Uploads stored the direct S3 URL, which returns 403 now that the bucket is private, so the settings preview, sidebar, workspace switcher and contact avatars showed broken images.
  - The stored URLs are now mapped at read time to the authorized `/api/media/...` route.
    - **Logos:** the logo upload/read responses and the workspace context.
    - **Contact avatars:** the avatar upload response, the inbox (SSR plus the conversations list, `?ids=` and detail routes) and contacts (SSR, list, create, update).
  - The database keeps the canonical storage URL, so existing logos display without a re-upload. With the flag off, nothing changes.
- **Public API unchanged.** `/v1/contacts`, `/v1/contacts/{id}`, `/internal/contacts` and `/v1/conversations` keep returning `avatarUrl` exactly as stored, and a new API contract test checks this.

## v0.18.161 — 2026-11-17

### Fixed
- **Inbox: no more crashes into "Something went wrong loading your inbox" (BORD-1126).**
  - The cause was React #185 (Maximum update depth exceeded). Radix ScrollArea 1.2.10 composed refs with an inline function, and under React 19.2 that loops.
  - `radix-ui` is now pinned to `1.6.2`, replacing `latest` (which had resolved 1.4.3). 1.6.2 is the first release free of the unstable composed-ref pattern without the 1.6.1 stale-Escape regression.
  - Scoped pnpm overrides move `vaul` and `cmdk` onto the same fixed dialog stack, so there is one copy of each package.
  - New tests: a RED-first ref-stability test, a #185 probe, and a static guard that scans every reachable Radix dist.
- **The inbox error boundary now logs and reports client errors** (`captureException`, `boundary: inbox`). Before, it showed the fallback and left no trace. Server errors are still reported once, via `onRequestError`.

### Changed
- **Upstream Radix behaviour fixes come with the upgrade:**
  - a closed Select trigger no longer has `aria-controls`;
  - menus close when the window loses focus;
  - ToggleGroup gains `radiogroup`/`toolbar` roles;
  - ScrollArea scrollbars gain `data-state`.
- No visual changes are intended.

## v0.18.160 — 2026-11-17

### Fixed
- **Builds no longer download Google Fonts.** Turbopack's `next/font/google` fetches fonts at build time and failed intermittently ("next/font/google queries have exactly one entry"). That broke four builds in one day, including a production app deploy that silently left the previous deployment serving.
  - **What changed:** the same fonts are now bundled in the repo through `next/font/local`. IBM Plex Sans, JetBrains Mono, Aleo and VT323 come from Fontsource 5.3.0 with their OFL licences, and each Google subset keeps Google's exact unicode-range and fallback metrics.
  - **Unchanged:** the CSS variables, weights, `display` and latin-only preloading.
  - **Output:** renders are pixel-identical to the Google-served fonts on the app sign-in page and on a full weight/script specimen.
  - **Proof:** builds pass with the Google Fonts hosts blocked, which fails on the previous version.

## v0.18.159 — 2026-11-17

### Fixed
- **Inbox flags load again (BORD-1125).** `conversation_flag_instances` has two foreign keys to `inbox_flag_rules`, so the inbox's flag query was ambiguous, and every inbox load failed it with PostgREST PGRST201. The query now names the tenant-scoped key. Flags have never shown since the feature shipped; production has no flag rules yet, so nothing was lost.
- **Expired WhatsApp template header images no longer retry Meta on every inbox load (BORD-1125).**
  - When Meta answers that a media id is gone, `/api/inbox/messages/<id>/template-header-image` returns a `404 template_header_media_unavailable` that the browser keeps for a day (private cache).
  - Transient Meta failures keep the uncached 502: rate limits, bad or expired tokens, and 5xx. Timeouts return the route's existing 504.
  - The bubble shows the same "image failed to load" fallback as before.

## v0.18.158 — 2026-11-17

### Fixed
- **Production builds no longer depend on the deployment's env in unit tests (BORD-1109).**
  - **Why:** Vercel builds run every package's unit tests (`build` depends on `test`), and until now those tests saw the full production env. Turning on the private-media settings therefore failed both production builds, even though CI was green.
  - **Fix:** `scripts/test-hermetic-env.mjs` now runs every vitest `test` script with only system and tooling variables. Tests behave the same in a Vercel build as in clean CI, whatever the project env holds.
  - **Turbo cache:** the wrapper is part of the `test` task hash, so a build can no longer replay a cached clean result and hide an env leak.

### Added
- **A CI guard** re-runs all unit tests with production-shaped settings (private media on, S3 driver, OIDC role, pipeline flags on) and with the turbo cache bypassed. It also fails if a package's vitest script skips the wrapper.
- **`@repo/storage` unit tests (63) now run in CI and builds.** Before this they never ran.

## v0.18.157 — 2026-11-17

### Added
- **Key-less storage access for the app and API on Vercel (BORD-1109).**
  - **Infrastructure:** new Terraform in `infra/aws/foundation/vercel_media_access.tf` defines:
    - an AWS IAM role, `sb12-vercel-media`;
    - which callers may assume it: only the Production deployments of switchbord-app and switchbord-api, signed in through Vercel OIDC with exact subject matches;
    - what it can do: get, put and delete objects in the private media bucket, and nothing else.
  - **Storage code:** `packages/storage` uses the role when `STORAGE_AWS_ROLE_ARN` is set. Otherwise it uses static keys, and if those are unset too, the default AWS chain (the ECS worker's task role, unchanged).
  - **Session length:** presigned URLs never outlive the role session that signed them.
  - **Login failure:** if the Vercel login fails, the storage call fails closed and never falls back to other keys.
  - **Plan gate:** `review_plan.py` now rejects any OIDC trust subject other than the two Production subjects, and any `$` policy variable in `sub`/`aud`.
  - **Setup steps:** `infra/aws/README.md` section 7.

Nothing changes at runtime until the role is applied and `STORAGE_AWS_ROLE_ARN` is set during the private-media switch-over.

## v0.18.156 — 2026-11-17

### Changed
- **Media links for Meta are minted at send time (BORD-1109).** Right before each media, template-header or interactive-header send, the worker turns a stored private media URL into a short-lived presigned link and sends only that to Meta. The link is never saved: stored payloads and events keep the stored URL.
  - With `STORAGE_PRIVATE_MEDIA` off (production today), the request to Meta is byte-identical to before. The one exception is `/api/media` links on the app's own origin, and none are stored.
  - If minting fails, nothing is sent to Meta. The message fails with `media_link_presign_failed` and is retried within the worker's normal limits.
  - It never overwrites a message another attempt has already claimed or sent.
- **The realtime inbound broadcast carries the same media URL as the HTTP API**, so both paths agree after the private-media switch-over.

This is a prerequisite for the private-media switch-over. It changes nothing for users until `STORAGE_PRIVATE_MEDIA` is turned on.

## v0.18.155 — 2026-11-17

### Added
- **Real-Postgres tests for the database layer (BORD-1087).** A throwaway harness (`supabase/verification/pg-harness/`) replays all 187 migrations into the Supabase Postgres image and serves PostgREST, so adapter code runs against a real schema instead of mocks. A new CI job, `DB / real Postgres`, runs 20 tests on every change to migrations or the database package. They cover:
  - outbox dedupe;
  - fenced leases;
  - the webhook effect ledger;
  - the message status compare-and-set, including the same-status race that only the `updated_at` check catches. This test must pass before `MESSAGE_STATUS_CAS` is switched on;
  - client-role grants.

  The job is not a required check yet.
- **Schema drift report (BORD-1086).** `supabase/verification/schema-drift/` diffs a schema-only production dump against the migration replay (`run.sh`, `schema_diff.py`, with 25 fixture tests).
  - Security drift is rated first in every schema, `vault`, `auth` and `storage` included. Any grant or policy reaching anon, authenticated or PUBLIC is P1, and so is any object owned by a client or non-platform role.
  - Findings are in `docs/operations/schema-drift-2026-11.md`. The top one is BORD-1122, an unused login role with service-role rights and vault secret access.
  - The tool only reads files. Nothing was applied to production.

## v0.18.154 — 2026-11-17

### Changed
- **The inbox does far less work in the browser (BORD-1101).** Measured with a harness that mounts the real inbox (250 conversations, list, thread and composer) with fake realtime and fetch:
  - **An open conversation sitting idle:** 10 root re-renders per 10 s → 0. The typing indicator's 1 Hz timer moved into a small leaf component.
  - **Another operator typing:** 16 root renders per 10 s → 0.
  - **Drafts on each realtime event:** each event used to fetch the open conversation's drafts twice (150 fetches in a 150-event burst). Drafts now resync at most once every 2 s, and only for an open conversation: 1 per event, 2 for the 150-event burst. Server-side drafts (response AI, campaign responder, other tabs) still reach the open thread, also after a reconnect or wake.

### Fixed
- **Catching up after sleep, alt-tab or reconnect** now applies while a conversation is open. Before, the 250-row catch-up was fetched and then thrown away whenever a thread was open, so changes missed while away did not land.
  - A row with a newer targeted refresh keeps its newer data.

### Added
- **Four opt-in performance flags, all OFF by default:** `NEXT_PUBLIC_INBOX_WAKE_SKIP_WHEN_HEALTHY`, `NEXT_PUBLIC_INBOX_REALTIME_DELTA_APPLY` (do not enable yet: it leaves some envelope fields stale), `NEXT_PUBLIC_INBOX_REFRESH_CHUNKING` and `NEXT_PUBLIC_INBOX_MOBILE_VIRTUAL_LIST`.
  - The rollout order and caveats are in `apps/app/components/inbox/inbox-perf-flags.ts`.

## v0.18.153 — 2026-11-17

### Fixed
- **Conversation notes can be edited and deleted (BORD-1105).**
  - The `notes/[noteId]` route was missing, so edit and delete returned 404. It now has PATCH and DELETE handlers that run verified `auth()` and the workspace access check.
  - Only the note's author may edit or delete, and only inside their own workspace and conversation. Any other case, including a non-UUID id, gets the same 404.
  - The inbox now passes the operator id to the notes panel, so authors see the edit and delete controls.
- **Crons.**
  - The billing sync cron now accepts the GET that Vercel Cron sends. The API middleware lets `CRON_SECRET` through only under `/api/internal/cron/`, and each handler re-checks it in constant time. A missing or empty secret fails closed (503) in production.
  - The keep-alive cron pointed at a route that never existed and is removed.
- **Campaign reply buttons are no longer Italian-only.** The labels come from the 7 locale files with an English fallback; the Italian copy is unchanged.

### Added
- Daily schedules for the rollup (00:30 UTC), retention (03:00 UTC) and spike-alert (14:00 UTC) crons. **The retention sweep deletes data, so it does nothing unless `RETENTION_SWEEP_ENABLED=true`**; the owner decides when to enable it.
- AI agent token prices now live in one typed config module (`apps/app/lib/agent-token-pricing.ts`). The values are unchanged.

## v0.18.152 — 2026-11-17

### Changed
- **Faster inbox server responses (BORD-1097).** We measured, then cut, the database round trips the inbox makes. The numbers are calls / waves, where a wave is a back-to-back chain of Supabase calls, using a harness that runs the real routes and supabase-js against a fake PostgREST:
  - `/inbox` page load: 104 / 22 → 88 / 6;
  - conversation list: 85 / 18 → 85 / 8;
  - opening an unread thread (mark-read): 30 / 10 → 17 / 6, now loaded once instead of twice;
  - the background mark-read after a send: 18 → 5 calls.
  - `/inbox` no longer runs 3 unused exact-count status queries.
- How:
  - independent hydration reads run in parallel (kill switch `INBOX_PARALLEL_HYDRATE=0`);
  - a per-request memo, shared by the page and the AppShell, covers workspace, membership, settings and templates;
  - optional short TTL caches for templates and workspace settings are **off by default** (`INBOX_TEMPLATE_CACHE_TTL_MS`, `INBOX_SETTINGS_CACHE_TTL_MS`, max 30 s), keyed by workspace and size-bounded.
  - Every route still runs verified `auth()` and the workspace access check before any tenant read. Output is identical between the parallel and serial paths.

### Added
- **Inbox server instrumentation (BORD-1088).**
  - A request-scoped Supabase call counter, using AsyncLocalStorage around the admin client's fetch; it is a pure passthrough outside a request.
  - A `Server-Timing` header on the inbox API routes: total, sb-calls, sb-waves, sb-busy, auth, access.
  - One `[inbox-server-timing]` log line per `/inbox` load.
  - `INBOX_SERVER_TIMING` controls it: on by default, `log` adds per-API lines, `0` turns it off. It records counts and durations only, with no PII.
- The singleton admin client is created outside any request scope, so its auth refresh timer cannot retain one request's tenant data.

## v0.18.151 — 2026-11-17

### Added
- **The sb12-worker ECS Fargate service in eu-south-1 (BORD-1108)**, as Terraform in `infra/aws/foundation/`, plus the image build script. It is infrastructure only and changes no application code. The service is already applied and running: 1 task, image from main `3d24994c` / v0.18.149. This release records the reviewed code.
  - **Service:** private subnets with egress only, a task role scoped to the media bucket and the `sb12/worker/env` secret, and the log group `/sb12/worker`.
  - **No overlapping workers:** the ECS deployment controller is pinned, with the `ROLLING` strategy, `REPLICA` scheduling, min 0 % / max 100 %, and a circuit breaker with rollback.
  - **Health and alarms:** a container health check is required at desired ≥ 1. Two alarms: running tasks < desired, and error-level log lines.
  - **Storage env:** follows the BORD-1109 `aws_s3` contract. The bucket and region are set, with no logical-bucket overrides and no static keys. `STORAGE_PRIVATE_MEDIA=false` until the coordinated media switch-over.
  - **`build-and-push-worker.sh`:** builds from a clean detached worktree of a pushed commit for linux/amd64, tags with the immutable 40-character SHA in ECR, and leaves no credentials on disk.
  - **`review_worker_plan.py`:** a fail-closed plan gate with 31 tests. It rejects other deployment controllers and strategies, lifecycle hooks, a missing health check, plaintext secret-named env vars and drift, and fails if the base gate crashes.
  - **`readback_worker.py`:** a post-apply readback of 55 checks.
  - **README §6:** the start, deploy, stop and emergency-stop runbook, with `worker.auto.tfvars` pinning.

## v0.18.150 — 2026-11-17

### Added
- **AWS foundation for the v1.2 relaunch (BORD-1106)**, as Terraform in `infra/aws/` for the lab account in eu-south-1 (Milan) only. It is infrastructure only, with no application code change. The stack is already applied, and this release records the reviewed code.
  - State: an S3 state bucket with a bootstrap script, plus pinned Terraform 1.11.4 and provider hashes.
  - Aurora Serverless v2 PostgreSQL 17 with deletion protection, for the restore rehearsal.
  - Private, encrypted media and backups buckets:
    - backups noncurrent versions expire after 30 days;
    - other accounts and non-TLS requests are denied;
    - deletes are allowed only to the admin role.
  - The temporary restore host is removed and off by default.
  - `review_plan.py`, a plan gate that rejects deletes and replacements of Aurora, buckets and IAM, other regions and the wrong account, with 13 fixture tests.
  - `readback.py`, a post-apply readback (70 checks). The README has the cost model; idle cost is about USD 4.70/month.

## v0.18.149 — 2026-11-17

### Fixed
- **Webhook intake hardening (BORD-1093, part 2 of 2).** The new behaviour sits behind flags that default off; the always-on changes are listed last.
  - `META_WEBHOOK_ARCJET_EXEMPT_SIGNED`: Meta webhooks signed with the platform app secret (`WEBHOOK_SIGNATURE_SECRET`) skip the Arcjet 100/min-per-IP window, which was answering 429 to Meta's own bursts. Tenant-signed traffic gets a bounded 6,000/min window. Forged or unsigned requests keep the default limit and are rejected before anything is stored.
  - `WEBHOOK_EFFECT_LEDGER`: a per-message side-effect ledger, so a retried webhook job re-runs only the effects that did not complete. Covered effects: consent, journeys, auto-reply, GB-Agent draft and click events. Previously a retry skipped all of them.
  - `WEBHOOK_EARLY_BROADCAST`: the inbox broadcast fires right after the inbound message is stored, instead of after the whole envelope. Conversation updates are scoped to one conversation, so tabs refresh just that conversation instead of the 250-row list.
  - Always on:
    - a per-stage `webhook.process.timing` log line (ids and durations only);
    - deterministic dedupe keys for contact.created journey jobs;
    - consent rows are inserted only if absent;
    - agent.run enqueue errors are checked.

## v0.18.148 — 2026-11-17

### Fixed
- **Send-path hardening (BORD-1093, part 1 of 2).** The new behaviour sits behind flags that default off. The few always-on changes are listed last.
  - `META_SEND_GUARD`:
    - Meta send POSTs get a deadline (`META_SEND_TIMEOUT_MS`).
    - A send whose outcome is unknown is never re-POSTed. This covers a timeout after the request left, or an HTTP 5xx with no Graph error code, on both the Cloud and Marketing Messages APIs. It is marked for reconciliation instead, which closes a reproduced double-send.
  - `MESSAGE_STATUS_CAS`: message status updates use compare-and-set, so a stale or concurrent webhook can't move a message backwards (sent → delivered → read).
  - Always on:
    - a message that already has a provider id is never re-POSTed;
    - the post-accept DB write is retried;
    - permanently refused sends (Meta 131042 payment, 131049 on the MM API, other permanent codes) fail immediately with `meta_<code>` and a `message.dispatch.permanent_failure` warn log, instead of retrying.

## v0.18.147 — 2026-11-17

### Security
- **API-key revoke/delete requires a verified credential (BORD-1120).**
  - Problem: `DELETE /api/v1/keys/[keyId]` trusted client-supplied `x-workspace-id`/`x-actor-id` headers when no bearer token was sent. The public API skips the shared internal-key check, so anyone who knew a key id and its workspace id could revoke or hard-delete that workspace's API keys.
  - Change: the header path is removed. The route now requires a management-scope API key and acts only on that key's own workspace, like `GET`/`POST /api/v1/keys`. The settings UI is unaffected: it uses the app's own session-checked route.
  - Scope check: no other `/api/v1` route trusts workspace or actor headers. The `/internal/conversations/*` routes are reachable only with `INTERNAL_API_KEY`, now pinned by middleware tests.
  - Tests: 4 header-trust tests failed on main (forged requests got 200). After the fix: api 114, app key routes 14, database workspace scoping 4. The scoping tests fail if the adapter's workspace filter is removed.

## v0.18.146 — 2026-11-17

### Security
- **Server-side identity comes only from a verified token (BORD-1119, P0).**
  - Problem: `auth()` in `@repo/auth/server` fell back to the unverified `getSession()` cookie user when Supabase Auth rejected the token or was unreachable. A forged session cookie carrying any member's user id could act as that user on the 215 app routes and pages that call `auth()`.
  - Change: identity now comes only from `getUser()` (GoTrue-verified). Any failure means signed out. During a GoTrue outage, API routes answer 401 instead of trusting the cookie, and pages already redirected to sign-in.
  - Removed: the unused `getWorkspaceIdFromSession` and the `AuthState.session` field.
  - Tests:
    - 12 behaviour and guard tests: 6 failed on main, where a forged cookie was accepted on a rejected token, a network error and a 503.
    - A static guard fails if `getSession()`, `session.user` or `app_metadata` is reintroduced in server-side `@repo/auth`.

## v0.18.145 — 2026-11-17

### Changed
- **Worker hygiene for the AWS relaunch (BORD-1089).** The v1 outbox worker becomes correct and ECS-ready. Job handler bodies are untouched.
  - **Drain loop:** the worker claims again right after a job and backs off only when the queue is empty. It uses jittered 1 s → 2 s backoff, with one idle poller per lane and the other loops parked until woken.
  - **Graceful shutdown:** on SIGTERM/SIGINT it stops claiming, lets in-flight jobs finish within `WORKER_SHUTDOWN_GRACE_MS` (90 s), then exits 0.
  - **Fenced leases with heartbeat:** complete, fail and heartbeat require the claim's lease token. The stuck-job sweep is expiry-based.
  - **Bounded retries** end in a new terminal `dead_letter` status that keeps the last error. Dead-lettered jobs appear in account alerts (severity high) and in the Usage failed counter.
  - **Unknown job types** are dead-lettered on the first claim instead of retrying 10 times.
  - **Optional stale-send valve:** `WORKER_MAX_SEND_JOB_AGE_MS`, off by default.
  - **Queue wakeup removed:** the Supabase Realtime wakeup on the queue table is deleted.
  - **New health check:** `/healthz` plus `healthcheck.mjs`.
  - **New production `Dockerfile.worker`:** Node 22, node user, node as PID 1.
  - **Structured lifecycle logs** that carry no payload.
  - **Migrations:** `20261116120000` (the `dead_letter` enum value) and `20261116120001` (additive lease columns and new service_role-only `*_leased` functions; it also re-revokes client EXECUTE on the legacy queue functions). The old functions are untouched, so code before and after the migration keeps working.
  - **Requires a manual migration apply after merge** (`120000`, then `120001`).

## v0.18.144 — 2026-11-17

### Added
- **Private S3 media behind a flag (BORD-1109).** Prepares the move of media from the retired MinIO to a private AWS S3 bucket in eu-south-1.
  - A real-S3 storage mode: no custom endpoint, virtual-hosted addressing, default credential chain on ECS, and `STORAGE_BUCKET` required.
  - A new `/api/media/[...path]` route that checks workspace membership, then redirects to a short-lived presigned GET. Responses are private, `Vary: Cookie` and uniform 404s.
  - Legacy MinIO and public URLs are mapped back to their object key and served by the same route.
  - `resolveProviderMediaUrl` mints presigned links for Meta at send time (contact-import CSVs are never signed).
  - Presigned PUT uploads are signed without checksum parameters.
  - All of it sits behind `STORAGE_PRIVATE_MEDIA` (default **off**), so production behaviour is unchanged until the env switch. That switch waits on BORD-1119 and the M1 send-path adoption of the helper; see the PR for the full switch and rollback procedure.

## v0.18.143 — 2026-11-17

### Security
- **Close client access to Vault secret functions and ops-table writes (BORD-1085).**
  - Problem:
    - `public.sb_read_workspace_secret` and the production-only `app_private.read_workspace_secret` were executable by `anon`/`authenticated`, so a signed-in user could decrypt another workspace's Meta tokens and AI keys.
    - `outbox_jobs`, `webhook_events`, `messages` and other ops/log tables accepted direct client writes through default grants.
    - Three SECURITY DEFINER queue/usage functions (`claim_next_outbox_job`, `release_stuck_outbox_jobs`, `increment_usage_stat`) let the public key claim or release jobs and bump counters.
  - Change: a drift-tolerant, idempotent grant-only migration:
    - secret and queue functions become `service_role`-only (with pinned `search_path`);
    - client write privileges are revoked on the ops tables;
    - the member-scoped reads that RLS already guards are kept.
  - Verification: an AST check proves all 10 server call sites use the service-role client. A read-only verification script (`supabase/verification/bord1085_security_grants.sql`) reports PASS/FAIL per role and object. It was exercised RED→GREEN on PostgreSQL 16, 17 and the Supabase 17.6 image.
  - **Requires a manual migration apply after merge.**

## v0.18.142 — 2026-07-29

### Fixed
- **Identify unsupported WhatsApp message subtypes.** Meta Cloud API v25 reports unsupported inbound content as `type: "unsupported"`, with error `131051` and the original subtype under `unsupported.type`. Switchbord previously overwrote that provider object with only the generic code/details, so a `video_note` appeared as “Message type is currently not supported.” Preserve the subtype through webhook parsing, message persistence, server hydration, realtime broadcasts, IndexedDB metadata, the message bubble, and chat export. Operators now see “Unsupported message: video note,” while unknown/malformed payloads retain the existing generic fallback. The recording itself remains unavailable because Meta supplies no media object or media id for this webhook shape.

## v0.18.140 — 2026-07-27

### Added
- **Twenty CRM backfill runbook + write-incapable dry-run analyzer (BORD-1005).** Operational groundwork for migrating the customer graph into Twenty. The runbook is canary-first by construction: provision the unique `switchbordContactId` custom field before any write, start with the smallest workspace, and widen only after the ledger reconciles. It carries a throughput table for 5/10/25/50 records-per-second while stating plainly that the real rate is unknown until measured against a live workspace, so no duration is promised. Resume is idempotent via the ledger's `(workspace_id, event_id)` key. The ~12 duplicate-phone contact groups are first-write-wins and flagged for human review rather than auto-merged, because merging customer records is not reversible. Rollback limits are documented honestly: once Persons exist in a customer's CRM, removal is its own bulk-risk operation — which is the reason for the canary. The dry-run analyzer is provably incapable of writing to Twenty (no `twenty-client-sdk` import, no `fetch`, no POST/PUT/PATCH) and is safe to re-run; the companion SQL is SELECT-only. Docs and standalone scripts only — no runtime code paths.

## v0.18.139 — 2026-07-27

### Added
- **Inbound call ingestion with contact resolution (BORD-1004).** Calls were outbound-only (Wildix click-to-call) and `call_events` had no ingestion path, so an inbound call could not be attributed to a customer. Adds a provider-agnostic `ingestInboundCall` that normalises the caller number through the existing `normalizePhoneNumber` helper (no second phone normaliser), resolves an existing contact within the workspace or creates one, and writes `call_events` idempotently on `(workspace_id, call_id)` so provider retries cannot double-insert or duplicate a contact. `is_known_contact` reflects whether the contact existed *before* the call. Withheld/anonymous and unparseable caller ids are recorded with a null contact instead of creating junk records, and phone matching never crosses a workspace boundary. No HTTP endpoint in this slice — the provider webhook needs its own auth/HMAC review.
## v0.18.138 — 2026-07-27

### Added
- **Twenty CRM sync foundation (BORD-1002).** Adds `twenty_crm_settings` (per-workspace base URL, owner, and a `disabled`/`dry_run`/`live` mode gate) plus `twenty_crm_sync_events`, an idempotent ledger keyed `unique (workspace_id, event_id)`. Event ids are a deterministic SHA-256 over canonicalised JSON, so a replayed event resolves to the same ledger row across process restarts — necessary because `twenty-client-sdk` has no `Idempotency-Key` header and uniqueness must live on our side. The API key is stored in Supabase Vault under secret kind `twenty-crm-api-key`, matching every other workspace credential; this deliberately diverges from the original plan draft, which proposed bespoke `api_key_ciphertext`/`api_key_nonce` columns. `conversation_id`/`message_id` are nullable and a `source` column records origin (`whatsapp_message`/`call`/`identity_backfill`/`manual`), because the ledger now covers calls and identity-only backfills rather than messages alone. Dry-run only: no HTTP calls and no `twenty-client-sdk` import in this slice — network dispatch is a later PR. **Requires a manual migration apply after merge.**

## v0.18.137 — 2026-07-27

### Added
- **Unified contact touchpoints timeline (BORD-1003).** New append-only `public.contact_touchpoints` table is the Switchbord-owned source of truth for a per-contact interaction timeline spanning WhatsApp, calls, email, SMS, manual and system events. `occurred_at` (the provider/business timestamp) is authoritative for ordering rather than insertion time, because inbound webhooks demonstrably arrive late under load — ordering by `created_at` would misrepresent the customer's actual sequence. Dedupe is a partial unique index on `(workspace_id, channel, external_id) WHERE external_id IS NOT NULL`, so webhook replay and backfill re-runs are both idempotent while manual/system rows without a provider id coexist. Primary read index `(workspace_id, contact_id, occurred_at DESC, id DESC)` matches the existing keyset-pagination idiom. `body_preview` is a truncated preview, never full message bodies; the table inherits workspace RLS. Schema + adapter only — no UI, no worker wiring, and no rows pushed to an external CRM. **Requires a manual migration apply after merge.**

## v0.18.136 — 2026-07-24

### Performance
- **RUM navigation-timing milestones (BORD-999).** `onTTFB` reports `responseStart` only, so the window between first byte and first paint was invisible in RUM: production `/inbox` showed `ttfb` p75 ≈ 64 ms while FCP p75 ≈ 2.4 s, which read as client-boot cost. Local profiling of the authenticated route (Chrome, 4g + 4× CPU, medians over n≥5) showed the document itself is the dominant term — `responseStart` ≈ 40 ms but `responseEnd` ≈ 1350 ms, with byte arrival back-loaded (118 KB shell flushes, ~1 s silent stall while the server awaits page data, then 432 KB) and zero pre-FCP long tasks. Emit `nav_response_end`, `nav_dom_interactive`, and `nav_dom_content_loaded` so the pre-paint window is attributable by `app_version` in production instead of inferred. Instrumentation only — no rendering or data-fetch change.

## v0.18.135 — 2026-07-23

### Performance
- **Inbox shell-first code-split (BORD-995).** Defer selected-thread and secondary panel modules out of the eager `/inbox` JS chunk via `next/dynamic` (`ssr: false`): contact/bio cards, template dialog, pause-robot/GBCA leaves, assign/notes/tabs/actions, pickers, SLA, Wildix, MSN popup. List shell (`InboxSidebar` / connection banner / message bubble path) stays eager so first paint does not parse panels that only matter after selection. Complements the RUM boot waterfalls shipped in v0.18.133–0.18.134.

## v0.18.134 — 2026-07-23

### Performance
- **Inbox RUM long-tail forensics (BORD-995).** Harden boot/selection marks so super-long FCPs are classifiable without a schema migration: (1) selection-relative companions `conversation_open_delta` / `thread_shell_rendered_delta` / `cache_paint_delta` / `thread_hydrated_delta` (value = ms since the matching `conversation_open`, not session-age `performance.now()`); (2) hydrate path series `thread_hydrated_cache` / `_network` / `_reconcile`; (3) boot companions `boot_hidden` (0|1 — tab was/is hidden before shell), `boot_longtask_count`, `boot_longtask_max` via PerformanceObserver. Keep legacy nav-start totals for waterfalls. Overall typecheck/tests still sink via existing value column.

## v0.18.133 — 2026-07-23

### Performance
- **Inbox RUM boot marks for FCP diagnosis (BORD-995 remaining instrumentation).** Wire client emissions for allowlisted metrics that already pass both RUM layers (route + DB adapter) but had zero call sites: `shell_rendered`, `list_rendered`, `conversation_open`, `thread_shell_rendered`, `thread_hydrated`, `cache_paint`. Each mark carries `total_ms` from navigationStart (same clock as `inbox_mount`) so waterfalls vs FCP / `inbox_mount` are possible. Keep existing `inbox_thread_direct_fetch` / `inbox_thread_state_apply` and also emit `thread_hydrated` when messages apply. Once-per-page-view guards for shell/list; once-per-conversationId for open/shell/hydrated/cache_paint. Gate flooding `inbox_render_model` (~0ms median) to duration ≥ 8ms or ~1% sample.

## v0.18.132 — 2026-07-22

### Fixed
- **Inbox template header images blank when Meta media ids expire (BORD-999).** `/api/inbox/messages/:id/template-header-image` now selects durable `media_*` columns (cache-on-read was unreachable), prefers payload `headerImageUrl` / `image.link`, and when Graph media GET fails falls back to the approved template IMAGE `header_handle` CDN sample — then writes the bytes into the object store so subsequent reads never hit Facebook again.
- **Assets route bucket name is env-overridable.** Settings asset uploads resolve `STORAGE_BUCKET_ASSETS` (default `workspace-assets`) instead of a hard-coded string, matching the env-repointable media plane.

### Features
- **Unified object-storage driver surface for self-host repointing.** `@repo/storage` accepts `STORAGE_DRIVER` (`s3_compatible` default | `aws_s3` | `vercel_blob` reserved), `STORAGE_FORCE_PATH_STYLE`, and logical bucket env vars (`STORAGE_BUCKET_MEDIA` / `_ASSETS` / `_ATTACHMENTS`). Railway+MinIO, AWS S3/R2/Supabase S3 re-point via env with one code path. Documented in `SELF_HOSTING.md` + `apps/app/.env.example`.

### Tests
- Template-header route: durable URL + template-sample fallbacks, store cache hit unchanged.
- `mapMessageRow` prefers durable `media_*` columns over the proxy URL after write-back.
- Storage key/driver helpers + assets route mock for `resolveAssetsBucket`.

## v0.18.131 — 2026-07-22

### Fixed
- **Worker realtime capacity under campaign/status storms:** convert the configured `WORKER_FAST_LANE_RESERVED` loops from “anything except slow LLM work” into a true realtime lane. The new atomic `claim_next_realtime_outbox_job` RPC admits inbound/user-preference webhooks, non-campaign transactional sends, and reactions while excluding delivery-status receipts and campaign/batch template traffic regardless of numeric priority. The Realtime wake-up path uses the same picker. This prevents the 2026-07-21 failure mode where 4,000 campaign template jobs activated at priority 5 preempted priority-10 inbound/reply work, then generated a status storm; observed inbound queue waits reached 4–9 minutes, one deterministic acknowledgement waited 9m50s, and GBCA work stayed downstream/unclaimed.
- **Campaign activation/priority database guard:** transactional migration `20260721000000_outbox_realtime_lane_campaign_guard.sql` enforces the canonical priority-40 floor for campaign-owned template dispatch, fails closed on malformed/cross-workspace/inactive campaign references, cancels eligible sends when a campaign becomes inactive, and suppresses retries of already-leased sends after pause. Standalone migration `20260721000001_outbox_realtime_lane_index.sql` builds the realtime partial index concurrently without wrapping unrelated DDL/DML. Historical terminal evidence and legacy `batchKey`-only QA sends remain valid. **Rollout order is mandatory: apply both migrations before deploying the worker**, because reserved worker loops call the new RPC.

## v0.18.130 — 2026-07-22

### Fixed
- **Pause Robot Full STOP (BORD-998).** Primary Pause Robot click now pauses forever (`infinity`) instead of 10 minutes; the dropdown still offers 10m / 60m / forever. Optimistic pause applies immediately, while envelope refresh waits for PATCH confirmation so a raced list/envelope payload cannot clobber sticky pause.
- **Sticky `robotPausedUntil` merge.** `mergeConversations` preserves a local active pause when an incoming envelope is less-paused (null/expired/omitted), matching the activeFlags undefined-keep pattern so Full STOP survives concurrent refreshes.
- **Cancel in-flight GBCA draft on pause.** Pausing cancels browser-side draft streams via `cancelGbAgentDraftRun`, clears untouched AI seed/amber (keeps genuine operator-typed text), and fails-closed so late `commitDraftBody` / DWM `onDraftReady` cannot reseed the composer after cancel.
- **No pending-draft reseed while paused.** `fetchPendingDrafts` skips composer seed + amber while the conversation is robot-paused; pause_robot API best-effort expires pending `message_drafts` (`reason: robot_paused`) so offline drafts cannot flood back on refresh.
- Worker/webhook pause gates are **unchanged** — this is inbox Full STOP UX + client flood hardening.

## v0.18.129 — 2026-07-21

### Performance
- **Inbox SSR conversation page cut 200 → 60 (BORD-995).** The `/inbox` SSR shipped `INITIAL_INBOX_PAGE_SIZE = 200` conversations (~211 KB serialized on production data) parsed + hydrated before first paint, keeping FCP p75 ≈ 4 s even after the template-components payload was dropped. The initial page is now 60 conversations (~63 KB, −148 KB) — still a full first viewport of threads — with the keyset load-more sentinel + Dexie warm cache (BORD-812) paging the rest. `hasMoreInitialInboxConversations` reads the shared constant on both server and client, so the sentinel re-arms correctly at the smaller size with no further change.
- **Inbox template menu lazy-load — components jsonb dropped from the SSR payload (BORD-995).** The `/inbox` SSR shipped full `components` jsonb for every template (~158 KB across 100) even though that heavy field is only read when an operator opens the template dialog; the composer menu (group/sort/visibility) only needs the light columns. The SSR now fetches a SLIM menu (`listTemplateMenu` — id/name/pretty_name/category/locale/status/variables/preview/last_synced_at/workspace_display_order/workspace_hidden), cutting the template portion of the RSC payload ~68% (158 KB → 50 KB on production data). When the operator opens the template dialog, the client fetches that one template's `components` on demand from the new operator-scoped `GET /api/inbox/templates/[templateId]/components` (any active workspace member; the composer is not template-management) and caches it per template id. Adds `fetchTemplateMenuForWorkspace` + `fetchTemplateComponentsForWorkspace` to `@repo/database` and merges cached components into the dialog's template prop.
- **Inbox GB-Agent access gate resolved server-side (BORD-994, BORD-PERF a2).** The Pause Robot control and all GBCA chrome were gated behind a client mount-time fetch to `/api/inbox/gb-agent/access`, which recomputed its answer from `getSettingsOverview(workspaceId)` — the same query the inbox page already runs in SSR. The client was re-fetching a value the server already knew on every navigation, adding a render-blocking waterfall before the button could paint. The gate is now resolved in the inbox page SSR (`resolveGbAgentInboxAccess`: connector-configured check from the already-fetched settingsOverview + three parallel mode decisions, failing closed on error) and passed to `InboxWorkspace` as `initialGbAgentAccess`; the mount fetch is skipped when SSR provided it (retained as a fallback for non-SSR mounts). Pause Robot / GBCA chrome now paint on first commit with no network round-trip, no hidden→shown flash, and one duplicate `getSettingsOverview` query eliminated per load. Server enforcement of `robot_paused_until` in webhook/worker is unchanged — this is UI-visibility only.

## v0.18.128 — 2026-07-21

### Fixed
- **Inbox crash: `QuotaExceededError` from the `switchbord-inbox` persist blob (BORD-996).** v0.18.116 moved composer drafts to IndexedDB, but production on v0.18.127 still crashed for wedged browsers via `clearDraft` → persist `setItem` → `QuotaExceededError` unwinding React's commit phase. Two residual causes: (a) browsers already at the ~5 MB cap throw on every `setItem` — even a smaller replacement, since the browser needs headroom during the write — so the v0.18.116 blob-shrink never landed for exactly the browsers that needed it; (b) the persist `setItem` was unguarded. The persist storage adapter is now guarded: on quota failure it retries once with a slim filters-only blob (small enough to succeed in a wedged browser, breaking the wedge) and swallows any storage failure instead of throwing into the render tree; `getItem`/`removeItem` are guarded too. The remaining unbounded persisted maps (`draftSeeds` carrying full AI-draft bodies, `softDeletedMessageIds`) are FIFO-capped at 500/1000 entries at both the mutation site and `partialize`, so the blob can never approach the quota again. Regression tests cover the wedged-browser path end-to-end through the real store and the eviction caps.

## v0.18.127 — 2026-07-21

### Fixed
- **Inbox Bio pane desktop re-hydration on conversation switch.** When the operator kept the Bio/Contact drawer open and clicked a different conversation in the list, the pane silently kept the previous thread's list-envelope data (`clientContext` and `contactContextRows` stripped as `undefined` by the list path) and rendered only the basic Profile/Orders/LTV/Tags rows — no Travio client card, no workspace contact attribute rows. #1554 (v0.18.99) wired hydration to the toggle click only, so the gap hit every already-open-pane conversation switch on desktop. Mobile had this right via `handleOpenContact`. The fix adds a desktop `useEffect` keyed on `(isContactPaneOpen, selectedConversation?.id)` that ref-guards exactly one `hydrateConversationDetail` call per (pane, id) pair, so selecting a new conversation with the drawer pinned now fetches the full detail payload and the Travio/context cards render as expected. Adds a source-contract regression test.

## v0.18.126 — 2026-07-19

### Features
- **Inbox Pause Robot:** operators with GB-Agent access get a prominent split-button control on the open chat header (desktop + mobile) to silence per-conversation autonomous GBCA / `agent.run` replies for 10 minutes, 60 minutes, or until Unpause (`infinity`). The conversation list shows a pause icon while active. Mute and Pause Robot remain independent fields.
- Migration `20260719000000_conversation_robot_paused_until.sql` adds `conversations.robot_paused_until` (same `timestamptz` + `infinity` convention as `muted_until`). **Not auto-applied** — apply manually in Supabase before relying on the control in prod. Generated DB types may lag; adapters cast `(admin as any)` like other additive conversation columns.
- Enforcement: webhook does not enqueue `connector.proactive_draft` or channel `agent.run` while paused; worker proactive-draft runtime skips claimed jobs with a clear summary; `agent.run` runtime also short-circuits when paused; auto-send re-checks pause before accept/send (fail-closed). Pause cancels pending proactive draft jobs and pending `agent.run` jobs for that conversation (best-effort). Manual Draft-with-me remains allowed. Campaign-responder draft path remains draft-only and is a follow-up for full silence.

## v0.18.125 — 2026-07-16

- **fix(inbox):** Remove the pulse-bar thread skeleton that flashed on chat open. Opening a conversation no longer swaps the pane into 12–24 animate-pulse placeholders; warm re-opens paint the cached ordered history immediately, cold opens show the real 0–1-row list preview (or an empty pane) until the ordered window replaces it in one commit. The BORD-812 scroll-intent 0/1→N materialization keeps anchoring to bottom/restore, so the original 1→N top-fill reflow does not return.

## v0.18.124 — 2026-07-16

- **fix(telemetry):** allow the live `captureInboxPerformance` custom marks (`inbox_mount`, `inbox_render_model`, `inbox_thread_direct_fetch`, `inbox_thread_state_apply`) through BOTH RUM allowlists (ingest route + DB adapter). `inbox_mount` was route-allowlisted in v0.18.94 but still dropped by the adapter, so the block-vs-bg-tab FCP diagnostic never produced a single row for a full week; only Web Vitals ever landed. Sync both lists, regression-test both layers, comment the dual-list trap so the next mark cannot silently disappear again.

## v0.18.123 — 2026-07-16

- **fix(gb-agent/db):** Unblock GB-Agent settings saves for autonomous response depths above 3. v0.18.118 raised the UI/API/worker depth ceiling to 1–25 (dropdown: 1,2,3,4,5,10,25) but never migrated the Postgres CHECK on `gb_agent_workspace_settings.proactive_draft_auto_send_max_depth`, which stayed at `between 1 and 3`. Choosing 10 therefore failed the upsert with `gb_agent_workspace_settings_proactive_draft_auto_send_max_check` (23514) and the settings route returned `gb_agent_settings_update_failed`. Migration `20260716000000_gb_agent_autosend_depth_ceiling_1_25` replaces the CHECK with `between 1 and 25` so the range matches the already-shipped app. NOTE: Supabase migrations are not auto-applied — must be run against prod before depth 4/5/10/25 can be saved.

## v0.18.122 — 2026-07-14

- **fix(gb-agent/worker):** Preserve canonical `gbviaggi.it/book/<slug>` checkout URLs in the worker's connector-payload redaction (BORD-944 Defect B — the real root cause of the residual GBCA `unsafe_active_inquiry_context` human_review trips). The `@repo/domain` payload builder already masks `/book` URLs before phone-redaction, but the worker's `redactConnectorText` ran a SECOND redaction pass over the normalized request (including `activeInquiry.transcriptText`) with no such protection. A `/book` slug carries phone-shaped date/occupancy digit runs (e.g. `porto-rhoca-19-26-7-26-2ad-946`), so that second pass mangled GB's own preventivo link into `porto-rhoca-[redacted]ad-946` — a non-canonical URL that GBCA's checkout-fabrication guard then flagged, forcing the conversation to human_review. Proven on prod via runtime diagnostic: the structured message body arrived clean while `transcriptText` carried the corrupted URL. Fix applies the same mask-redact-restore technique to `redactConnectorText`; genuine phone/email/secret redaction is unchanged. Regression test added.

## v0.18.121 — 2026-07-14

- **fix(gb-agent/inbox):** Enforce "at most one pending GBCA draft per conversation" as a hard DB invariant (BORD-944 Defect A). Root cause of amber pile-up re-growth: Fix A's finalizer supersede (`recordConnectorDraftRunInSupabase`) was a non-atomic SELECT-then-UPDATE, so two parallel worker lanes drafting consecutive inbounds for the same conversation each saw no prior pending row and both inserted → stacked amber drafts (`superseded_by_newer_draft` never fired at runtime). Adds a partial unique index `ux_message_drafts_one_pending_per_conversation` (migration collapses existing pile-ups first, then builds the index); the finalizer now catches a violation of that index, expires the racing prior pending draft, and retries the insert once so the newest draft wins and exactly one pending row survives. New adapter regression test simulates the race.

## v0.18.120 — 2026-07-13

- **feat(gb-agent/inbox):** Workspace-wide bulk **"Retry failed GBCA responses"** operator action. A new "Operations / Maintenance" card in the GB-Agent settings panel (behind a confirm dialog) lets an operator, in one click, sweep the active workspace's GBCA failure backlog: **REDs** (failed `responder_runs` with no draft) are re-generated by enqueuing a fresh `connector.draft_run` job, and **AMBERs** (pending `route='draft_reply'` GBCA drafts) are accepted+sent via the DB-owned `accept_message_draft_for_dispatch` RPC. Hard exclusions never touched: `human_review`, `opt_out`, and any run with safety `blocked_reasons` (injection/unsafe); the accept RPC remains the final guard (refuses human_review + opted-out contacts internally). Per-invocation cap of 500 per class. New sibling API route `…/gb-agent/retry-failed` (auth via `requireDeveloperConfigAccess` + `getGbAgentAccessDecision`, mirroring the settings route). Returns counts `{redsRegenerated, ambersAccepted, blocked:{opted_out,human_review,other}, skipped}`, surfaced in the success toast.
- **fix(gb-agent):** RED re-generation folds a per-invocation **retry nonce** into the outbox `dedupe_key` (`connector-draft-run:retry:<sha>`) so a retry cannot silently no-op against the original failed run's key (`ON CONFLICT DO NOTHING`).
- **i18n:** `settings.gbAgent.operations.*` keys added across all 7 locales (en, it, de, fr, pt, es, zh).
- **test(database/app):** 11 adapter tests (unique retry dedupe key, RED regeneration via callback, AMBER accept, human_review/opt_out/no-draft/non-GBCA/safety-blocked exclusion, opted-out/human-review/other refusal mapping) + 8 route tests (401/403, access-denied, invalid payload, connector-not-configured, happy-path counts, regenerate wiring).

## v0.18.119 — 2026-07-13

- **fix(gb-agent/inbox):** Enforce an "at most one live AI draft per conversation, and none once a human has replied" invariant so the `/inbox` conversation list stops accumulating stale amber (pending-draft) chats. Two lifecycle gaps caused a large pile-up on prod (19,941 pending drafts): (1) when a human operator replied, the existing `cancelPendingProactiveDraftsInSupabase` only cancelled *queued* `outbox_jobs` — it never touched an already-staged `message_drafts` row, so the chat stayed amber forever after the human handled it; (2) the connector finalizer inserted a fresh pending draft per inbound without retiring the prior one(s), leaving 10–20 stacked drafts on some conversations. New `expirePendingConversationDraftsInSupabase` adapter flips every still-pending draft for a conversation to `status='expired'` (already allowed by the CHECK constraint) while **merging** (never clobbering) an audit marker into `metadata` (`expiredReason`, `expiredAt`). Wired best-effort into (a) the human-reply outbound send path (`reason='human_reply_takeover'`) and (b) the finalizer immediately before a new draft lands (`reason='superseded_by_newer_draft'`). Because the amber tint keys purely off `status='pending'`, expiring clears the amber with zero UI change.
- **chore(database):** One-time backfill migration `20260712000000_expire_stale_gbca_drafts.sql` (idempotent, `pending`-only, metadata-merging) that (a) expires drafts where a human already replied and (b) collapses per-conversation pile-ups to the newest draft. Applied to prod: 3,296 stale + 9,321 superseded = **12,617 amber drafts cleared** (pending 19,941 → 7,324); verified 0 conversations with >1 pending draft and 0 pending drafts with a later human reply.
- **test(database):** New coverage for `expirePendingConversationDraftsInSupabase` (expires all pending + metadata merge, respects `exceptDraftId`, conversation-scoped, idempotent no-op), plus send-path human-takeover and finalizer-supersession tests; extended the fake Supabase harness with `.neq()`/`.like()`/awaitable `.update()`.

## v0.18.118 — 2026-07-13

- **feat(gb-agent):** Raise the GBCA draft-answer length ceiling from the WhatsApp text-body limit (4096) to a generous 32,000-char safety bound in both connector paths — `connectorDraftSchema.body` (queued/`draft_run`) and `replyDraftSchema` (responder/full-agent output). GBCA answers are for operator **review** in the composer; a long multi-proposal reply (e.g. a regional price sweep) previously failed schema validation and the draft never appeared. The outbound **send** is still bound by Meta's hard 4096-char limit at `sendMessageSchema.body` (unchanged) — a long draft is the operator's to trim/split before sending. 32,000 is a fail-closed ceiling, not an unbounded string.
- **feat(gb-agent):** Widen the "Autonomous response depth" (auto-send-first continuation) selector from 1/2/3 to **1, 2, 3, 4, 5, 10, 25**. Raised the ceiling consistently across all four enforcement points: the settings API validation (`MAX_AUTO_SEND_MAX_DEPTH`), the worker auto-send gate clamp, and the DB-adapter normalizer (`normalizeProactiveAutoSendMaxDepth`), plus the domain type doc. Higher depth lets a longer no-human-intervention chain auto-send instead of stalling into amber drafts once the old cap of 3 was hit.
- **chore(i18n):** Replace the fixed `autoSendMaxDepthTwo`/`autoSendMaxDepthThree` keys with a single interpolated `autoSendMaxDepthOption` (`{count} responses`) across all 7 locales; `autoSendMaxDepthOne` ("first reply only") is retained. Key parity verified.
- **test(domain/database):** New regression tests — a >4096-char GBCA draft answer now validates (and a >32,000 body still fails closed); the auto-send-max-depth adapter accepts 25 and clamps stored values above it.

## v0.18.117 — 2026-07-11

- **fix(database):** `responder_text_edit_distance` (the Slice 4 telemetry helper that measures how much an operator edited a draft before sending) ran its full O(n·m) Levenshtein DP loop even when the two inputs were byte-for-byte identical — the overwhelmingly common case, since 100% of accepts in the prior 24h had `edited=false`. Measured live: a single call on two identical 1,866-char strings took **82.87 seconds** of pure execution time. `accept_message_draft_for_dispatch` calls this function on every accept, so accepting any sufficiently long, unedited draft could hang the whole accept transaction well past most client/proxy timeouts — a real, severe, and previously invisible contributor to drafts staying stuck pending. Added an O(1) early return for identical inputs; verified live: the same call now takes 0.776ms (a ~106,700× speedup), and non-identical inputs are unaffected (`kitten`/`sitting` still correctly returns 3). (BORD-944-OPS.)
- **feat(inbox/gb-agent):** The "Why this needs human review" trip card now surfaces `blockedActions` — the specific policy rules that fired (e.g. `no_customer_visible_echo`, `no_fake_checkout_url`, `no_secret_or_raw_phone_passthrough`) — for the `unsafe_customer_context` trip shape, which carries no `trippedCheck` and was previously silently dropped by the trip parser. This trip is 45% of all human_review runs (tied with `unsafe_active_inquiry_context` as the two dominant trips, together ~90% of amber cells), so this closes the single largest remaining observability gap from BORD-944/v0.18.110.
- **chore(i18n):** New key `gbAgentHandoffTripBlockedActions` added to all 7 locales (English placeholder pending translation).

## v0.18.116 — 2026-07-11

- **fix(inbox):** Stop the per-conversation composer draft map from crashing `/inbox` with `QuotaExceededError` for long-lived operator browsers. Drafts now live in a new dedicated IndexedDB database (`switchbord-inbox-drafts`) with the same Dexie open-failure recovery pattern as the conversation/message cache, while the localStorage persist blob shrinks to the small slices (filters / template selections / soft-deletes / draft seeds) that were never at risk. `setDraft` and `clearDraft` mutate the in-memory map synchronously (so React renders exactly as before) and fire-and-forget the Dexie write with `.catch(() => {})`, so a quota or open failure can no longer throw into the commit phase. A one-shot legacy-blob migration consumes any existing `state.drafts` from localStorage on the next page load, copies them into IDB, and strips them from the localStorage blob on the next persist write. Race-safe: drafts the user types during the rehydrate window win over the loaded map.
- **test(inbox):** 21 unit tests for the new `inbox-drafts-store` module (Dexie open-failure recovery, in-memory fallback, partialize omits drafts) plus 6 tests on the rehydrate path covering the legacy migration, IDB-wins, in-progress-typing-during-rehydrate, corrupt-blob resilience, and the import-loop skip rules.

## v0.18.115 — 2026-07-11

- **fix(database):** `accept_message_draft_for_dispatch` computed its Slice 4 audit-hash telemetry by casting draft content directly to `::bytea`, which invokes Postgres's escape-format bytea *text* parser rather than a UTF-8 byte encode. Any draft body containing a literal backslash that isn't a valid octal escape — e.g. markdown-escaped star ratings like `4\*`, `5\*` (common in GB Viaggi's Italian hotel-rating drafts) — threw `22P02: invalid input syntax for type bytea` and aborted the entire accept call, permanently stuck-`pending`-ing the draft. This affected the real Accept button in the UI, not just automated call sites. The two hash computations now use `convert_to(text, 'UTF8')`, which always succeeds for any text value; every other guard, eligibility check, and telemetry column is unchanged. (BORD-944-OPS.)
- **test(database):** New migration regression test asserting the fixed hash expression, and pinning every previously-shipped accept-RPC guard (human_review hard-block, workspace-membership check, auto-send duplicate guard, stale-sibling supersession, send-eligibility gates, grants) so a future migration can't silently regress them.

## v0.18.114 — 2026-07-11

- **perf(inbox):** Replace wide `messages.*` reads on inbox list previews, CTWA attribution scans, message delta/history pages, and selected-conversation hydration with explicit, shared message projections. Rendering-critical payload and media fields remain available while transcript, search-vector, and unrelated columns no longer cross the PostgREST boundary.
- **test(database):** Apply the real selected-column projection in the Supabase fake and verify required Flow/media metadata, tenant/conversation scoping, and canonical projection contracts.

## v0.18.110 — 2026-07-11

- **feat(inbox/gb-agent):** Every amber "human review" handoff card now shows a **"Why this needs human review"** section carrying the GBCA safety-trip identifier (e.g. `draft-stream-safety:unsafe_active_inquiry_context`, which is 94% of all amber cells), the human-readable reason, the tripped check, and the boundary badge. The trip is parsed from the first `type === "connector"` evidence entry's JSON `quote` (`{reason, boundary, trippedCheck}`) — a shape the previous handoff-packet parser silently dropped, so operators saw no granular reason for 6,894 human_review runs. (Audit: BORD-944 / BORD-938.)
- **feat(inbox/gb-agent):** The conversation bot-status icon now surfaces the handoff reason in its hover tooltip (and `aria-label`) on amber cells, so an operator can hover a stuck cell and immediately read the GBCA reason instead of the generic "GB-Agent draft".
- **test(worker):** Add an A1 regression guard proving the `human_review` branch flows through the same success-path `recordConnectorDraftRunInSupabase` call as `draft_created`, so worker-measured GBCA latency (`responder_runs.latency_ms`) is populated for amber rows — letting us distinguish sub-second safety refusals from multi-minute GBCA hangs. (The success-path latency plumbing already shipped in #1302; this locks the amber-path behavior.)
- **chore(i18n):** New keys `gbAgentHandoffTripTitle`, `gbAgentHandoffTripReason`, `gbAgentHandoffTripCheck`, `gbAgentStatusTooltip` added to all 7 locales (English placeholders pending translation).

## v0.18.109 — 2026-07-11

- **fix(inbox):** Responder-authored composer drafts now retire automatically once the matching GB Agent response lands, and an untouched generated draft clears when a later customer message makes it stale. Draft provenance is persisted per conversation across reloads, while any operator edit immediately detaches that provenance and is never erased.
- **feat(inbox):** Add a light-red Eraser control immediately beside **Draft with me** at the composer footer. It clears the browser-local draft, generated-draft provenance, reply target, and amber state without changing the conversation or server-side pending draft.
- **fix(gb-agent):** Include the triggering inbound message ID in the pending-draft inbox projection, allowing stale-draft detection to distinguish the message a reply answered from a newer customer follow-up.

## v0.18.108 — 2026-07-11

- **fix(gb-agent):** Operators were seeing per-conversation "thinking" cells stay violet for 30+ minutes during autosend / Draft-with-me generation runs. The 240s per-call GBCA timeout was hard-coded in the worker and the only path to retire the violet cell was the realtime `connector_draft_run_failed` broadcast, so a missed broadcast (realtime drop, backgrounded tab) could keep the cell open indefinitely. The per-call timeout is now per-workspace (`proactiveDraftGenerationTimeoutSeconds`, default 300, range 30–600) and the outbox retry cap is also per-workspace (`proactiveDraftGenerationMaxRetries`, default 3, range 0–6); both surface in the GB-Agent settings panel. The app now also writes a `startedAt` + `timeoutMs` into the per-conversation run store on the `connector_draft_run_started` broadcast and runs a client-side self-timeout that flips the cell red if the worker's `failed` broadcast is missed — bounded by the workspace's per-call timeout × (retries + 1) + 30s grace. A new `supabase/migrations/20260711100000_gb_agent_proactive_generation_timeout.sql` migration adds the two columns; worker surfaces a structured `[proactive-draft] generation timed out` log on retry exhaustion with `workspaceId`, `conversationId`, `attempt`, `maxAttempts`, `timeoutMs`, `maxRetries`, and the truncated `reason`.
- **test(worker/database/app):** Adds 14 new tests across `@repo/domain` (clamp helpers), `@repo/database` (queue max_attempts + payload forwarding), `worker` (timeout override), and `@repo/app` (settings panel rendering + PATCH payload); updates 3 existing test factories to include the new defaults so the prior `proactiveDraftAutoSendAllInbound` and customer-travel-context tests still pass. The full database suite (736 tests) and worker suite (127 tests) pass.

## v0.18.107 — 2026-07-11

- **fix(webhooks):** Stop rewriting the same channel row for every inbound Meta signal. Webhook channel discovery now returns the canonical active route when present, inserts only on first discovery, and resolves duplicate/lock-timeout races by rereading the committed owner. This removes the steady-state `channels` upsert that produced PostgREST 500 / PostgreSQL 55P03 lock-timeout bursts.
- **fix(worker):** Bump the worker build marker so Railway deploys the database-adapter runtime change rather than reusing a package-only bundle.

## v0.18.106 — 2026-07-11

- **fix(inbox):** Correct conversation-list anchoring when realtime activity reprioritizes work above an operator who has scrolled down. The virtualized list now retains the actual visible row and its pixel offset—not merely its item index—detects promotions above it even if the first list row is unchanged, and does not show the return-to-newest affordance for an operator’s own filter/view change.

## v0.18.105 — 2026-07-11

- **fix(database):** Serialize canonical Meta phone-number routing claims at the database boundary. The channel-routing trigger now takes a transaction-scoped advisory lock per Meta phone ID, locks existing ownership records including inactive rows, and rejects cross-workspace reassignment rather than resolving concurrent webhook discovery by overwriting the canonical route.

## v0.18.103 — 2026-07-11

- **fix(inbox):** Replace the layout-shifting realtime reconnect banner with a fixed, emerald `RefreshCw` indicator at the page's top right, rotating at 90 RPM and disappearing as soon as the connection is healthy. Offline remains explicit without moving any inbox panes.
- **fix(inbox):** Keep an operator's visual place in the virtualized conversation list when newly active work is reordered above it. A 30px emerald circular up-arrow now floats over the list only while newer conversations are waiting above; selecting it returns smoothly to the current top.

## v0.18.102 — 2026-07-10

- **feat(inbox):** Add durable, workspace-scoped inbox flag rules. Administrators can configure a safe-palette “chat contains” match in Settings → Inbox; PostgreSQL activates matching inbound conversations without clearing the flag on later non-matching messages. Active flags are hydrated into inbox rows, tinted by their selected color, sent to the top, and can be explicitly cleared from either desktop or mobile conversation actions. A later matching inbound chat reactivates a cleared flag.

## v0.18.101 — 2026-07-09

- **fix(worker):** Bound Supabase Realtime outbox wakeups so webhook/campaign insert storms can no longer bypass `WORKER_DISPATCH_CONCURRENCY` and the fast/slow lane reservations. Realtime remains a latency hint, but bursts are coalesced into at most one extra worker cycle at a time; the polling loops remain the scheduler that preserves lane guarantees. This prevents priority-10 webhook/status traffic and priority-30 campaign dispatches from spawning hundreds of unrestricted claims while priority-55 GB-Agent proactive drafts are limited to the slow lane.

## v0.18.100 — 2026-07-08

- **feat(gb-agent):** Add an explicit YOLO auto-send mode for GB-Agent proactive replies. Workspaces can now keep the normal auto-send-first behavior for Flow completion / keyword / continuation triggers, or separately opt into sending successful plain `all_inbound` drafts automatically without operator review. The dangerous mode is off by default, visible as a warning-styled settings toggle, and still preserves the existing hard stops: `human_review` handoffs never send, non-pending/non-`draft_reply` drafts never send, duplicate/race checks stay inside the draft-accept RPC, the human-operator suppression window still applies, and the global worker kill switch can still disable auto-send. Adds the additive `proactive_draft_auto_send_all_inbound` workspace-setting column and regression coverage for both draft-only and YOLO all-inbound paths.

## v0.18.99 — 2026-07-08

- **fix(inbox):** Restore rich client/contact context in the `/inbox` Bio pane for ordinary list-selected conversations. The fast selected-thread pipeline intentionally keeps targeted refreshes `envelopeOnly=1`, which protects PII and avoids heavy detail hydration on every click — but it also meant GB/Travio `clientContext` and workspace-defined `contactContextRows` only appeared for deep-linked/SSR-detail conversations or already-preserved rows. Opening the desktop Bio drawer or mobile Info pane now triggers a selected-detail fetch from the existing full-detail conversations endpoint and merges it back into local state, while list/envelope/cache paths remain stripped.

## v0.18.98 — 2026-07-08

- **fix(inbox):** Prevent selected chat threads from showing stale or missing recent messages after operators switch away and back. The thread renderer now treats IndexedDB/Dexie as a warm-history source only when it is scoped to the currently selected conversation, then overlays the selected React-state rows so realtime-applied inbound messages and optimistic outbound sends cannot be hidden by an older cache snapshot while the realtime→cache bridge is off or lagging. The live-cache hook now returns scope-aware state and synchronously exposes an empty loading frame on conversation changes, eliminating the one-render window where the previous conversation's cached rows could appear under the new selection. The selected-thread sync freshness gate also bypasses its 5s skip when the selected envelope's `lastMessageAt` is newer than the cache watermark, forcing `/messages` delta catch-up for newly arrived rows.

## v0.18.97 — 2026-07-08

- **fix(gb-agent):** Restore auto-response after a two-part regression that stopped GB-Agent replying to new inbound messages since 2026-07-07 evening. **(1) Trigger-mode classification trap:** switching a workspace's proactive-draft trigger mode from `flow_completion` to `all_inbound` (done via the settings UI at 18:03Z to widen draft coverage) silently KILLED auto-send: `resolveProactiveTriggerReason` blanket-labelled every inbound "all_inbound" — including genuine WhatsApp Flow completions and keyword matches — and the worker's auto-send gate (b) hard-blocks that reason. Now `all_inbound` mode is a strict superset of `flow_completion` mode: Flow completions still classify `flow_completion`, keyword matches still classify `keyword` (both auto-send-eligible), everything else remains draft-only `all_inbound`. The continuation resolver likewise now operates in `all_inbound` mode (with the webhook adapter consulting it to upgrade eligible plain-text replies) so autonomous chains survive the mode switch. **(2) Queue starvation:** the outbox claim picker is strict `(priority ASC, scheduled_at ASC)`; a Meta-rate-limited quote-recovery campaign kept ~1.6k `message.dispatch` jobs (priority 30) perpetually eligible from 08:08Z, so priority-55 `connector.proactive_draft` jobs were NEVER claimed — 1,523 pending with zero attempts, GB-Agent fully silent for 6 hours. Ships the symmetric counterpart of the existing fast-lane: migration `20260708170000_claim_outbox_job_slow_lane` adds `p_include_job_types` to `claim_next_outbox_job`, and `WORKER_SLOW_LANE_RESERVED` (default 0; prod 3) reserves the last N worker loops to claim ONLY slow LLM job types, guaranteeing draft capacity under any backlog shape. Ops mitigations already applied to prod: stale starved jobs cancelled, fresh ones bumped ahead of the campaign backlog, campaign dispatch re-tiered to priority 60 (behind drafts, per the documented TEMPLATE_DISPATCH intent), trigger mode restored to `flow_completion`, migration applied, `WORKER_SLOW_LANE_RESERVED=3` set on Railway.

## v0.18.96 — 2026-07-08

- **chore(release):** Publish a release-only patch bump on top of the current green mainline so the app shell version, root release ledger, website changelog, and eventual git tag all advance together after the latest inbox/settings stabilization merges. No runtime code changes.
- **ops:** Preserve the current production-ready state: canonical Vercel app/api/web deployments are green, the GB-Agent additive settings migration is present in production, and the noisy stderr shown in recent build logs is expected negative-path test output rather than a failing assertion.

## v0.18.95 — 2026-07-08

- **feat(inbox):** Add a workspace-level Wildix click-to-call integration. Admins can configure the Wildix WMS domain + Vault-backed `wildix-wms-token`, then toggle the integration from Settings → Integrations → Wildix. When enabled, direct-conversation phone numbers in the `/inbox` chat header and contact bio pane become one-click Wildix call buttons.
- **security:** The WMS token stays server-side in workspace Vault; `/api/integrations/wildix/calls/originate` derives workspace + operator identity from the authenticated session, requires a confirmed operator email, binds the requested call destination to the workspace-scoped visible conversation phone number, rejects group/arbitrary destinations before reading the token, resolves the operator's Wildix extension by exact email through the PBX colleagues endpoint, and fails closed on missing/ambiguous matches before calling `call-control/make-call`.
- **test:** Adds route and component coverage for secret-safe settings persistence, credential-query rejection, disabled-integration no-op behavior, exact-email extension resolution, visible-number call launch, arbitrary-destination rejection, group-conversation gating, and failed-toggle rollback.

## v0.18.94 — 2026-07-08

- **refactor(inbox):** Phase 1 of breaking up the 6,619-line `inbox-workspace.tsx` "use client" island. (1) Extracted ~1,000 lines of pure, JSX-free helpers (conversation merge/preservation logic, realtime message/status application, cursor-frontier derivation, tab title/subtitle builders, dedup/draft guards, notification record parsing) into a new plain-TypeScript module `inbox-workspace-helpers.ts`; `inbox-workspace.tsx` re-exports the module's public surface so every existing importer (sibling components, lib modules, and all unit tests) keeps importing from `./inbox-workspace` unchanged — fully behavior-preserving (includes v0.18.93's BORD-912/913/914 helper changes, ported into the new module verbatim). (2) First `next/dynamic` usage in the app: `EmojiPicker` (which drags a 1,378-line emoji data table into the bundle), `ImageLightbox`, and `NewConversationDialog` are now code-split (`ssr: false`) in both `inbox-workspace.tsx` and `inbox-mobile-layout.tsx`, with a layout-stable trigger placeholder for the emoji picker — trimming eager JS and hydration work from the `/inbox` critical path. (3) Hardened the stray, currently-uncalled `initPostHog()` in `apps/app/lib/posthog.ts` with `disable_session_recording: true` + `autocapture: false` so an accidental future import can't silently re-enable rrweb session recording (recording starts via async remote config AFTER init, so such a regression would be invisible at boot). No behavior change; all existing tests pass unchanged.
- **fix(telemetry):** The v0.18.92 `inbox_mount` diagnostic mark never landed in `client_performance_events` — the client emitted it, but `/api/telemetry/performance` silently dropped it as out-of-vocabulary (`ALLOWED_METRICS` was never updated). Added `inbox_mount` to the ingest vocabulary so the block-vs-artifact FCP disambiguation can actually produce data.

## v0.18.93 — 2026-07-08

- feat(inbox): unread conversations are never cut off by the recency window — first-page unread overlay query (bounded, deduped, cursor-neutral) with a partial index on unread non-archived conversations (BORD-914)
- feat(inbox): conversation sidebar list is virtualized with react-virtuoso — bounded DOM at any list size, endReached load-more, hydration-safe initial render (BORD-912)
- fix(inbox): broad realtime refreshes no longer collapse the list to the top page — keyset-paged-in conversations below the refresh frontier are preserved (BORD-913)
- fix(inbox): load-more chains past all-duplicate keyset pages (overlay rows below the frontier) so virtualized end-reached never strands paging
- chore(db): shared group-metadata OR filter constant; overlay hydration capped to the pre-existing MAX_KEYSET_LIMIT envelope

## v0.18.92 — 2026-07-08

- **chore(perf-diagnostic):** Emit an `inbox_mount` RUM mark = time from navigation start to the inbox's first client mount/hydration (`performance.now()` inside the mount effect, forwarded to `client_performance_events`). The v0.18.91 rrweb fix did not move `/inbox` FCP (still ~31.5s in RUM), disproving the analytics-blocks-paint hypothesis, and the existing custom marks weren't landing usefully. This mark, compared against the Web-Vitals FCP for the same `page_view_id`, decisively disambiguates a REAL ~30s main-thread block (mark also ~30s) from a backgrounded-tab FCP inflation artifact (mark small while FCP reads tens of seconds) — telling us whether the app is genuinely stalling or whether the alarming FCP is a measurement artifact from tabs opened in the background. Diagnostic-only; no behavior change.

## v0.18.91 — 2026-07-08

- **fix(perf):** Fix a catastrophic ~30-second first paint on authenticated pages (notably `/inbox`). Real User Monitoring (v0.18.90) showed the signature clearly: server TTFB ~40-60ms (instant) but FCP ≈ LCP ≈ 28-38s on good desktop/4g connections — i.e. the browser had the HTML in milliseconds but was blocked from painting anything for ~30s, then painted all at once. Root cause: **two rrweb DOM recorders initialized synchronously in the pre-first-paint window.** `instrumentation-client.ts` runs before hydration on first load, and it called `initializeSentry()` + `initializeAnalytics()` synchronously; PostHog's `defaults: "2026-01-30"` preset enables session recording, and Sentry's `replayIntegration()` installs its own rrweb recorder at init (it must buffer continuously for on-error replay even with `replaysSessionSampleRate: 0`). Both walk/snapshot the large `/inbox` DOM on the main thread at exactly the moment the browser would paint, and the variable stall (28.5s vs 37.9s) is the fingerprint of CPU contention, not a fixed timeout. Three changes: (1) PostHog `disable_session_recording: true` + `autocapture: false` (drops the boot-time DOM scan; event capture is retained); (2) removed Sentry `replayIntegration()` from init (error + console-log monitoring retained; on-error session replay dropped from the boot path — re-add lazily via `Sentry.lazyLoadIntegration` from `requestIdleCallback` if ever needed); (3) `instrumentation-client.ts` now defers BOTH inits to `requestIdleCallback` (3s timeout fallback to `setTimeout(0)`) so first paint + hydration win the main thread, with each init wrapped so one failing can't block the other. Analytics losing the first ~1s of a session is an acceptable trade for a usable inbox.

## v0.18.90 — 2026-07-08

- **feat(perf):** Durable Real User Monitoring (RUM) for page-load performance — we can now query exactly WHERE `/inbox`'s 5-20s load time goes and pin a regression to a release. Vercel Speed Insights gave aggregate percentiles but was not queryable per-route/per-metric over time, so localizing the time (server TTFB vs bundle download vs hydration vs client data fetch) or watching a regression trend was impossible. This ships the three missing layers on top of migration `20260708120000_client_performance_events` (a PII-free, workspace-scoped, append-only store of Web Vitals + custom timing marks): (1) a defensive DB adapter `insertClientPerformanceEvents` (`packages/database`) that maps camelCase→snake_case, caps a beacon at 50 rows, and whitelists metric/unit/rating + clamps `value` + truncates `route` to the migration's CHECK constraints, dropping (never throwing on) invalid rows; (2) a PII-free ingest endpoint `POST /api/telemetry/performance` that resolves the caller workspace via the same `auth()` + `resolveOperatorWorkspaceAccessForRequest` pattern as the inbox media proxy, tolerates `navigator.sendBeacon` bodies (text/plain or JSON), re-normalizes `route` **server-side** (strips query/hash, collapses UUIDs and long numeric ids to `[id]`), drops out-of-vocabulary metrics, and **always returns 204** so telemetry can never error-spam (only a truly unparseable body gets a 400); and (3) a client `<PerformanceReporter/>` (mounted in the root layout inside `AnalyticsProvider`) that collects `web-vitals` onCLS/onFCP/onLCP/onINP/onTTFB plus the existing custom inbox marks (bridged through `captureInboxPerformance`), buffers them with a per-page-view id + coarse device/connection/nav context + app version, and beacons on `visibilitychange`→hidden / `pagehide` / every 15s. Sampled and kill-switchable via `NEXT_PUBLIC_PERF_RUM_ENABLED` (default ON) and `NEXT_PUBLIC_PERF_RUM_SAMPLE` (0..1, default 1.0); `NEXT_PUBLIC_APP_VERSION` is baked from the package version in `next.config.ts` so rows carry a release tag. Operators localize the regression with e.g. `select route, metric, percentile_cont(0.75) within group (order by value) from client_performance_events where created_at > now() - interval '6 hours' group by 1, 2 order by 3 desc;`. Adds adapter + route tests. NOTE: Supabase migrations are not auto-applied — run `20260708120000_client_performance_events` against prod.

## v0.18.89 — 2026-07-08

- **fix(inbox):** Opening a conversation is now fast and correctly ordered. Previously the thread pane painted from React state (`selectedConversation.messages`), which for a clicked (non-deep-linked) conversation starts as the single `created_at DESC` list-preview row and is only replaced after up to **three sequential** network round-trips (a full-envelope refresh whose `hydrateConversationRow` fires 11 parallel sub-queries, plus a `/messages` delta, plus a `/messages` status-reconcile). That produced the 5–10s time-to-first-thread **and** the jarring "latest message shows first, older messages fill in above" top-fill reflow (the 1-row preview rendered as if it were the whole thread, then grew 1→N by prepending). Five targeted changes fix both symptoms without touching the (already-correct) server ordering, cache sort, or Dexie index: **(1)** the thread now paints from the live/IndexedDB cache array whenever the cache is enabled — not only when the `liveQuery` flag is on — so any previously-opened conversation paints its full ordered history instantly from a warm cache (`useLiveConversationMessages` is kept mounted whenever `flags.enabled`). **(2)** On open the initial thread now comes from ONE ordered `/messages` window written to Dexie (which fans out through the liveQuery observable and paints on the first frame); the status-reconcile pass runs detached in the background instead of blocking first paint, and the selected-conversation envelope refresh is now `envelopeOnly=1` so the heavy 11-query message hydration leaves the hot path (existing history is preserved by `mergeConversations`). **(3)** The thread render is gated on the live hook's `status`: while the ordered window is still loading we render a stable skeleton instead of the 1-row DESC preview, so the first non-skeleton frame is the full ascending window — no 1→N prepend. **(4)** The skeleton has a stable count (12, capped at 24, informed by the list-envelope unread hint) and height so the virtualizer's `scrollToIndex(LAST)` target doesn't shift when real same-height items replace the skeletons. **(5)** The scroll-intent effect now reads the SAME `threadMessages` array the renderer paints (it previously read `selectedConversation?.messages`, a different array), so `resolveMessagePaneScrollIntent` fires exactly once on the skeleton→full transition and resolves to `"bottom"`, anchoring correctly on the first real frame. No change to the `scroll-helpers` contract — only the input wiring. Adds tests: live-hook `status` gating (warm→"hit" ordered window, cold→"miss"), and scroll-intent skeleton(0)→full(N) resolving to `"bottom"` (and `"restore"` when a position is remembered).

## v0.18.88 — 2026-07-08

- **fix(inbox):** The chat pane no longer "skips around" as images load (CLS). `ImageBubble` (`message-media.tsx`) previously rendered a fixed 3:2 skeleton and then swapped to an `<img>` with `height: auto`, so any image whose real aspect ratio wasn't 3:2 resized the bubble the instant it loaded — and because the thread is a dynamic-height `react-virtuoso` list, that resize re-measured and shifted every neighbouring message too. The bubble now reserves its box up-front with CSS `aspect-ratio` (seeded from persisted `media.width`/`media.height` when known, else a 3:2 default), captures the image's natural aspect ratio on first load so the box snaps to the true shape with zero further shift, and fills it with `object-cover`. The skeleton/error states now absolutely fill the reserved box instead of setting their own height. Adds optional `width`/`height` to the domain `media` type (populated opportunistically; a backend follow-up will persist intrinsic dimensions at media ingest to remove the one-time first-load ratio snap entirely).
- **fix(inbox):** A late-loading image (e.g. an outbound template header image) no longer steals the operator's scroll position by yanking the pane back to that message. The thread's `react-virtuoso` `followOutput` was the static string `"smooth"`, and Virtuoso invokes `followOutput` on *every* item-size change — not just on new messages — so an image finishing loading (which grows its bubble) re-anchored the viewport unconditionally, even when the operator had deliberately scrolled up to read something else. `followOutput` is now a function (`resolveFollowOutput`) that returns `"smooth"` only when the operator is already pinned near the bottom (reusing the existing 120px `NEAR_BOTTOM_THRESHOLD_PX` via `atBottomThreshold`) and `false` otherwise, so a late media load can never move the viewport unless the user was at the bottom to begin with. Adds regression tests for the gate.

## v0.18.87 — 2026-07-08

- **perf(inbox):** Outbound WhatsApp template messages with a header image now cache that image durably in our object store on first read, so conversation switching serves it from our CDN/object store instead of live-proxying Facebook Graph on every read. `GET /api/inbox/messages/<id>/template-header-image` previously re-fetched the Meta-hosted asset (metadata + binary) from `graph.facebook.com` on *every* view — repeatedly switching conversations re-hit Facebook each time, making `/inbox` slow (and, before a separate timeout fix, occasionally hanging). The route now: (a) on a **cache hit** (the message row already carries a durable `media_s3_key`/`media_url` that is not the proxy self-URL) streams from the object store — or 307-redirects to the store URL — and **never touches Facebook**; (b) on a **cache miss** buffers the downloaded binary (template headers are small, <5MB — same as inbound-media caching), uploads it via the existing `uploadIncomingMedia` helper (`message-media` bucket with `workspace-attachments` fallback), and writes `media_url` + canonical `"<bucket>/<key>"` `media_s3_key` + `media_mime_type` back onto the workspace-scoped message row. Because `mapMessageRow` builds `media` from the `media_*` columns *before* the proxy fallback, subsequent SSR renders emit the cached store URL directly and the browser stops calling the proxy route entirely. No new migration — the `media_*` columns already exist. Meta fetches keep bounded `AbortSignal.timeout` (504 on timeout); all existing auth/validation/error branches (401/403/400/404/502) are preserved. Adds route-level tests proving the cache-hit path provably avoids `graph.facebook.com` and the cache-miss path uploads + writes back.

## v0.18.86 — 2026-07-08

- **fix(gb-agent):** GB-Agent draft generation and autosend no longer break entirely when a recent additive settings column hasn't been migrated to prod yet (deploy-before-migrate resilience). `getGbAgentWorkspaceSettingsFromSupabase` is the first thing every proactive-draft worker job runs; its `SETTINGS_SELECT` hard-selected `proactive_draft_suppress_after_human_reply_minutes` (added in v0.18.77/#1529). If that column's migration (`20260706000000`) hadn't been applied, PostgREST returned `42703 column does not exist`, `selectSettingsRow` threw, and the worker aborted before generating or auto-sending anything — silently killing autosend for every workspace. The settings SELECT is now split into a long-stable core column set plus recent additive columns; on a missing-column error it retries with the core set and `rowToSettings` fills the missing fields from their normalizer defaults (e.g. the 10-minute suppression window). Any unrelated DB error still fails hard. This mirrors the same deploy-before-migrate pattern already used in `user-settings.ts` / `contact-context-rows.ts`, and prevents any future additive-column migration lag from taking down the whole GB-Agent worker path. Adds a regression test simulating the un-migrated prod state. NOTE: the underlying prod fix is still to APPLY migration `20260706000000` — this change makes the missing column non-fatal, it does not substitute for the migration.

## v0.18.85 — 2026-07-08

- **fix(inbox):** The `/api/inbox/messages/[messageId]/template-header-image` proxy (added in v0.18.80 to render outbound-template header images in the thread) no longer hangs and starves inbox rendering. Its two upstream Meta Graph fetches (media metadata + binary download) had no timeout, so when Meta was slow they held serverless compute for up to ~2 minutes each (observed prod: P75 TTFB 8s, tail requests 2m, memory climbing to ~2GB). Because the inbox renders these as lazy `<img>` tags across every open conversation, a burst of hung requests exhausted the shared Vercel function concurrency pool — which in turn stalled the authenticated `/inbox` **SSR** itself, leaving operators stuck on the white loading skeleton. The route now sets `runtime = "nodejs"` + `maxDuration = 15`, gives each upstream fetch its own `AbortSignal.timeout` (6s metadata / 10s download), and returns a fast cacheable `504` on timeout so a slow Meta can no longer pin workers or trigger a retry storm. A broken/slow header image now degrades gracefully to a missing image instead of taking the whole inbox down.

## v0.18.84 — 2026-07-08

- **fix(inbox):** Accepting a GB-Agent draft no longer leaves a permanent ghost "duplicate" bubble in the thread. The optimistic message used the local id `local-draft-<draftId>` while the accept RPC stamps the real outbound row with `client_message_id = 'draft:<draftId>'`; the reconciler only compared literals, so the optimistic AI/queued bubble was never replaced and rendered forever next to the real sent message — making operators believe auto-send had double-fired. `hasClientMessageId` now derives the RPC's `draft:<id>` form from a `local-draft-<id>` local id.
- **fix(inbox):** Accepting a GB-Agent draft now also clears the composer when it holds a *different* (sibling) draft's untouched seeded text — previously the clear only ran when the accepted draft was the seeded one, so a conversation with two proactive drafts kept the stale AI text (with a potentially dead un-suffixed `/book` link) sitting in the composer after send. Operator-edited text is never cleared.
- **fix(db):** `accept_message_draft_for_dispatch` now expires older pending `ai_agent` sibling drafts on the same conversation when a draft is accepted (`expiredReason=superseded_by_accepted_sibling`), for both human and worker auto-send accepts, so stale drafts stop reseeding composers and cannot be semi-duplicate-sent later. Newer pending drafts (answering newer inbounds) survive. Migration `20260708000000` includes a one-time backfill for historical stale siblings. NOTE: Supabase migrations are not auto-applied — run manually against prod.

## v0.18.83 — 2026-07-07

- **fix(gb-agent):** `redactMessageText` no longer corrupts canonical `gbviaggi.it/book/<slug>` checkout links. `SENSITIVE_PHONE_PATTERN` was matching the phone-shaped date/occupancy digit runs inside a slug (e.g. `.../book/porto-rhoca-19-26-7-26-2ad-1chd-10-4531`) and rewriting them to `.../book/porto-rhoca-[redacted-phone]-…`. A corrupted `/book` URL surfaced in the connector `activeInquiry` then tripped GBCA's checkout-link safety guard and forced `human_review` (amber, `pii_boundary_active_inquiry` false-handoff). Redaction now masks canonical `/book/` URLs to unique placeholder tokens before applying the sensitive-pattern replacements and restores them byte-for-byte afterward; only host `gbviaggi.it` paths starting `/book/` are carved out, so real phones in prose (including immediately after a link) are still redacted.
- **fix(gb-agent):** `connectorDraftRunResponseV1Schema` now accepts the optional boolean `reviewRecommended` GBCA legitimately sets to drive the operator "review recommended" warning, and its top-level object is `.passthrough()` (was `.strict()`) so additive GBCA envelope fields can no longer hard-fail drafting. Previously `.parse()` threw `unrecognized_keys: reviewRecommended`, recording the whole draft run failed (`connector_run_failed`, no draft delivered). The request schema and all nested object schemas remain `.strict()`, and the `superRefine` invariants are unchanged.
- **chore(observability):** `recordConnectorDraftRunFailureInSupabase` now populates the existing `responder_runs.error_type`/`error_message` columns from `input.outcome` and `input.reason` on failed connector draft runs, so the classified failure kind and human reason are queryable without digging into `metadata`.

## v0.18.82 — 2026-07-07

- **fix(inbox):** Inbound WhatsApp messages from a contact with duplicate rows for the same `wa_id` no longer silently fail to reach `/inbox`. `upsertInboundContact` loaded the contact by `(workspace_id, wa_id)` with `.maybeSingle()`, which errors on more than one matching row. Because `wa_id` has no unique constraint, a workspace could hold two contact rows for the same number (e.g. a legacy history row whose `phone_e164` was masked to `+39…****…` alongside a newer real-E.164 row created by a recent inbound), causing the `process_webhook_event` worker job to throw and stay `pending` forever while the message was never written to a conversation. The lookups now read up to two rows ordered by `created_at` and deterministically resolve the oldest (history-bearing) row, so a pre-existing duplicate can never wedge inbound ingestion. Adds a regression test that fails against the old `.maybeSingle()` path.

## v0.18.81 — 2026-07-07

- **feat(widget):** Per-widget GBCA AI mode (`off` / `draft` / `auto_send`) on website chat widgets — visitor messages now enqueue GB-Agent proactive drafts, and `auto_send` replies autonomously through the existing atomic accept RPC until a human operator takes over. The tawk.to-replacement wedge: your own agent instead of their RAG bot.
- **feat(widget):** Visitor messages fire workspace realtime broadcasts (`message_received` / `conversation_updated`) so widget chats land in the operator inbox instantly.
- **feat(widget):** Visitor UI parity polish — outbound author labels (operator name / agent), launcher unread badge, adaptive polling (3s open / 10s closed / paused hidden), Enter-to-send with Shift+Enter newline.
- **feat(app):** Website-widget settings gain an "AI agent (GBCA)" selector with full 7-locale i18n; management APIs validate `settings.aiMode`.
- **security:** Widget-triggered connector runs enforce a 5s minimum debounce (cost-amplification guard on unauthenticated traffic); widget auto-send re-reads the widget's `aiMode` fresh at accept time and fails closed; human replies always stop autonomous sends; the WhatsApp `proactiveDraftAutoSendFirst` workspace toggle never gates (nor is bypassed by) widget traffic.
- **test:** New coverage across `@repo/database` widget side-effects, worker trigger/auto-send gating, connector provider mapping (`website_widget` → `web`), settings schema validation, and widget runtime output.

## v0.18.80 — 2026-07-07

- **fix(inbox):** Render outbound WhatsApp template quick-reply buttons in /inbox bubbles and proxy Meta runtime image-header media IDs so campaign image templates look like the customer-facing WhatsApp card even when no browser-usable `headerImageUrl` was persisted.
- **ux(settings):** Add a self-serve “Reset inbox view” action in User settings. It resets server-synced inbox filters to defaults and clears only inbox-scoped browser state — saved views, open tabs, drafts/filter store, and IndexedDB message cache — while preserving profile, locale, notifications, and account settings.

## v0.18.79 — 2026-07-07

- **feat(inbox):** Show the rich GB/Travio client context card in the mobile Bio/Info pane as well as desktop. Mobile operators now see the selected conversation’s bounded `gb_travel_context_v1` facts — recent quotes, resorts, dates, pax, child ages, history and safe Travio practice links — using the same selected-detail-only card and URL validation as desktop.

## v0.18.78 — 2026-07-07

- **feat(gb-agent):** Add a workspace GB-Agent setting to include bounded GB travel/customer context in connector JSON. When enabled, Draft with me and proactive draft generation attach the sanitized `gb_travel_context_v1` packet as `context.customerTravelContext`; default off preserves chat/campaign-only payloads.
- **db:** Additive migration `20260707000000_gb_agent_include_customer_travel_context` adds `gb_agent_workspace_settings.include_customer_travel_context` (default false). NOTE: Supabase migrations are not auto-applied — this must be run manually against prod before the setting persists.

## v0.18.77 — 2026-07-06

- **fix(gb-agent):** Stop the auto-responder from producing "split-brain" double-replies when a human operator takes over a conversation. Three coordinated guards: (1) the moment an operator starts typing in the composer of an open chat, any in-flight GB-Agent draft generation for that conversation is cancelled client-side (only cancels an actively streaming run — editing a staged/ready draft is untouched); (2) when an operator sends an outbound reply, the send path cancels any still-pending proactive-draft outbox job for that conversation, and the proactive worker additionally skips generation entirely when a human outbound (`created_by` set) exists within a configurable suppression window; (3) a new **"Pause after operator reply"** setting in the GB-Agent box (`proactiveDraftSuppressAfterHumanReplyMinutes`, default 10 min, range 0–1440) controls that window. Template/campaign/system sends (`created_by` NULL) never trigger suppression.
- **feat(inbox):** The GB-Agent robot status icon now **spins at 60 rpm** (one revolution/second) while a reply is being generated — for both proactive/auto-send generation and operator-triggered Draft-with-me — instead of a static pulse, so operators picking up a chat can see at a glance that the agent is mid-draft. New `animate-spin-60rpm` design-system utility.
- **db:** Additive migration `20260706000000_gb_agent_proactive_suppress_after_human_reply` adds the `proactive_draft_suppress_after_human_reply_minutes` column (default 10, CHECK 0–1440). NOTE: Supabase migrations are not auto-applied — this must be run manually against prod before the setting takes effect.
- **test:** Added coverage for the client-side draft cancel-on-typing, the DB cancel + suppression-window adapters, the worker suppression gate (including degrade-open on lookup failure), the domain clamp helper, the settings round-trip, and the 60 rpm spin indicator.

## v0.18.76 — 2026-07-05

- **fix(inbox):** Keep conversation-list load-more armed after the intentionally small 60-row SSR payload, restoring access to older/unread conversations beyond the first visible page.

## v0.18.75 — 2026-07-05

- **fix(inbox):** Eliminate the Draft-with-me browser freeze (Chrome "Page unresponsive", 100%+ CPU pin). Root cause: the operator-guidance sanitizer's `(?:[a-z0-9]+[_-]?)*token` pattern was a nested-quantifier ReDoS — any ~28+ char lowercase run in the composer (long words, slugs, booking codes) triggered exponential regex backtracking synchronously in the Draft-with-me click handler (measured 2.6s at 28 chars, 10s at 30, minutes beyond). Rewritten with deterministic iteration boundaries (linear time), plus the length cap now applies before the regex chain instead of after.
- **perf(inbox):** Coalesce GB-Agent draft-stream `draft_delta` store writes on an 80ms trailing timer. Token-rate deltas previously re-rendered every run-store subscriber (panel + header/tab/list status indicators) once per streamed token, which could saturate the main thread during fast generations.
- **perf(inbox):** Make `LinkifiedText` URL trailing-bracket trimming linear. The old loop re-split the full URL candidate per removed character (O(n²) — ~6.5s on a 30K-bracket run), running on the main thread for every rendered message body.
- **test(inbox):** Regression tests for all three: linear-time sanitizer on pathological runs (with semantics preserved for token/api_token/access-token labels), linear-time bracket trimming, and the existing draft-stream suite green over the coalesced flush path.

## v0.18.74 — 2026-07-05

- **fix(inbox):** Apply the GB-Agent green hachure/effective-read treatment to the mobile inbox list as well as desktop, so successful auto-sends no longer render as solid unread rows on mobile.

## v0.18.73 — 2026-07-05

- **test(settings):** Harden the GB-Agent settings-panel test against async settings hydration by waiting for the trigger-mode control before asserting the flow/keyword label, matching the production/Vercel test timing.

## v0.18.72 — 2026-07-05

- **ux(inbox):** Replace solid GB-Agent row fills with Excalidraw-style diagonal hachure states: violet while generating, amber for human-review handoff, red for hard failure, and green after a successful AI send.
- **ux(inbox):** Treat successful GB-Agent outbound replies as read for conversation-list priority/filtering so AI-answered rows leave the unread cluster while retaining a green hachure trace.
- **ux(nav):** Expand the collapsed global nav rail when an operator presses a nav icon, so the destination labels are immediately visible.
- **ux(tabs):** Remove carousel-like smooth centering from overflow conversation tabs; active tabs now stay visible with nearest-position, instant Chrome-like scrolling.

## v0.18.71 — 2026-07-05

- **feat(gb-agent):** Add a bounded autonomous response depth setting for proactive Flow auto-send. Workspaces can keep the default first-reply-only behavior (`1`) or allow up to `2`/`3` GB-Agent auto-sends in one no-human-intervention chain, so a first auto-send can ask for missing details and a customer follow-up can receive the next GB-Agent draft automatically.
- **safe(gb-agent):** Continuation auto-sends only queue after a prior GB-Agent `autoSent` draft, stop at the configured depth, and reset once a real human/operator outbound exists; `human_review` remains non-sendable and all sends still go through the existing accept RPC.
- **ux(settings):** GB-Agent settings now exposes “Autonomous response depth” next to the auto-send toggle with warning copy explaining the 1/2/3 response cap.

## v0.18.70 — 2026-07-05

- **ux(inbox):** Surface server-backed GB-Agent proactive draft outcomes directly in the conversation list. Chats where GB-Agent tried but returned a non-sendable `human_review` packet now show the amber robot indicator and actionable row tint before an operator opens the thread, while sendable pending drafts show the existing green robot state.
- **db(inbox):** Hydrate a non-sensitive `gbAgentDraft` summary (`id`, `status`, `proposedAt`) from pending GB-Agent `message_drafts` for list and selected-conversation payloads, without exposing draft content or connector evidence on the list path.

## v0.18.69 — 2026-07-04

- **fix(gb-agent):** Scope proactive auto-send “prior human/accepted draft” gates to the triggering Flow completion timestamp so resurrected re-engage conversations with historical operator replies can still auto-send their new Flow-completion draft.
- **ops(gb-agent):** Production GB-Agent proactive label filter was updated from `{campaign}` to `{campaign,hp-reengage-options-requested}` so the high-propensity re-engage campaign label qualifies for proactive drafts.

## v0.18.68 — 2026-07-04

- **fix(gb-agent):** Settle duplicate-skipped auto-send drafts inside the accept RPC by marking the draft accepted and linking it to the existing outbound message, so a skipped duplicate cannot remain pending and reseed the composer.
- **fix(inbox):** Preserve operator-edited seeded GB-Agent composer text when the server draft disappears; only untouched seeded content is auto-cleared.
- **fix(worker):** Route duplicate-race handling through the accept RPC instead of short-circuiting in the worker, ensuring DB state is settled transactionally.

## v0.18.67 — 2026-07-04

- **fix(gb-agent):** Add worker and RPC-level duplicate guards so proactive auto-send cannot send a GB-Agent draft if an operator already sent the same seeded composer text while the worker was racing to accept it.
- **fix(inbox):** Clear untouched browser-local composer text when its seeded server-side GB-Agent draft disappears after auto-send/accept/reject, preventing stale AI text from being sent later as a duplicate.
- **ux(inbox):** Persist AI-authored message attribution from `sourceDraftId`/`GB Agent` metadata and render a robot icon on actual AI-authored outbound bubbles, instead of relying only on transient Draft-with-me run state.
- **ux(inbox):** Disable the misleading selected-only orange conversation-row tint until a durable server-backed list-level pending-draft signal exists.
- **ux(inbox):** Warn operators with a confirmation prompt before sending a composer message whose normalized body already appears as an outbound in the loaded thread.

## v0.18.66 — 2026-07-04

- **fix(gb-agent):** Fix proactive Flow auto-send-first's pending-draft lookup by ordering `message_drafts` on the real `proposed_at` column instead of nonexistent `created_at`. This lets the worker accept/send the first successful Flow-triggered `draft_reply` instead of degrading to a pending composer draft.
- **fix(inbox):** Filter pending GB-Agent drafts by the selected conversation before rendering, accepting, or copying chat JSON so stale drafts from a previously selected tab cannot leak into another conversation's export/composer state.
- **ops(worker):** Bump the worker build marker so the Railway worker deploy for this fix is easy to prove live.

## v0.18.65 — 2026-07-04

- **docs(gb-agent):** Qualify the GB-Agent dry-run boundary so it no longer contradicts the explicit `proactive_draft_auto_send_first` exception. The docs now state that connector effects are manual by default, with only the first successful Flow/keyword proactive `draft_reply` allowed to auto-dispatch when the workspace has opted in.
- **fix(inbox):** Limit modified composer shortcuts (`Ctrl/Cmd+E`, `Ctrl/Cmd+.` and tab traversal) to the main message composer or non-typing inbox chrome, so search/reject/other text inputs do not accidentally archive or start Draft with me.

## v0.18.64 — 2026-07-04

- **docs(gb-agent):** Documented the proven GB campaign Flow completion shape (`body='Sent'`, `payload.replyKind='interactive_flow'`, redacted Flow response present), plus the exact toggle matrix for silent mode, draft-in-composer mode, and first-reply auto-send mode. The docs now describe `proactive_draft_auto_send_first` truthfully instead of claiming all proactive drafts can never send.
- **feat(inbox):** Added composer-safe inbox shortcuts: `Ctrl/Cmd+E` archives even while the composer is focused (plain `e` still types), `Ctrl/Cmd+.` starts Draft with me when available, and `Alt+[` / `Alt+]` moves across open conversation tabs.
- **fix(inbox):** Active conversation tabs now scroll into view and render with a stronger emerald active state so operators can always tell which chat tab is selected during campaign-response triage.

## v0.18.63 — 2026-07-03

- **fix(inbox):** Hide the legacy green GB-Agent pending-draft review card by default behind `inbox.gbAgentDraftReviewCard` (`NEXT_PUBLIC_FLAG_INBOX_GB_AGENT_DRAFT_REVIEW_CARD=1`). Proactive drafts still land directly in the composer with the purple/green robot status, but the extra `✨ AI draft` approval popup no longer renders unless explicitly re-enabled.
- **fix(inbox):** When a hidden server-side GB-Agent draft has been seeded into the composer, the normal freeform Send button now accepts that draft through the existing draft-accept RPC instead of bypassing it with a parallel send path, preserving idempotency, audit, and auto-send/draft outcome telemetry. Template sends are blocked while a seeded freeform GB-Agent draft is active.
- **copy:** Updated stale GB-Agent settings copy that still claimed inbox route enforcement and Draft-with-me UI were future work.

## v0.18.62 — 2026-07-03

- **fix(gb-agent):** Align proactive drafts and auto-send-first generation with the operator-triggered Draft-with-me path. Proactive `draft.generate` requests now use the same full-agent GBCA mode and passthrough visible chat context as Draft-with-me, while keeping the strict connector schema, human-review boundaries, and existing auto-send gates. Worker draft-run lifecycle now broadcasts a started event so the inbox reuses the existing pulsing purple robot status while proactive generation is in flight, then resolves to the normal green/amber/red state on completion, human-review, or failure.
- **test:** Added app, worker, realtime, and connector-request regression coverage for the canonical `draft.generate` action id, `context.fullAgentMode`, proactive passthrough context, and started/completed/failed draft-run lifecycle forwarding.

## v0.18.61 — 2026-07-03

- **db:** Follow-up hardening for the v0.18.60 inbox search indexes: the contact trigram index migration now uses `CREATE INDEX CONCURRENTLY IF NOT EXISTS` and documents that it must stay non-transactional, avoiding write-blocking locks on the hot `contacts` table when replayed in live-sized environments. Production already had the indexes applied successfully; this makes the source migration safe for future environments/replays.

## v0.18.60 — 2026-07-03

- **fix(inbox):** Rebuilt the `/inbox` global search path into a unified conversation-first search that can actually find the chats operators expect. Three-digit phone suffixes such as `088` now route to phone search, `wa_id` participates alongside `phone_e164`, common-name searches no longer drop candidates at the old arbitrary first-200 contact cap, broad message hits avoid oversized PostgREST `.in(...)` requests, active/archived filtering is consistent, and result ranking gives a high premium to recent `last_message_at` so operationally-current chats surface ahead of stale archive-like matches.
- **fix(inbox):** Message-content search results now carry `topMessageId` / timestamp / direction metadata through the API and search UI. Selecting a result preserves the anchor context so the desktop thread can scroll to the matched bubble instead of merely opening the conversation at the latest/bottom state. Mobile now uses the same server-backed `MessageSearch` component as desktop instead of filtering only the already-loaded local conversation snapshot.
- **db:** Added trigram indexes for contact name, email, `phone_e164`, and `wa_id` to support the hardened search path while the longer-term `conversation_search_documents` / hybrid search design is built.
- **test:** Added regression coverage for 3-digit phone suffix routing and message-anchor selection; refreshed search source-contract coverage for the mobile/desktop unified path.

## v0.18.59 — 2026-07-02

- **fix(inbox):** "Draft with me" could silently re-inject an already-sent draft back into the composer, causing accidental double-sends. Root cause: the ready/error notification dedup guard lived in a component-local `useRef` inside `GbAgentDraftWithMeAction`, but the underlying run state (`status`/`finalDraftText`/`sessionId`) lives in the persistent, per-conversation `gb-agent-draft-runs-store` that survives switching away from a conversation's tab. Switching tabs away and back unmounts and remounts the trigger component — resetting the `useRef` guard to `null` while the run itself was untouched and still `"final"` — so the ready-notification effect re-fired for the exact same completed run and wrote the same (already sent, cleared) draft text straight back into the now-empty composer. An operator returning to the tab and hitting Send again would resend the same message. Fixed by moving the dedup guards (`readyNotifiedSessionId` / `errorNotifiedSessionId`) into the persistent store itself, keyed per-run alongside the state they gate.
- **fix(inbox):** The new-inbound-message popup notification rendered bottom-right, directly over the Send button in the floating composer bubble (same corner since the v0.18.54 floating-composer redesign). During a campaign send or any high-volume inbound wave, a fresh popup could appear right as an operator reached for Send, forcing a race between dismissing the toast and clicking the button underneath it. Moved to top-right — clear of the composer entirely, and (on mobile) also clear of the bottom tab bar it used to sit near.
- **test:** Regression test simulating an unmount+remount of the draft-with-me trigger for the same completed session, asserting `onDraftReady` fires exactly once (confirmed failing pre-fix: fired twice). New component test asserting the popup notification anchors top-right, not bottom-right (confirmed failing pre-fix).

## v0.18.58 — 2026-07-02

- **fix(gb-agent):** `connector.proactive_draft` jobs queued successfully (after v0.18.57 fixed the label-filter FK ambiguity) but then failed at execution time inside the worker's `runProactiveDraftJob`: the conversation-load query selected a `display_name` column on `contacts(...)` that has never existed on that table (only `name` does), so Supabase/PostgREST rejected the whole query with `column contacts_1.display_name does not exist` and the job was skipped as "conversation not found" — silently, since job failures here degrade to a no-op rather than surfacing. This was the third and final layer of the same incident chain (BORD-818 gate → label-filter FK embed → this column typo), caught live seconds after the previous fix deployed, on the very first real end-to-end Flow completion (workspace `bd30c663-...`, conversation `a8806799-...`). Fixed by removing the nonexistent `display_name` from the select; `toDomainContact`'s existing `raw?.name ?? raw?.display_name ?? ""` fallback chain already degrades gracefully to `name` with no further changes needed.
- **test:** Hardened `proactive-draft-runtime.test.ts`'s fake Supabase admin to validate the `contacts(...)` embedded columns in the conversation-load select against the real production column list, reproducing the exact `column contacts_1.display_name does not exist` error for a query that asks for a nonexistent column — this is why the bug shipped without a failing test (the old fake always returned fixture data regardless of what was selected). Confirmed 3 tests fail against the pre-fix select and pass against the fix.

## v0.18.57 — 2026-07-02

- **fix(gb-agent):** The proactive-draft label filter check (`queueProactiveDraftInSupabase`) silently failed for every workspace with a non-empty `proactiveDraftLabelFilters` list, because `conversation_label_links` has TWO foreign keys into `conversation_labels` — the plain `label_id -> id` FK plus a compound `(workspace_id, label_id) -> (workspace_id, id)` FK added for workspace-scoped integrity — and PostgREST cannot infer which one to embed through on a bare `conversation_labels(name)` select, throwing `PGRST201: Could not embed because more than one relationship was found`. This was caught live in production immediately after v0.18.56 fixed the `isNew` trigger gate (BORD-818/#1508): the very first real Flow completions from GB Viaggi customers hit this second bug and the enqueue silently no-op'd via the existing "non-critical" try/catch, logging `[processStoredWebhookEvent] proactive draft enqueue failed ... proactive draft label check failed: Could not embed because more than one relationship was found`. Fixed by disambiguating with the explicit FK-name hint `conversation_labels!conversation_label_links_label_id_fkey(name)`.
- **test:** Hardened the `proactive-draft-queue.test.ts` fake Supabase harness to actually validate the select clause passed to `conversation_label_links` queries (it previously ignored the clause entirely, which is why this bug shipped without a failing test) and reproduce the real PostgREST ambiguity error for the bare embed form. 3 existing label-filter tests now genuinely exercise this path; confirmed they fail against the pre-fix select and pass against the fix.
- **ops:** Also fixed a Railway deploy-visibility gap uncovered while chasing this: the `worker` service's `watchPatterns: ["/apps/worker/**"]` means it does NOT rebuild on changes to shared packages like `packages/database/**` that it imports — Railway silently reports `SKIPPED: "No changes to watched files"` for those pushes/merges. Any future fix in `packages/database`, `packages/whatsapp`, `packages/domain`, etc. that the worker consumes needs an explicit forced deploy (`serviceInstanceDeploy` GraphQL mutation with an explicit `commitSha`, or widen the watch pattern) — it will NOT auto-deploy from a normal merge to main.

## v0.18.56 — 2026-07-02

- **fix(gb-agent):** Proactive draft trigger (BORD-818/flow-completion, PR #1507) never fired for `flow_completion` mode in production because the trigger block gated on `isNew` — the *contact*-level novelty flag from `upsertInboundContact` (true only for a brand-new WhatsApp contact's very first-ever message), not "new inbound message" as the surrounding comment claimed. A WhatsApp Flow completion is by definition a mid-conversation event from an existing contact, so `connector.proactive_draft` jobs (and therefore `proactive_draft_auto_send_first`) could never be queued for it. Fixed by keying the block on the same `!existingMessage.data` ("new, non-duplicate inbound message") check already used a few lines above to route `processedMessages` vs `duplicateMessages`. Verified against production: 142/142 historical `connector.proactive_draft` jobs had been queued within seconds of the triggering contact's row creation (100% consistent with the bug); zero jobs, zero `message_drafts.metadata.autoSent=true` rows, and zero `audit_logs` rows with `actor_type='agent'` existed for the ~53 genuine Flow completions since GB Viaggi enabled `flow_completion` + auto-send-first.
- **fix(app):** GB-Agent settings panel save confirmation ("GB-Agent settings saved.") used to render as a plain `<p>` mid-page, between the Access section and the Proactive Draft section — far above the Save button at the bottom of a long, multi-section form. Toggling the amber auto-send-first switch (near the bottom) and clicking Save left the confirmation off-screen, looking like nothing happened even though the PATCH succeeded. The message now also fires as a toast (`sonner`) immediately next to the action, and the inline fallback text moved into the `CardFooter` beside the Save button. Same treatment applied to the connector save action's error path.
- **test:** 3 new database webhook adapter tests reproducing the trigger bug against an existing (non-new) contact completing a Flow, plus 2 new settings-panel tests asserting a toast fires on save success/failure.

## v0.18.55 — 2026-07-02

- **feat(gb-agent):** Flow-completion trigger mode for proactive drafts. GB-Agent settings gain a trigger-mode control: `All inbound messages` (existing behaviour) or `Flow completion / keyword only` — the latter fires a proactive GBCA draft only when the client completes a WhatsApp Flow form (the campaign flow reply persisted as `Sent` with `replyKind='interactive_flow'`) or sends a message exactly matching a configurable keyword list (e.g. `sent`). New columns `proactive_draft_trigger_mode`, `proactive_draft_trigger_keywords` on `gb_agent_workspace_settings` (migration 20260702000000); the `connector.proactive_draft` job payload now carries a `triggerReason`.
- **feat(gb-agent):** Auto-send-first. A new workspace toggle (`proactive_draft_auto_send_first`, amber-warned in settings) lets the worker automatically send the FIRST successful flow/keyword-triggered draft in a conversation as `GB Agent`, going through the exact same atomic `accept_message_draft_for_dispatch` RPC operators use — inheriting its opt-out/consent, service-window, human_review, and idempotency guards. Every subsequent client inquiry in that conversation is draft-only for operator review. Gates: workspace opt-in, flow/keyword trigger only (never `all_inbound`/legacy jobs), no prior auto-send, no prior operator engagement (accepted draft or human outbound), sendable pending `draft_reply` route, and a global env kill-switch `GB_AGENT_PROACTIVE_AUTO_SEND_ENABLED` (ships active; set `false` to disable everywhere without a deploy). Any auto-send failure degrades silently to draft-only.
- **feat(db):** `accept_message_draft_for_dispatch` now accepts a NULL `p_user_id` (system caller) through its membership guard (migration 20260702000001; preserved byte-identical otherwise — verified against the latest prior definition), auditing `actor_type='agent'`. Execute remains service_role-only, so no end-user can invoke the NULL path.
- **note(inbox):** Proactive drafts land server-side in `message_drafts` and are visible to EVERY workspace operator who opens the conversation (composer amber state) — unlike the browser-local Draft-with-me panel. Whoever opens the drafted chat first can review/edit/send.
- **test:** 9 new worker auto-send gate tests, 9 new database trigger/settings tests, 5 new settings API/panel tests; worker build marker bumped to `flow-autosend-v01855`.

## v0.18.54 — 2026-07-02

- **feat(app):** Inbox aesthetic pass. The Switchbord logo band in the operator sidebar is now a fixed 56px row with a continuing bottom border so the logo sits inline with the menu-collapse trigger and workspace name in the app header; the sidebar nav icons and the header collapse trigger both align to the same x=8 column as the conversation-pane filter icons.
- **feat(inbox):** The conversations/chat pane resizer no longer paints its own 2px bar — the drag hit area now floats invisibly over the existing divider line, with a small textured grip handle (stacked dots) centered on the divider.
- **fix(inbox):** Removed the leftover bottom inset shadow that the old edge-to-edge composer cast above the new floating composer; the floating bubble now carries a soft omnidirectional shadow that follows its rounded shape.
- **feat(inbox):** The `Ctrl+Enter to send · Shift+Enter for new line` caption line was removed from inside the composer; that vertical space now belongs to the textarea (5 rows default, 7 max). The send-key info and mode toggle moved into the keyboard-shortcuts dialog as a new "Composer" section.
- **feat(inbox):** The chat message pane scrollbar is now a floating rounded pill over a transparent background — no more light track bar or arrow buttons anchored to the old composer height.
- **perf(inbox):** Added a stable `/inbox` loading skeleton (app-shaped panes with reserved dimensions) so the shell paints immediately and layout does not shift while data streams in; first SSR conversation page cut from 250 to 60 rows and templates from 200 to 100 (the client keyset load-more re-arms from the server cursor on mount), directly targeting the measured FCP 4.13s / LCP 4.35s / CLS 0.67.
- **fix(app):** Version-driven hard refreshes no longer blank the app while an operator is looking at it. Idle-expiry reloads now happen while the tab is hidden (invisible background reload); if the tab is visible the reload defers with a 60s inactivity grace, and typing in any editable field always blocks a reload.
- **test(app):** Updated layout-class, composer source-contract, operator-sidebar, page-payload, and version-refresh state-machine coverage for all of the above.

## v0.18.53 — 2026-07-02

- **fix(inbox):** Restored the Draft with me result flow after the floating-composer redesign. The icon-only trigger now stays visibly active with a paler pulsing violet state while generation runs, successful drafts are inserted directly into the composer textarea, and the textarea shows a light-violet "fresh AI draft" background until the operator clicks/edits it. Draft failures and handoffs are surfaced as a destructive inline message at the bottom of the composer stack.
- **fix(inbox):** Polished the floating composer chrome: the Draft with me icon is the same 32px height as the send/dropdown buttons, the composer bubble stays fully opaque, and the sticky composer surround now uses the same chat background as the message pane instead of a grey strip so messages visually scroll behind the floating bubble.
- **fix(app):** Enlarged the collapsed operator-sidebar logo while avoiding the previous shrink trap: the padded icon image now renders at 36px with explicit `h-9 w-9 max-w-none`, inside a larger unclipped collapsed-logo hit area.
- **test(app):** Added Draft with me inline composer callback coverage, pulsing trigger coverage, updated floating-composer class contracts, and locked the collapsed-logo sizing/clipping contract.

## v0.18.52 — 2026-07-02

- **feat(inbox):** The hidden-by-default Info/contact pane now renders populated workspace-defined contact attributes from `/contacts` custom fields as a compact sketch-style label/value card. The selected-conversation hydrator builds display-safe rows from `contact_field_definitions` + `contacts.custom_fields`, while list, envelope-refresh, and IndexedDB cache paths continue to omit the detail-only data.
- **feat(ops):** Added a GB backfill script that converts already-sanitized `gb_travel_context_v1` snapshots into generic contact attributes (booking/quote counts, party composition, child ages, destinations, preferred months, and LTV). Production GB workspace backfill populated 9,428 contacts from the existing UDB/travel snapshots.
- **test(inbox):** Added contact-attribute card, selected-detail merge preservation, cache-exclusion, and database row-builder coverage.

## v0.18.51 — 2026-07-02

- **feat(app):** Inbox composer floating bubble. The `/inbox` chat composer is now a rounded bubble that floats above the message thread, anchored 16px from the bottom, left, and right edges of the chat pane — replacing the old heavy edge-to-edge monolith. The `insert saved reply`, `attachment`, and `emoji` icons move inside the bubble at the bottom-left; the right side is now a single send button (`Send` label + vertical divider + dropdown arrow), and the dropdown opens a drop-up menu whose only item is `Template` — which opens the existing `TemplateVariablesDialog` (the two-pane list+preview card). The `Draft with me` pill is replaced by an icon-only button sitting just to the left of send (the streaming/amber behavior is preserved). The textarea defaults to 4 rows of text, grows to 6 rows, then scrolls internally so a long draft never dominates the chat pane.
- **feat(app):** `GbAgentDraftWithMeAction` now accepts an `iconOnly` prop (alias for the existing `compact`) so it can be rendered as a 32×32 icon button inside the new floating-bubble composer.
- **feat(i18n):** New locale keys `inbox.workspace.composer.send` and `inbox.workspace.composer.sendOptions` across en/it/fr/de/es/pt/zh.
- **test(app):** Updated the `INBOX_COMPOSER_CLASS` layout-class contract to match the new minimal layout (`sticky bottom-0 z-10 flex-none mx-4 mb-4` — visual bubble styles live in the JSX).
- **fix(app):** Review-pass follow-ups on the floating composer: the Template dropdown item is now reachable (auto-selects the first available template on click), the send button is sky-blue, the auto-resize uses useLayoutEffect, the bubble turns amber with the textarea, the slash popover is back in the icon row, and the chat-column bottom padding is bumped to pb-64 to keep the last message scrollable above the bubble.

## v0.18.50 — 2026-07-02

- **feat(app):** Inbox aesthetic touch-up: the collapsed brand icon is now 48×48 (was 42×42 in v0.18.49 — still read as too small against the nav icons and the wordmark); the menu-collapse trigger and the vertical separator in the AppShell header now align with the conversation-pane filter icons below them (the trigger is `size-8` and the separator lands on the same x as the right border of the `w-12` icon rail); the per-tag campaign pills are removed from the conversation pane filter row — only the consolidated Users + Labels popovers remain. The campaign filter state and logic are still wired so saved views and the API can still set campaign filters, but the sidebar no longer surfaces a per-campaign toggle.
- **test(app):** Updated the collapsed-logo size regression test to assert 48×48.

## v0.18.49 — 2026-07-01

- **feat(app):** Inbox aesthetic cleanup: the global left navigation rail now starts collapsed by default; the collapsed logo is rendered at 42×42 (50% larger than the previous 28×28 to balance against the nav icons and the expanded wordmark); the per-pane stats bar (threads / queued / Realtime on / New message / SavedViewsMenu) is removed and the sound toggle moves to the top-right of the conversation header; the right-side contact details pane now starts collapsed and can be toggled via a new lucide `Info` icon button placed to the right of the sound toggle.
- **test(app):** Added regression coverage for the collapsed logo size, contact-pane default-collapsed state, and the info-toggle behavior.

## v0.18.48 — 2026-07-01

- **docs:** Fixed a navigation split-brain in `apps/docs` — `docs.json` (the schema Mintlify's CLI actually reads) was missing 12 pages that existed on disk and were only referenced in the stale, no-longer-read `mint.json` (`features/knowledge-base`, `features/elevenlabs-kb`, `features/inbox-advanced`, `whatsapp/visual-builder`, `whatsapp/journey-editor`, `platform/webhook-setup`, `platform/gb-agent-connector`, `operations/broadcasts`, `operations/vault-configuration`, `operations/supabase-migration-reliability`, `security/workspace-management`, `security/vault-architecture`). These pages 404'd on the live nav despite being valid, written content. Deleted `mint.json` and restored all 12 pages into `docs.json`.
- **docs:** Added 8 new `features/*` pages (`inbox`, `templates`, `campaigns`, `journeys`, `contacts`, `webhooks`, `automations`, `api-keys`) that fix dead links from `apps/web` marketing pages, which pointed at docs paths that never existed.
- **docs:** Closed feature-documentation gaps for shipped-but-undocumented work from v0.18.12–v0.18.42: new `platform/embedded-signup.mdx` (Meta Embedded Signup, multi-WABA per-slot token isolation), new `operations/campaign-safety-preflight.mdx` (the `campaign_safety_audits` system and launch guard), and updates to `platform/gb-agent-connector.mdx` (Draft-with-me's per-conversation background runs, fallback chain, Copy-chat debug trail, proactive drafts, GB-Agent Insights tab) and `features/inbox-advanced.mdx` (realtime keepalive/connection banner, persisted conversation tabs).
- **docs(i18n):** Added complete Italian (`it/`) and Brazilian Portuguese (`pt-BR/`) translations of the full 87-page docs tree (174 new files), using Mintlify's `navigation.languages` schema. The default `en` locale stays unprefixed at existing URLs; `it`/`pt-BR` live under their own path prefixes. `cspell.json` gained `overrides` to skip dictionary checking on the translated trees.

## v0.18.47 — 2026-07-01

- **fix(db):** Draft-with-me (Mode B) artifact persistence now upserts `responder_runs` with `ON CONFLICT (workspace_id, idempotency_key) DO NOTHING` instead of a plain `INSERT`. A double-submit of the same session (React effect firing twice, a fast re-render, or a retry) is an expected, already-handled race — the app already returned `duplicate_skipped` — but Postgres was still logging an ERROR-severity `23505` for the losing insert before the app-level catch ran, showing up as a false-positive production error on healthy traffic. Same log-noise class already fixed for `conversation_label_links` / `outbox_jobs` / `webhook_events`, applied to this newer BORD-740 path.
- **test(db):** Updated the in-memory `responder_runs` test double to model real PostgREST upsert/ignoreDuplicates semantics (empty result on conflict, not an error); all existing create/idempotent/error-status assertions pass unchanged.
- **fix(inbox):** Fixed a `MISSING_MESSAGE` console error logged on every open-conversation render. The conversation header's Draft-with-me status-indicator tooltip used a bare i18n key (`gbAgentDraftWithMeAction`) against the file's `inbox.workspace`-scoped translator, but that key only resolves under `inbox.workspace.drafts.*`. The visible "Draft with me" composer button was unaffected — only the status-indicator tooltip's lookup was wrong.
- **test(inbox):** Added a source-contract regression test that scans every literal `t("...")` call site in `inbox-workspace.tsx` and asserts it resolves against `en.json`, so a future wrong-namespace key regresses in CI instead of silently in the browser console.

## v0.18.46 — 2026-07-01

- **fix(inbox/gb-agent):** Draft-with-me now sends the visible conversation context to GBCA without message-body redaction, matching the operator workaround of Copy-chat JSON pasted into the GBCA playground. The queued/proactive `draft_reply` path keeps its redacted payload behavior.
- **test(inbox/gb-agent):** Added coverage that Draft-with-me preserves canonical `/book` URLs and raw message context while the legacy queued draft path still redacts message bodies.

## v0.18.45 — 2026-07-01

- **fix(inbox/gb-agent):** GBCA connector payload redaction now preserves previously sent GB Viaggi `/book/...` checkout-link slugs in bounded message and active-inquiry context. The phone-number redactor no longer rewrites hyphenated date/occupancy tokens inside checkout slugs to `[redacted-phone]`, preventing malformed historical links from tripping GBCA's `unsafe_active_inquiry_context` safety gate before draft generation.
- **test(domain):** Added regression coverage for checkout-link slug preservation in GBCA payloads while keeping standalone customer phone-number redaction intact.

## v0.18.44 — 2026-06-26

- **feat(inbox):** Open conversation tabs are no longer capped at eight. The tab strip now compresses tabs across the available width up to ten open conversations, then preserves additional tabs behind compact left/right arrow navigation instead of dropping older work.
- **fix(inbox):** Closing the active conversation tab now selects the tab immediately to its right, falling left only when the closed tab was already the rightmost tab.
- **test(inbox):** Conversation-tabs coverage now locks unlimited tab persistence, overflow navigation affordances, and right-neighbor close fallback behavior.

## v0.18.43 — 2026-06-26

- **feat(inbox):** Unified the inbox search box into one server-backed “search all inbox” path instead of making operators choose between Messages and Conversations. Searches now blend contact name, phone, email, and message-content signals, so mixed queries like a customer name plus a remembered budget/value term can surface the right conversation. Relevance is scored first across matched fields and token coverage, with most recent conversation activity as the deterministic tie-breaker.
- **test(inbox):** Added regression coverage for the unified `/api/search` default and the simplified search component, while preserving adapter coverage for contact/content combined search.

## v0.18.42 — 2026-06-24

- **fix(db):** The operator opt-out override RPC now casts `contacts.subscriber_status` to text before checking the defensive hard-block branch. Production's `opt_in_status` enum has `subscribed`/`unsubscribed`/`pending` but no `blocked`, so the previous enum comparison raised `invalid input value for enum opt_in_status: "blocked"` and prevented normal soft opt-out overrides. The production migration was applied and verified against an affected opted-out contact: consent is now restored, subscriber status is re-enabled, and the consent audit trail records the operator and reason metadata without exposing customer details.
- **test(db):** Added migration regression coverage documenting the original enum-comparison bug and locking the follow-up migration to the `subscriber_status::text = 'blocked'` fix.

## v0.18.41 — 2026-06-23

- **fix(inbox):** Unsupported WhatsApp messages now retain and surface Meta's Cloud API error detail (`Message type is currently not supported.`) across webhook normalization, scoped realtime broadcasts, direct local-cache writes, and cached thread rendering. This fixes the live-session path that showed only raw `[unsupported message]` even though the stored DB payload had `unsupported.code=131051` and details.
- **test(inbox):** Added regression coverage for unsupported-message normalization, scoped broadcast reconstruction, cache persistence, and existing message-bubble rendering.

## v0.18.40 — 2026-06-22

- **fix(app):** Restore the global/operator navigation rail to the soft neutral grey (`#ecf0ef`) and explicitly keep it separate from the white/card internal `/inbox` conversation sidebar fixed in v0.18.39. This reverts the accidental white styling on the product nav rail without changing the nested inbox sidebar.
- **test(app):** Added coverage that locks `.operator-sidebar-shell [data-sidebar='sidebar']` to grey and prevents future inbox-sidebar fixes from targeting the global nav rail again.

## v0.18.39 — 2026-06-22

- **fix(inbox):** The internal `/inbox` conversation sidebar now uses the white/card surface (`bg-card`) instead of the grey `bg-sidebar` surface. This targets the nested inbox sidebar (`data-slot="inbox-sidebar"`) and its narrow filter icon rail + conversation-list gutter — not the global operator navigation rail.
- **test(inbox):** Added coverage that locks the internal inbox sidebar, icon rail, and list gutter to the card surface so future sidebar chrome fixes do not accidentally target the wrong left rail.

## v0.18.38 — 2026-06-22

- **feat(app):** Vercel Speed Insights integration. Adds the `<SpeedInsights />` component to the root layout for automatic performance monitoring (Core Web Vitals, route-level metrics). Data appears in the Vercel dashboard under Speed Insights after deploy.

## v0.18.37 — 2026-06-22

- **fix(db):** Singleton Supabase admin client to fix memory leak that crashed the worker every few hours. `createAdminClient()` was creating a new `SupabaseClient` (with its own HTTP connection pool) on every call — 4x per worker cycle across 30 concurrent loops. Connections were never released, causing memory to climb to ~3.4GB and OOM-crash in a classic sawtooth pattern. Now caches a single shared client (stateless, safe for concurrent use).

## v0.18.36 — 2026-06-22

- **fix(worker):** Exponential backoff on worker cycle errors to prevent thundering-herd crashes. When `claimNextOutboxJob` throws (transient DB error), all 30 concurrent loops were retrying at 1s intervals — hammering a struggling DB, exhausting the connection pool, and crashing the worker process. Each loop now tracks consecutive errors and backs off exponentially (1s → 2s → 4s → … → 30s max) with ±20% jitter so loops don't retry in lockstep. Resets to normal poll interval on first success.
- **fix(db):** Contact upsert race condition recovery in `upsertInboundContact`. Two concurrent inbound messages from the same phone (e.g. a customer sending multiple rapid messages) both found no existing contact and both tried to INSERT — one hit the unique constraint violation (`contacts_workspace_id_phone_e164_key`) and crashed the webhook. Now catches the 23505 error, re-fetches the winning contact, and updates it instead of throwing.

## v0.18.35 — 2026-06-19

- **fix(inbox/gb-agent):** Draft-with-me now produces the same quality drafts as the GBCA playground. Operators proved that pasting a conversation into the playground yields a correct search+quote draft, while Draft-with-me on the SAME conversation prematurely handed off to an operator (e.g. "Cilento Resort Velia, 2 adulti + ragazza 13, dal 20 al 27 luglio" → operator handoff with no Travio search). Root cause was GBCA-side: the connector draft-stream ran heuristic pre-gates that short-circuited before the agent could search, whereas the playground feeds the full chat straight to the full agent loop. The draft-stream proxy now sends `context.fullAgentMode: true`, which (paired with gb-customer-agent#30) makes GBCA skip those heuristic pre-gates and run the full read+search agent directly. Genuine safety gates (prompt-injection / unsafe-context) still apply; the queued worker path is unchanged. Forward-compatible — the flag is a no-op until the GBCA change ships.

## v0.18.34 — 2026-06-19

- **feat(inbox/gb-agent):** the Copy-chat `draftWithMe.lastError` now carries a content-free upstream failure `detail` (e.g. `AI_APICallError status=429 cause=RateLimitError`), forwarded from GBCA's draft-stream `error` frame, so a failed Draft-with-me run is diagnosable straight from the operator's clipboard instead of only the generic `draft-stream run failed`. The draft-stream proxy's frame sanitizer now passes `detail` through (bounded to 200 chars) while still stripping every other upstream field; the stream hook records it into the run store's `lastError.detail`; the export includes it. Requires the paired GBCA change (gb-customer-agent#29) that emits the safe detail — the field is simply absent until GBCA ships it, so this is forward-compatible.
- **test:** draft-stream proxy route asserts `detail` is forwarded but unknown raw fields (and any PII they carry) are stripped; the copy-chat export carries `lastError.detail`.

## v0.18.33 — 2026-06-19

- **feat(inbox):** the **Copy chat** button now also copies what GB-Agent's "Draft with me" generated for the conversation, with its debug trail — so an operator can grab a draft + everything needed to review an issue on the fly without opening devtools. The export's new `draftWithMe` block carries: the generated `finalDraftText`, lifecycle (`status`/`phase`), whether the deterministic fallback was used, the `handoffReason`, the reasoning `traceEvents` (labels + decisions + ok/warn status), the `sessionId` + `inboundMessageId`, and a captured `lastError` (`message` + `recoverable` flag + timestamp). It's only emitted when a run actually happened (status ≠ idle), so conversations never drafted for stay clean, and empty fields are compacted out.
- **feat(inbox/gb-agent):** the draft-stream hook + run store now persist the last error frame (`lastError`) instead of dropping it — the streaming `error` frame's message + recoverable flag are recorded so failures are inspectable (and copyable) rather than silently retried into the void.
- **test:** `inbox-copy-chat-export` extended (draftWithMe with trace+error debug info; draft text carried on success; omitted when idle/absent) and `use-gb-agent-draft-stream` asserts the failed-chain error is captured into the run store's `lastError`.

## v0.18.32 — 2026-06-19

- **feat(inbox):** the open-chat tabs above the chat pane now carry unread + GB-Agent draft state, so a conversation stays top-of-mind even after it sorts out of view in the conversation list. (1) A tab whose conversation has unread inbound messages gets the SAME emerald treatment as an unread row in the conversation pane — the `bg-emerald-50/75` fill (+ `dark:bg-emerald-500/10`) plus an emerald accent on the tab's top edge (the tab analog of the row's left border), an emerald dot, and a bolded title. The active tab never shows unread (viewing a conversation clears it). (2) Each tab carries the GB-Agent "Draft with me" generation status icon (the lucide BotMessageSquare) — pulsing violet while generating, then green (ready) / amber (human-review handoff) / red (failed), self-hiding when idle — reusing the exact indicator already shown on conversation-list rows and the chat header, so all three surfaces agree.
- **test:** `conversation-tabs` coverage extended — unread tabs are flagged + emerald-styled while the active tab is not, and a tab whose conversation has an in-flight GB-Agent run renders the status icon.

## v0.18.31 — 2026-06-19

- **fix(inbox):** realtime keepalive so a backgrounded/slept tab no longer silently stops receiving inbound messages (the "app looks down until I ctrl-shift-r" problem). When a tab is minimized or the machine sleeps, the browser throttles timers and the OS drops the WebSocket, so Supabase Realtime could die without the UI noticing. New `useRealtimeKeepalive` hook: (1) on tab wake (`visibilitychange→visible`, window `focus`, `online`) it reconnects the realtime socket + channels if unhealthy AND always runs a catch-up refetch of conversations + the open thread (a slept tab usually missed events even if the socket survived); (2) a heartbeat check (every 20s, only while visible) detects a silently-dead socket and recovers it; (3) wake-bursts are debounced into a single recovery.
- **feat(realtime):** `subscribeToWorkspace` now exposes `reconnect()` (tears down + re-opens the workspace broadcast channels and kicks the socket via `realtime.connect()`) and an `onConnectionStatus(status, channel)` callback that surfaces every channel subscribe transition (SUBSCRIBED / CHANNEL_ERROR / TIMED_OUT / CLOSED). Backward compatible — the existing `{ unsubscribe }` shape is unchanged.
- **feat(inbox):** a non-silent connection banner above the conversation list — "Reconnecting…" (amber, spinner) while the socket recovers, "You're offline…" (red) when the network is down — so the app never *appears* live while disconnected. Localized in all 7 locales. Hidden in the steady connected state.
- **test:** `use-realtime-keepalive` (6: wake reconnect+catch-up, debounce, heartbeat recovery, healthy no-op, offline, disabled) and `subscribe` (reconnect re-opens channels + kicks socket; onConnectionStatus forwards status). App typecheck + build + realtime package typecheck green.

## v0.18.30 — 2026-06-19

- **fix(inbox):** the composer no longer "drags" one chat's typed reply into another when switching conversations. The composer draft is now read via a reactive Zustand selector keyed on the selected conversation id (it was read through `getDraft(ref)`, an imperative store read off a ref that did not subscribe, so the textarea kept the previous chat's text until an unrelated re-render). Per-conversation drafts were already stored correctly; only the read was non-reactive.
- **feat(inbox/gb-agent):** "Draft with me" generations now run PER-CONVERSATION and survive switching chats — like the playground, where each chat generates on its own track. A new runtime `gb-agent-draft-runs-store` holds each conversation's run state (status/phase/trace/final draft/handoff) keyed by conversation id, and the streaming hook writes into it from a module-level run registry instead of component-local state. The hook's unmount-abort was removed, so navigating away from a chat no longer kills its in-flight draft; the explicit ✕/Stop still cancels. Starting a new run for the same conversation supersedes the old one.
- **feat(inbox/gb-agent):** a per-conversation generation status badge — a lucide BotMessageSquare icon — now appears in each conversation-list row and in the open chat's header, tinted by outcome: pulsing violet while generating, green when a draft is ready, amber on a human-review handoff, red on failure (nothing when idle/cancelled). Because run state is conversation-keyed and background, the badge reflects a chat's live generation status even while the operator is viewing a different conversation.
- **test:** new `gb-agent-draft-runs-store` coverage via the hook suite + a dedicated `gb-agent-draft-status-indicator` test (visibility + per-status tint + per-conversation independence). Existing draft-stream hook tests (10) and the Draft-with-me action tests (23) stay green against the store-backed hook.

## v0.18.29 — 2026-06-19

- **feat(inbox/gb-agent):** collapse the composer's three AI triggers down to a single "Draft with me" button. The composer previously mounted three AI affordances — the full violet "Draft with me" pill, an inline `GbAgentDraftRunAction` (BotMessageSquare on the textarea's right edge), and a second `compact` "Draft with me" in the send-mode button cluster. Operators only need one. The inline run-action trigger and the compact duplicate are retired; the single full "Draft with me" pill — which owns its own streaming lifecycle and sends the full visible chat context to GB-Agent (the "Copy chat" equivalent) — is the sole AI trigger in the composer.
- **chore(inbox):** drop the now-unused `connectorDraftOutcome` state + seq ref that only fed the retired inline trigger's `outcomeSignal`; the BORD-738 connector-draft lifecycle broadcast still refreshes the pending-draft review cards + conversation on completion. The freeform-send and template-send icon buttons are unchanged (they are not AI triggers). The button stays gated by the gb-administrator settings panel: it appears only when the connector is configured/enabled AND the workspace's `draft_with_me` mode + access policy permit the operator.
- **test:** invert the obsolete three-trigger source contract in `inbox-compact-pane-source.test.ts` to assert the new single-button contract (no inline run action, no compact duplicate, no `outcomeSignal` wiring, exactly one `GbAgentDraftWithMeAction`).

## v0.18.28 — 2026-06-18

- **feat(whatsapp):** multi-WABA runtime token resolution (Wave 3). A workspace can now own several WhatsApp Business Accounts (via Embedded Signup) without their access tokens colliding. The default provider account keeps its token under `meta-access-token`; each additional WABA claims a distinct per-WABA slot kind (`meta-access-token-2`..`-8`), pointed to by `whatsapp_provider_accounts.credential_secret_kind`.
- **feat(whatsapp):** new `resolveChannelAccessToken()` resolves the correct token for a channel's WABA (provider account → credential kind → vault), falling back to the workspace-default token then the env token. Wired into the send hot paths — message dispatch (which also covers campaign sends), media sends, interactive sends, and template sync. Single-WABA workspaces are unchanged (the default account resolves to `meta-access-token` exactly as before).
- **feat(onboarding):** the Embedded Signup exchange route now passes the freshly-exchanged business token explicitly to the phone-number importer and stores it under the right kind — a non-default WABA is given a slot kind and its provider account's `credential_secret_kind` is set, so a second WABA never clobbers the first WABA's token.
- **chore(db):** migration adds the per-WABA slot kinds to the `workspace_secret_bindings` secret-kind CHECK constraint; `WorkspaceSecretKind` gains the slot kinds plus a `WabaTokenSecretKind` helper type.
- **test:** 7 resolver/slot-allocation unit tests and an exchange-route test proving a second WABA is stored under a slot kind (and the default token is never overwritten).

## v0.18.27 — 2026-06-18

- **feat(onboarding):** add Meta **Tech Provider** onboarding via **Embedded Signup**, behind the `NEXT_PUBLIC_EMBEDDED_SIGNUP_ENABLED` flag (default OFF; the server route additionally requires `META_APP_ID`/`META_APP_SECRET`). The welcome screen now offers three paths — bring your own token (the existing manual wizard, always available, incl. self-hosted), onboard with us, and migrate an existing WhatsApp account.
- **feat(whatsapp):** new server-only `@repo/whatsapp/onboarding` module with pure, fetch-injectable Graph helpers: `exchangeEmbeddedSignupCode`, `debugToken` (parses `granular_scopes` → granted WABA ids), `getWabaDetails`, `subscribeAppToWaba` (per-WABA `override_callback_uri` + verify token), `listSubscribedApps`, and `appSecretProof`. `appsecret_proof` is attached to every token call and no token/secret is ever logged. Kept off the browser-reachable barrel so Storybook's webpack build stays Node-built-in-free.
- **feat(api):** `POST /api/onboarding/meta/exchange` — exchanges the Embedded Signup code for a business token, enforces a scope/WABA-grant trust boundary (never persists client-supplied ids unverified), confirms the phone belongs to the WABA, auto-generates and stores a 6-digit registration PIN (new `meta-phone-pin` workspace secret kind), subscribes the app to the WABA, persists the token, and idempotently imports the provider account + channel. Meta errors surface verbatim; the token/PIN/verify token/app secret/`appsecret_proof` are never returned in any response or error detail.
- **fix(channels):** normalize phone numbers to strict E.164 before writing `channels.phone_number_e164`. Meta returns a display format (e.g. a test number with spaces/dashes) that violated the `channels_phone_number_e164_format` CHECK constraint, breaking welcome step 2 (and the Embedded Signup import). New `normalizeChannelE164()` is applied at all channel write sites and replaces a constraint-violating placeholder literal.
- **test:** 21 onboarding-helper unit tests, 12 exchange-route tests (incl. secret-leak and store-before-import ordering guards), and 7 E.164 normalization tests.

## v0.18.26 — 2026-06-18

- **style(app):** give the operator rail a soft grey instead of near-white. v0.18.24 set the rail and `.public-beta-shell` to `var(--background)` (the near-white "public-beta mist", ~`#f7f9f8`), which read as white rather than grey next to the white `/inbox` card. The rail and shell backdrop now use a soft neutral grey (`#ecf0ef`) so the left region reads as a calm grey surface and the white inset card stands out. Dark mode unchanged. Pure visual/QoL change.

## v0.18.25 — 2026-06-18

- **feat(inbox/labels):** keep auto-generated labels out of the /inbox filter pane. The label filter rendered every row in `conversation_labels` for the workspace, but automation creates labels in that same table with the same shape as operator-created ones — the CTWA `meta` attribution label and campaign `tag_conversation` route-action labels (machine tags an operator never chose). There was no provenance marker, so the filter pane filled up with machine-generated tags. Added a `source` column (`'user' | 'system'`, default `'user'`) to `conversation_labels`; the creation paths now tag provenance (operator label-picker → `user`; CTWA backfill, review requests, and campaign tag/launch labels → `system`). The /inbox label filter pane now lists only `user` labels, while `system` labels are preserved and still render as badges on the conversations they're attached to. The migration backfills existing `system` labels non-destructively: the CTWA `meta` label, plus any label whose name appears as a `tag_conversation` `labelName` in that workspace's campaign metadata. No labels are deleted. Note: refresh the Supabase generated types (`pnpm --filter @repo/database generate:types`) after this migration is applied so the `source` column appears in `types.generated.ts`.

## v0.18.24 — 2026-06-18

- **style(app):** finish neutralizing the operator rail — drop the residual green wash behind it. v0.18.23 made the rail element itself neutral, but the `.public-beta-shell` background (the surface the rail sits on, beside the inset `/inbox` card) was a diagonal gradient whose top-left corner was seeded from the green-tinted `--sidebar` token, leaving a visible mint wash behind the nav items. The light-mode shell now uses a flat `var(--background)` so the rail blends fully into the grey around the card. Dark mode is unchanged (its gradient endpoints are already neutral slate). Pure visual/QoL change.

## v0.18.23 — 2026-06-18

- **style(app):** neutral operator sidebar — drop the green rail tint and edge lines. The left navigation rail previously painted a faintly green-tinted `var(--sidebar)` background with a `border-right` separator down its right edge, and a horizontal `SidebarSeparator` divided the nav list from the footer (Margaret / Talk to us / docs / search / user). The rail now uses the same neutral page background (`var(--background)`, the public-beta mist grey visible outside the rounded `/inbox` card), the right-edge vertical separator is removed, and the horizontal footer separator is removed so nothing crosses past the card's rounded corner. Pure visual/QoL change: no nav structure, RBAC, or behavior is affected.

## v0.18.22 — 2026-06-17

- **feat(inbox):** persist open conversation tabs across refreshes/remounts. The inbox tab strip previously reset to just the open conversation on every refresh (manual F5, server-component refresh, or realtime-driven remount), which was disruptive for operators juggling several threads. Tabs are now persisted per-workspace, per-browser in `localStorage` (`switchbord.inbox.tabs.<workspaceId>`) and rehydrated on mount, merged under the just-opened conversation and capped at the existing 8-tab limit. Read/write are SSR-safe and tolerant of corrupt/empty values; storage is namespaced by workspace so tabs never bleed between workspaces.

## v0.18.21 — 2026-06-17

- **fix(worker/perf):** add hot-path indexes for inbound status-webhook processing under campaign load. Each Meta delivery-status webhook (sent/delivered/read) looked up the outbound message by `(workspace_id, provider_message_id)` and the campaign recipient by `(workspace_id, message_id)` — neither indexed for that access pattern, so on a ~170k-message / ~69k-recipient workspace each lookup was a sequential scan (~3.6s and ~1.6s). During a 25k-send campaign this made webhook jobs take 17–60s, jamming the shared outbox queue (observed `queueLatencyMs` ~650,000 ≈ 11 min) and starving `message.dispatch` and the rest of the app → site-wide sluggishness. New partial indexes `idx_messages_workspace_provider_message_id` and `idx_campaign_recipients_workspace_message_id` turn both into sub-ms index scans (EXPLAIN: 3633ms→2.6ms, 1568ms→0.05ms); the queue drained from ~11 min latency to sub-second. Indexes were applied to prod with `CREATE INDEX CONCURRENTLY` (no write lock); the migration uses `CREATE INDEX IF NOT EXISTS` so it is a no-op where present and applies cleanly elsewhere.

## v0.18.20 — 2026-06-17

- **feat(inbox/gb-agent):** native "Draft with me" parity — belt-and-suspenders fallback, proactive generation, orange tint. The streaming draft path now runs a hardened chain: stream attempt → jittered backoff → stream retry → deterministic non-stream `draft-run` fallback, so an operator always ends with a staged draft or an explicit friendly failure (never a silent empty composer). The proactive draft path and the manual trigger both request playground-style generation (`actionId: "draft.generate"`), and the worker connector timeout is actionId-aware (240s for generation, 30s for the deterministic path) so a long Travio price-sweep is not aborted mid-flight. Conversation rows tint orange when a draft is pending. The panel surfaces fallback-chain progress (retrying / falling back / recovered-via-fallback) inside the minimized status bar from v0.18.17. Pairs with GBCA v0.1.12 (generation path + `GBCA_AUTHORIZED_PII_BOUNDARY`). `WORKER_BUILD_MARKER` → `dwm-parity-fastlane-v01695` (supersedes the fast-lane marker, carrying both the fast-lane reservation and the parity worker changes).

## v0.18.19 — 2026-06-17

- **feat(worker):** fast-lane reservation so slow LLM jobs can't starve the inbound/dispatch fast path. All worker dispatch loops claim from one outbox queue ordered by `(priority, scheduled_at)`, but priority does not preempt an already-running job — so slow 30–60s generation jobs (`connector.draft_run`, `connector.proactive_draft`, `agent.run`, `campaign.responder.draft`, `audio.transcribe`) can occupy every loop at once and starve `process_webhook_event` (inbound persistence) and `message.dispatch` (outbound sends) during a campaign. `claim_next_outbox_job` gains an optional `p_exclude_job_types` argument (default null = unchanged; preserves the `rate_limited` re-claim branch), and `WORKER_FAST_LANE_RESERVED` (default 0) reserves the first N loops to claim fast jobs only, clamped below concurrency so slow jobs always retain ≥1 loop. `WORKER_BUILD_MARKER` → `worker-fast-lane-v01694`.

## v0.18.18 — 2026-06-17

- **fix(inbox):** stop blocking operator message sends on a PostHog flush. The inbox send `POST` (and the draft approve / soft-delete routes) awaited an analytics teardown before returning, which performs a synchronous network round-trip to PostHog and tears down the warm module-scoped client. Under campaign load a slow/degraded PostHog made the send hang and time out at the edge **after** the message had already persisted + enqueued for dispatch — the operator saw a false "failed" send and could re-send, producing duplicate outbound WhatsApp messages. Replaced the awaited teardown with a fire-and-forget `flushAnalyticsBackground()` (the correct per-request flush, errors swallowed, never awaited); telemetry stays best-effort and the response no longer depends on PostHog health.

## v0.18.17 — 2026-06-17

- **fix(inbox/gb-agent):** minimize the "Draft with me" panel to a status bar above the composer (BORD-740 follow-up). The panel previously expanded to cover the entire chat area and could not be closed — once a run reached a terminal state it stayed open with no dismiss and lingered across conversation switches. It is now a thin bar: a status dot (pulsing violet = drafting, **green = ready**, amber = handed off, red = failed) plus a click-to-expand disclosure for the full draft + reasoning trace + "Drop into composer" (height-capped + scrolls so it can never take over the screen), and an always-visible ✕ that dismisses the bar (cancelling a still-streaming run). `panelDismissed`/`panelExpanded` reset on conversation change and on a new run so a stale bar never bleeds across chats. New `gbAgentDraftWithMeClose` localized across all app locales.
- **chore(lint):** clear the last two repo biome errors in `website-widget-public.ts` (`noExplicitAny`/`suppressions/unused`). The ignore comments sat above a multi-line `expectData()` wrapper, so biome flagged them unused while the cast stayed flagged and the formatter kept relocating the comment; each boundary cast now sits on its own line directly under its ignore (formatter-stable). `biome check .` exits 0.

## v0.18.16 — 2026-06-15

- **feat(campaigns):** campaign safety preflight foundation (BORD-699/700/701). New `campaign_safety_audits` + `campaign_safety_audit_findings` tables (workspace-scoped, RLS via `app.has_workspace_access`, severity ladder hard_block→info, rolled-up severity counts, `recipient_set_hash`). A runnable preflight (`runCampaignSafetyPreflightInSupabase`) resolves campaigns by batchKey/ids, loads queued recipients (chunked), runs deterministic Switchbord-only gates (DNC/opt-out today) with a documented extension point for the identity-expanded travel gates, and records findings + a completed audit. An **opt-in** launch guard (`launchSafety.requireSafetyPreflight`) refuses launch unless the latest completed audit has zero hard blocks AND its `recipient_set_hash` matches the live queued recipient set — so changing recipients after an audit forces a re-run.
- **fix(campaigns):** adversarial-review hardening for the launch guard — the enable flag is read from raw metadata JSON so a malformed unrelated metadata field cannot silently disengage the gate (fail-closed); a batchKey audit recomputes the live hash over the whole batch family (matching the population the runner hashed) instead of a single campaign; an empty audit/live recipient set is refused rather than passing vacuously.
- **feat(gb-agent):** proactive draft context parity (BORD-853). Extracted the shared connector payload builders into `@repo/domain` (single implementation for the app manual path and the worker proactive path); `buildProactivePayload` now hydrates `campaignSummary`, `activeInquiry`, and `contact.email` (with opt-out gating) under the same redaction/bounding contract as the manual trigger, so proactive drafts no longer reach GBCA with thinner context.
- **feat(insights):** GB-Agent rollout + refinement analytics surface (BORD-741). New read-only, workspace-scoped aggregation + `/api/insights/gb-agent` route + Insights tab: requests/completions/timeouts/failures, outcome breakdown (sent_unmodified / sent_modified / rejected / abandoned), edit-distance distribution, time-to-send percentiles, and per-operator/per-mode/per-workspace trends.
- **feat(inbox/gb-agent):** composer GB-Agent trigger + amber draft insertion, Mode A (BORD-737). The manual draft trigger now lives on the composer's right edge as a `BotMessageSquare` icon button: immediate acknowledgement + animated thinking state, then on `draft_reply` the generated text is inserted into the composer through an explicit safe transition and the composer turns amber until the operator's first edit. Never overwrites existing operator text; a new inbound during generation shows a stale-context banner without cancelling. Desktop-only, no autosend. (This intentionally re-introduces the in-composer trigger that v0.18.15 had removed from the inbox chrome.)
- **feat(inbox/gb-agent):** connector draft completion/failure broadcasts + 60s timeout UX (BORD-738). The worker emits a Supabase Broadcast on draft-run completion and failure (no polling) and records the outcome; the client shows an immediate ack, subscribes to the terminal broadcast, surfaces a 60s timeout state instead of an indefinite spinner, and offers a dedupe-safe retry (a still-in-flight run returns a soft 409 already-queued and can never create a duplicate job).
- **chore(worker):** `WORKER_BUILD_MARKER` advanced through `bord-699-safety-preflight-v01690` → `bord-853-context-parity-v01691` → `bord-738-lifecycle-v01692` as the worker-consumed packages changed.

## v0.18.15 — 2026-06-15

- **feat(inbox):** compact the desktop chat pane controls so Freeform, Draft with me, and Template are icon-only actions in the right-side composer rail, preserving accessible labels while returning vertical space to the chat.
- **fix(inbox):** remove the manual GB-Agent draft-reply button and the workspace-level Stop AI controls from the inbox chrome.
- **fix(inbox):** tighten selected conversation metadata by showing the phone number without the subject separator dot and placing customer presence inline beside it.
- **test(inbox):** cover the compact composer/header source contract plus compact Draft-with-me rendering so status/reasoning copy does not spill into the narrow action rail.

## v0.18.14 — 2026-06-13

- **feat(inbox):** add Chrome-style conversation tabs above the desktop chat pane so operators can keep the latest open conversations in view without returning to the sidebar.
- **fix(inbox):** cap remembered tabs to the latest eight, refresh tab-selected conversations when they are no longer in the loaded list, and keep the tab strip recoverable when a remembered thread is being rehydrated.
- **test/i18n:** cover the tab sizing/state helpers and conversation tab metadata, and localize tab accessibility labels across supported app locales.

## v0.18.13 — 2026-06-12

- **feat(inbox):** add a top-right chat-pane "Copy chat" button that writes a structured JSON export to the clipboard. The export includes the canonical `/inbox?conversation=...` link, conversation UUID, client name/phone/email, channel/status/assignment/tags, conversation-level and inline CTWA ad context, hydrated GB/Travio client context, every loaded chat message with media/interactive/Flow-response summaries, pending AI draft cards, staged reply, selected template, pending attachment metadata, and the exact current composer text.
- **fix(privacy):** omit capability-bearing WhatsApp group invite links and raw Flow tokens from the copied payload while preserving operator-visible redacted Flow answers.
- **test(inbox):** cover the JSON builder so link/client/ad/message/Flow/composer fields are copied and hidden secrets are excluded.

## v0.18.12 — 2026-06-12

- **feat(inbox/gb-agent):** proactive draft (BORD-818) — auto-generate a GB-Agent draft on every new inbound WhatsApp message and stage it in the inbox composer before the operator arrives. Two-hop late-bind: the webhook adapter enqueues a lean `connector.proactive_draft` outbox job (delayed via `scheduled_at`, deduped per conversation/message); a new worker runtime late-binds the conversation/contact/endpoint and delegates to the existing `connector.draft_run` runtime, inheriting every no-auto-send safety gate (safeToAutoSend=false, requiresHumanApproval=true, human_review 409 block, SSRF endpoint validation before Vault token read). Configurable per workspace: `proactive_draft_enabled` toggle (default off), `proactive_draft_delay_seconds` (0–300, default 10), and `proactive_draft_label_filters` (empty = all conversations). Follow-up messages cancel the in-flight pending job and restart for the newest message.
- **fix(inbox/gb-agent):** adversarial-review hardening for the proactive path — the supersede lookup orders by `created_at desc` + `limit(1)` so a parallel-webhook race cannot make `.maybeSingle()` throw and silently drop the cancellation; `replaceProactiveDraftInSupabase` cancels ALL pending proactive jobs for the conversation by dedupe-key prefix (healing stray rows left by the race); the worker bounds the outbound thread to the 30 newest visible messages in chronological order (the connector contract caps at 50), filters internal operator notes, redacts emails/phones/secrets from message bodies, and truncates to 4096 chars (redaction parity with the manual trigger path); invalid stored endpoint URLs now skip gracefully instead of burning retries. Worker build marker bumped to `bord-818-proactive-draft-v01686`.

## v0.18.11 — 2026-06-09

- **fix(settings):** expose the Meta Ads / Marketing API credential card directly on the active WhatsApp channel settings page so operators can configure `meta-ads-token` or reuse the existing WhatsApp token without hunting through legacy provider panels.
- **docs(insights):** document where to configure Meta Marketing API credentials, the required scopes for Insights/Billing, the `act_...` ad-account id format, and the GB Viaggi reuse-token setup.

## v0.18.10 — 2026-06-09

- **feat(insights):** add WhatsApp billing/charges ingestion from Meta WABA analytics (BORD-852). The daily sync reads each workspace WABA's native currency, `pricing_analytics` category/type/volume/cost rows, and legacy `analytics` sent/delivered counts through Vault-backed Meta tokens, then stores local rollups so `/insights` never calls Meta on page load.
- **feat(insights):** add a Billing tab with messages sent/delivered, delivered-by-category, free vs paid splits, and approximate total charges in the WABA currency, including Meta's approximate-data disclaimer.
- **chore(cron):** register a `CRON_SECRET`-guarded daily billing sync route for `apps/api`, with workspace-scoped RLS rollup tables and server-side manual refresh support.

## v0.18.9 — 2026-06-09

- **feat(whatsapp/capi):** add ledger-first Meta Business Messaging CAPI instrumentation for Click-to-WhatsApp: captures `ctwa_clid` on inbound messages and conversation attributions, adds channel-scoped CAPI dataset bindings and health reporting, queues deterministic `Lead`, `QuoteRequested`, and status-3 `Purchase` events, and dispatches them through the existing `meta.capi.dispatch` outbox worker with dry-run previews, verified-live guards, Authorization-header token handling, and retry persistence.
- **feat(scripts):** wire bounded Travio/UDB travel-context imports into the CAPI quote/purchase bridge when a conversation is supplied, carrying only safe reservation ids/status/value/destination fields and preserving contact/workspace scoping.
- **fix(security):** enforce workspace-scoped CAPI event lookup from outbox jobs, tenant-consistent composite FKs on the new ledger, contact opt-out/deleted/blocked suppression, and a worker build marker bump so Railway deploys the new dispatcher.

## v0.18.8 — 2026-06-09

- **feat(insights):** flesh out `/insights` with a WhatsApp channel selector, date-range presets, and a settable per-workspace default channel (`workspaces.default_insights_channel_id`); all messaging/spend/CTWA rollups are now channel- and window-scoped via SSR search params (BORD-847).
- **feat(insights):** add a Conversation Sources view — a daily stacked bar classifying every started conversation as organic, campaign response, or Meta ad using first-touch precedence (never double-counted), with per-campaign and per-ad daily drill-downs (BORD-850).
- **feat(insights):** add a Meta campaign comparison that lists campaigns directly from the workspace ad account and joins them against enriched click-to-WhatsApp attributions to compare conversations, leads, and replies per Meta campaign; degrades to a "link Marketing API" hint when no ads token is configured (BORD-851).
- **feat(settings):** store a Meta Marketing API token in Supabase Vault (new `meta-ads-token` secret kind) plus a per-channel `meta_ad_account_id`, with a settings panel and server-side validation; an existing WhatsApp token with `ads_read` can be reused (BORD-849).
- **feat(db):** add `messaging_events.channel_id` (backfilled from conversations/messages) so messaging funnels can be scoped per WhatsApp number (BORD-848).
- **fix(insights):** classify conversation sources by a conversation-scoped attribution lookup rather than an independent `first_seen_at` window, so late-enriched or clock-skewed click-to-WhatsApp attributions are never silently misclassified; chunk high-cardinality `in()` lookups to avoid PostgREST URL-length failures.

## v0.18.7 — 2026-06-07

- **feat(scripts):** add a UDB-backed travel-context builder for GB-Agent Draft with me. Contacts with `sourceClientMasterDataId` can now be enriched from UDB `reservations` and `reservation_pax` into bounded `gb_travel_context_v1` snapshots: structured party counts, child ages derived from birth dates, confirmed/recent quote trip dates, preferred August seasonality, and safe rooming highlights such as dietary needs or room-position preferences. The builder strips names, surnames, documents, phones, emails, raw UDB payloads, and prices; UDB access uses `psql` environment variables so the database URL is not exposed in process arguments.

## v0.18.6 — 2026-06-07

- **fix(worker):** make the Realtime outbox-job listener self-healing (BORD-835). The worker's `postgres_changes` subscription on `outbox_jobs` previously only logged on `CHANNEL_ERROR`/`TIMED_OUT`; across repeated Railway reconnects the server-side `realtime.subscription` rows accumulated and eventually exhausted the Supabase connection pool, surfacing as Cloudflare 522s on every PostgREST path including webhook ingest. The listener now explicitly removes the wedged channel and resubscribes with bounded exponential backoff (resetting on a healthy `SUBSCRIBED`), and disposes cleanly on shutdown. Job-pickup correctness is unaffected — the 1 s polling loop remains the source of truth and this listener is purely a latency optimization.
- **fix(db):** bound `service_role` so no single statement or abandoned transaction can pin a pooled connection (`statement_timeout=60s`, `idle_in_transaction_session_timeout=30s`, `lock_timeout=15s`). `anon`/`authenticated` already had ceilings; `service_role` (webhook ingest + worker) had none. Public-role ceilings are re-asserted idempotently as a fail-closed guard.
- **test(worker):** cover the self-healing resubscribe path — teardown-before-reconnect, exponential backoff and reset, `TIMED_OUT`/`CLOSED` handling, and no-resubscribe-after-stop.

## v0.18.5 — 2026-06-07

- **fix(inbox):** harden GB-Agent Draft with me context, status handling, and operator feedback. The stream hook now treats a closed stream without an explicit `draft_created` final frame as an error instead of claiming "Draft ready in composer" while leaving the composer empty. Draft with me shows a visible animated thinking indicator while streaming, uses strict calendar-date validation for travel context, and drops unsafe policy-control composer guidance while redacting credential, booking-reference, phone, and email forms before sending operator guidance to GBCA.

## v0.18.4 — 2026-06-07

- **feat(workflows):** bridge signed inbound webhooks into workflow definitions. Webhook configs can now carry a workspace-scoped `workflow_id`, preserving HMAC verification, idempotency handling, redacted request logging, and legacy direct template-send behavior for unlinked configs.
- **feat(workflows):** add the first constrained webhook workflow dry-run runner. Linked webhooks create summarized `workflow_runs` and `workflow_run_steps` records for `send_template` actions without sending WhatsApp messages, and invalid signatures never invoke the workflow runner.
- **feat(webhooks):** expose webhook-trigger workflows in the inbound webhook settings payload and creation flow so new webhook endpoints can be tied to the Workflows registry while live promotion remains locked behind dry-run safety.

## v0.18.3 — 2026-06-07

- **fix(inbox):** keep the selected conversation's hydrated GB/Travio client context (and full message history) when a broad list refresh runs. `listConversationsKeyset` rows intentionally omit `clientContext` (PII stays out of the list path/cache); the broad-refresh apply path preserved only `messages`, so a realtime/idle/filter-triggered refresh wiped the bio-pane travel card a few seconds after it hydrated. Extracted `applyBroadRefreshPreservation`, which mirrors `mergeConversations` — an `undefined` incoming `clientContext` means "keep what we already had" — and added a regression test that fails against the prior messages-only logic.

## v0.18.2 — 2026-06-06

- **feat(workflows):** add the workspace-scoped workflow definition foundation: `workflow_definitions`, `workflow_runs`, and `workflow_run_steps` with RLS, status/trigger checks, safe JSONB summary fields, and run-step indexes.
- **feat(workflows):** add database adapters and app API routes for listing/creating draft workflows with server-derived workspace/user scope.
- **feat(workflows):** back the Workflows registry with real workflow definitions while preserving the PR1 empty-state shell when no definitions exist.

## v0.18.1 — 2026-06-06

- **feat(workflows):** add the first-class workspace Workflows navigation item and read-only landing surface for composable automations across webhooks, buttons, message events, schedules, and templates.
- **feat(webhooks):** bridge existing inbound webhook settings into Workflows with a clear migration banner while preserving the current webhook configurator path.
- **chore(release):** hop the release train to v0.18.1 for the BORD-828 Workflows PR1 slice.

## v0.16.87 — 2026-06-06

- **feat(scripts):** add `scripts/import-contact-travel-context.mjs` — the validated, idempotent loader that upserts bounded `gb_travel_context_v1` snapshots into the server-only `contact_travel_context_snapshots` table (the read/display/inject wiring shipped in v0.16.86). Mirrors `import-travio-practice-links.mjs`: `--dry-run`/`--apply`, JSONL or JSON-array input, contact-ownership validation against `contacts (workspace_id, id)`, upsert on `(workspace_id, contact_id)`, JSON report. Hardening: re-clamps every field to the bounded shape, enforces the 16KB context ceiling, and **skips** any row carrying disallowed PII keys anywhere (surname/lastName, phone, email, taxCode/fiscalCode, document/passport, address, dob/birthDate, IBAN, etc.). Verified end-to-end against production (dry-run + apply + read-back, then test row removed). The UDB→file extraction remains GB-side tooling outside this repo.

## v0.16.86 — 2026-06-06

- **feat(inbox/gb-agent):** wire UDB travel/customer context into the `/inbox` bio pane and the GB-Agent "draft-with-me" context. Adds a server-only `contact_travel_context_snapshots` table (RLS on, no anon/authenticated grants, composite workspace FK, JSONB size guard) as the source of truth for the bounded `gb_travel_context_v1` summary (family composition + child ages, destination history/preferences, recent quotes, last confirmed trip, budget proxies). Domain `ConversationClientContext` gains an additive `travel` field; a new tolerant DB adapter (`fetchTravelContextsByContactIds`) hydrates it **only** on selected-conversation direct hydration (`getConversationByIdFromSupabase` / `markConversationReadInSupabase`) — never on the list/envelope path or the inbox cache. The inbox `CampaignClientContextCard` is extended with family / preferences / history / budget sections (still re-validating Travio practice links at render time). The GB-Agent connector request schema gains a strict, bounded `customerTravelContext`, and `buildPayload` sanitizes the snapshot (strips names/surnames, master-data id, raw LTV) before injection. Behind the existing GB Travio workspace gate; no loader populates the table yet, so the surface is dormant until the UDB loader ships.

## v0.16.85 — 2026-06-04

- **chore(db):** migration hygiene — make `broadcast_outbox_status_check` idempotent (name-agnostic drop + re-add; audit M-1) and add a real `conversation_attributions_source_type_check` constraining source_type to `ad`/`post`/`referral_conversion` (the misnamed `_provider_source_check` only enforced `provider <> ''`; audit L-1). Constraint-only, additive, no data change. Both migrations are idempotent/re-run-safe.

## v0.16.84 — 2026-06-04

- **feat(inbox):** apply the **meta** conversation label to URL-only Click-to-WhatsApp referrals. Meta sometimes delivers an inbound `referral` object carrying only a `source_url` (e.g. a `https://fb.me/...` click-through link) with no `source_type`/`source_id`. Previously these fell through the attribution gate entirely — no `conversation_attributions` row AND no label — so operators had no signal the thread originated from a Meta link. The webhook processor now treats any present referral object (attributable ad/post OR a URL-only/headline/body-only referral) as a Meta-arrival signal and ensures the **meta** label. Attribution-row creation stays gated on attributable sources (`ad`/`post`) only — we don't fabricate ad/post attribution we can't stand behind. Going forward this closes the gap for the URL-only referral cohort; existing such conversations can be recovered by reprocessing their stored webhooks with `scripts/backfill-webhook-reprocess.mjs --referral-only`. Adds `hasMetaReferralSignal` + regression tests. Worker build marker bumped for fresh Railway deployment.

## v0.16.83 — 2026-06-04

- **feat(inbox):** send GB-Agent a first-class active-inquiry packet for Draft with me / queued draft parity with the GBCA playground. The shared connector builder now keeps the existing bounded `messages` window for compatibility, and additionally sends `context.activeInquiry` with full visible conversation history up to the selected inbound (internal/future messages excluded), a redacted transcript string, Flow response text, and source/ad cards carrying Meta post/ad/referral copy plus campaign/ad/creative/UTM names. The worker parser preserves the same packet for queued jobs, the domain contract accepts it, raw phone remains redacted-only, message-body emails remain redacted, and raw `contact.email` still travels only as approved contact metadata unless opt-out exists.

## v0.16.82 — 2026-06-04

- **fix(security):** narrow `conversation_attributions` RLS to read-only for workspace members. An audit found it was the only recently added table with a `FOR ALL` policy, letting any authenticated workspace member INSERT/UPDATE/DELETE CTWA attribution rows (`source_id`, `utm_*`, `enrichment_status`, headline) directly via PostgREST. All application access runs through the service-role admin client (which bypasses RLS), so the new SELECT-only policy (`20260604120000_conversation_attributions_rls_select_only.sql`) matches the service-role-write posture of every sibling table without affecting any legitimate write path. anon was already blocked. Also applies the previously-merged-but-unpushed `20260603150000_status_only_referral_conversion_attributions.sql` backfill to production (Meta status-only `referral_conversion` attributions for threads where Meta omitted the inbound `referral` object), recovering attribution + the `meta` conversation label for those conversations.
- **chore(ops):** add `scripts/backfill-webhook-reprocess.mjs` — re-enqueues stored `webhook_events` through the normal `process_webhook_event` worker pipeline (`processStoredWebhookEventInSupabase`) to re-derive side effects (CTWA attribution, consent, journey/campaign routing) from the original Meta payload after a parser or migration change. It never re-contacts Meta and is idempotent — messages dedupe by `(workspace_id, provider_message_id)`, contacts/conversations are find-or-create, attributions use `ON CONFLICT DO NOTHING` — so reprocessing cannot create duplicate inbox rows. Uses a distinct `backfill:<reason>:<id>` dedupe key so enqueue itself is idempotent and never collides with the original ingest job.

## v0.16.81 — 2026-06-04

- **fix(inbox):** bring GB-Agent Draft with me closer to playground context fidelity without widening the strict GBCA connector schema. The shared queued/streaming payload builder now extracts a latest inbound message-history email into `contact.email` when the profile lacks one and no opt-out exists, keeps the raw email out of message bodies, preserves prior quote context for email-only follow-ups, and carries organic Meta post/CTWA referral copy through the existing `campaignSummary` fields (`source: "unknown"`) so GBCA can infer product/date context. The Draft with me composer now uses the authoritative final GBCA draft body over any partial deltas and continues to ignore trace/reasoning frames.

## v0.16.80 — 2026-06-04

- **fix(inbox):** stop the GB-Agent active-inquiry Flow anchor from starving connector context. The v0.16.74 anchor collapsed the bounded thread window to just the prompt immediately before the latest WhatsApp Flow response, so when a customer continued an inquiry with fragmented free-text WhatsApp messages (structure, party size, board type, dates on separate lines) `Draft with me` only saw one or two messages and re-asked details the customer had already given. The Flow boundary is now a *soft* anchor: it may only trim older context when at least `MIN_VISIBLE_CONTEXT_MESSAGES` (12) recent visible messages still remain after trimming, otherwise the full recent visible window up to the selected inbound is sent. `MAX_CONTEXT_MESSAGES` raised 12 → 30. Redaction, Flow Response text, campaign summary, future/internal exclusion, and the no-auto-send invariant are unchanged.

## v0.16.79 — 2026-06-04

- **feat(inbox):** operator opt-out override from the conversation actions menu. The `/inbox` chat-pane dropdown (desktop + mobile) gains an "Override opt-out" item that opens a popup card with an optional reason field. Submitting calls the new transactional `apply_consent_override` RPC, which atomically records a first-class `consent_events` row (`event_type='opted_in'`, `source='override'`) capturing the acting operator (`actor` + `metadata.overriddenBy`/`overriddenByName`), the optional reason, and the previous consent state for the audit trail, then re-syncs the legacy `contacts.subscriber_status` to `subscribed` in the same transaction so the send-eligibility gate stops suppressing the contact. Hard-`blocked` contacts are refused (returns `409 contact_blocked`) — the inbox override only clears a soft opt-out and never silently re-enables a hard block. Migrations: `20260602000000_consent_override_source.sql` adds `'override'` to the `consent_events.source` CHECK; `20260602010000_apply_consent_override_rpc.sql` adds the service-role-only transactional RPC. The consent ledger remains the audit record — no new table.

## v0.16.78 — 2026-06-03

- **feat(inbox):** linkify URLs in rendered message bubbles and pending AI-draft previews. A shared `LinkifiedText`/`detectLinks` helper turns `http(s)://` and bare `www.` URLs into clickable anchors (opened in a new tab with `rel="noopener noreferrer nofollow"`), composing with the existing WhatsApp text formatting so links inside `*bold*`/`_italic_`/`~strike~` spans are clickable while URLs inside triple-backtick `code` spans stay verbatim. Only `http(s)`/`www.` hosts are linkified, so hostile `javascript:`/`data:` schemes can never become anchors. The editable composer textarea is intentionally left as-is — links are not clickable while the operator is still editing.

## v0.16.77 — 2026-06-03

- **feat(inbox):** pass approved known contact email context to GB-Agent when no opt-out flag is present. Queued draft runs, Draft with me streaming, the worker runtime, and the strict connector domain schema now preserve `contact.email`/`emailSource`, set `emailOptOut` for opted-out contacts, and keep raw phone and message-body email redaction intact. The worker build marker is bumped for fresh Railway deployment.

## v0.16.76 — 2026-06-03

- **feat(inbox):** render WhatsApp text formatting markers inside inbound and outbound message bubbles. Operators now see `*bold*`, `_italic_`, `~strikethrough~`, and triple-backtick monospace spans as formatted text while customer-supplied HTML remains escaped as plain text.
- **feat(inbox):** replace the one-click thumbs-up reaction action with a WhatsApp-style reaction emoji picker. The action opens a compact defaults row plus searchable emoji grid and sends the selected emoji as the Meta reaction payload, while keeping reactions limited to inbound messages with provider IDs per Meta's reaction-message constraints.

## v0.16.75 — 2026-06-03

- **feat(inbox):** preserve GBCA checkout-link drafts end-to-end. URL-bearing GB-Agent connector responses now persist the customer-visible `/book/<slug>` link in the pending draft body, keep the matching safe `external_reference` checkout evidence available to operator-only preview surfaces, and retain the no-auto-send/human-approval contract. The worker build marker is bumped for fresh Railway deployment.

## v0.16.74 — 2026-06-02

- **fix(inbox):** anchor GB-Agent connector context to the current active inquiry when a WhatsApp Flow response is present. The bounded thread window now starts at the immediately preceding visible operator/ad prompt before the latest Flow reply, dropping older trip requests such as stale Ferragosto/party-size context so `Draft with me` no longer blends unrelated historical inquiries into the current draft.

## v0.16.73 — 2026-06-02

- **feat(inbox):** pass a safe redacted campaign/ad summary into GB-Agent connector context. The strict connector request now allows `context.campaignSummary`, Switchbord builds it from conversation campaign/CTWA attribution (`source`, campaign/ad names, headline, ad body preview, public source URL), and both queued `draft_run` and streaming `draft_with_me` include it after stripping raw phone/email. Worker parsing forwards the field and `WORKER_BUILD_MARKER` is bumped so Railway serves the fresh worker bundle.

## v0.16.72 — 2026-06-02

- **fix(inbox):** include readable WhatsApp Flow answers in GB-Agent connector message context. Flow replies whose visible body is only `Sent` now carry a safe `Flow Response` block built from `message.meta.flowResponseRedacted` (for example period, party, destination), while continuing to hide `flow_token`, raw provider JSON, raw phone/email, internal notes, and future messages. This closes the most important Draft with me/playground divergence where Switchbord stripped active trip truth before GBCA could generate.

## v0.16.71 — 2026-06-02

- **fix(inbox):** prevent PostgREST GET URL overflows for large label and assignee conversation filters. Label/assignee membership, archive/group filters, ordering, and offset/keyset pagination now run inside the new service-role-only `list_filtered_conversation_ids` Postgres function, which returns only a URL-safe current page of IDs for the existing conversation hydration path. This removes the unbounded `.in("id", hundreds-of-uuids)` URL that caused Supabase/PostgREST 400s and inbox 500s on labels with large conversation counts, while preserving current keyset pagination semantics.
- **fix(database):** scope `conversation_label_links` directly by `workspace_id` when resolving label-filtered conversations, using the denormalized workspace column from BORD-732 and removing the second overflow-prone scoping query against `conversations`.
- **test(database):** cover the filtered-conversation-id RPC adapter arguments and retain label/assignee filter regression coverage.

## v0.16.70 — 2026-06-02

- **feat(inbox):** render inbound WhatsApp interactive button and list replies as structured operator-visible chips inside the message bubble instead of plain text. The pipeline now normalizes button/list reply ids, titles, and list-row descriptions, persists them in the message payload, exposes them on `Message.meta`, preserves them through the Dexie/liveQuery cache whitelist, and includes them in scoped realtime broadcasts so fresh interactive replies materialize immediately without waiting for a debounced refresh.
- **test(inbox):** add regression coverage for parser normalization, database/domain mapping, Dexie metadata preservation, realtime hydration, message-bubble rendering, comparator invalidation, and all-locale i18n labels.

## v0.16.69 — 2026-06-02

- **fix(inbox):** send a bounded whole-thread context to GB-Agent connector payloads instead of only the selected inbound message. Both queued `draft_run` and streaming `draft_with_me` now include the recent chronological non-internal conversation context (capped at 12 messages), while continuing to redact phone, omit raw email, truncate bodies, normalize datetimes, and exclude internal notes/raw provider payloads. This closes the gap where GBCA's playground-style `draft_stream` endpoint was capable of whole-thread generation but Switchbord still fed it a single-message context.

## v0.16.68 — 2026-06-01

- **fix(inbox/i18n):** add the mobile inbox detail/contact namespace keys used by the mobile conversation pane across every app locale. The mobile detail component calls `useTranslations("inbox.mobile.detail")` for composer buttons/placeholders and the contact pane calls `useTranslations("inbox.mobile.contact")` for the back button, but the bundles only had those labels at the `inbox.mobile` root or misplaced under `detail`. Italian production users therefore saw repeated `MISSING_MESSAGE: inbox.mobile.detail.* (it)` errors and React #418 hydration fallout on `/inbox`. The hotfix copies each locale's existing mobile labels into the namespaces the components actually use, preserving English fallbacks where locales already relied on them and avoiding guessed translations.
- **test(inbox/i18n):** add a regression test asserting every configured app locale includes the mobile detail/contact keys consumed by `inbox-mobile-layout.tsx`.

## v0.16.67 — 2026-06-01

- **fix(inbox):** stop the realtime broadcast socket from tearing down on every filter change. The workspace subscribe effect was keyed on `refreshConversations`, which transitively depends on the active label/assignee/archived filters, so each filter toggle re-subscribed all three broadcast channels — surfacing repeated `WebSocket is closed before the connection is established` errors in the console and dropping events during the reconnect window. The three realtime callbacks are now held in refs and the effect is keyed on `[workspaceId]` alone, giving one stable connection per session.
- **feat(inbox):** render customer emoji reactions as a WhatsApp-style badge on the message they reacted to, instead of a standalone `[reaction] 👍` text bubble. Folding happens at render time from the reaction's persisted `meta.reactionTargetProviderMessageId`/`reactionEmoji` (read-mapped from both the flat outbound shape and the nested inbound `payload.reaction`), so no schema change is needed. Only the latest reaction per direction survives, removals (empty emoji) drop the badge, and a reaction whose target is outside the loaded window degrades to a compact "Reacted to a message" chip rather than being lost.
- **feat(inbox):** parse and display inbound quoted replies. WhatsApp's `context.id` on a customer reply is now normalized to `quotedProviderMessageId`, persisted in the message payload, surfaced on `Message.meta`, and rendered as a quoted snippet (author + preview) above the reply bubble — with a generic "Replying to a message" affordance when the quoted message is outside the loaded window.
- **feat(inbox):** make the operator "Reply" action a real threaded reply. It now stages the target in a chip above the composer (with cancel) instead of injecting `> text`, and on send forwards Meta's `context: { message_id }` so the quote reaches the customer's phone. The outbound bubble renders its own quote optimistically. Replies are gated to messages that already have a `providerMessageId` (Meta rejects unknown reply targets) and apply to freeform/media sends only. Realtime broadcast payloads and the realtime→cache bridge were extended to carry reaction/quote meta so these render immediately without waiting for the debounced HTTP refresh. No database migration required.

## v0.16.66 — 2026-06-01

- **ui(inbox):** add a tactile selection treatment to the conversations list. Selecting a chat now plays a slight "depress" animation (a subtle scale-down on press, gated behind `motion-safe`) and the active conversation is surrounded by a thicker emerald ring on all sides (`ring-2 ring-inset ring-emerald-500`, `dark:ring-emerald-400`) instead of the previous 1px neutral inset border. The emerald ring applies across all selection states (read/unread/review) so the active row is unmistakable.
- **fix(inbox):** make outbound (send-side) chat bubbles opaque again. They had regressed to a translucent emerald tint (`bg-success/10`, dark `/20`, #1385) that let the tiled chat background bleed through. Introduces a registered, opaque `success-surface` theme token (light emerald in light mode, deep emerald in dark mode) and paints outbound bubbles with it — keeping the purge-safety that motivated the move off `bg-emerald-100` (#1376) while restoring a solid fill.
- **feat(inbox):** handle customers returning via a SUBSEQUENT CTWA ad. Previously a second ad click overwrote the single top-of-thread attribution card, erasing the original ad context. The top card is now pinned to the first (origin) ad — both the list and single-conversation hydrators select the earliest `first_seen_at` — and every later ad re-entry renders its own compact inline orange box at the message where it landed. Inline boxes derive from the per-message `ctwaReferral` already persisted on inbound rows (now surfaced on `Message.meta.ctwaReferral`), so no schema change or migration is required.

## v0.16.65 — 2026-06-01

- **fix(inbox):** send GBCA's strict `connector_draft_run_request_v1` envelope from the `draft_with_me` stream proxy instead of the internal `connector.draft_run` outbox-job payload shape. The broken stream path reached GBCA and emitted `Request received`, then failed validation before `Redacted context validated` because fields such as `enabled`, `connectorRunId`, `endpointUrl`, `expectedEndpointHost`, `conversationId`, and `mode` are not part of the strict GBCA request schema. The proxy now converts the shared internal payload into the same schema-validated request envelope the worker uses before calling GBCA.
- **fix(inbox):** include a redacted `phoneE164Redacted` value for production contacts that expose snake_case `phone_e164`, while continuing to omit raw phone and raw email from the connector payload. This wires phone context safely into both queued `draft_run` and streaming `draft_with_me`; raw email remains out of scope until the Switchbord+GBCA contract grows an explicit redacted email/identity-token field.

## v0.16.64 — 2026-06-01

- **ui(inbox):** move the GB-Agent draft controls out of the conversation action row and into the composer footer so AI drafting is colocated with reply composition. Both the queued “Draft reply with GB-Agent” action and the streaming “Draft with me” action now use the violet primary treatment, matching the requested purple affordance while preserving all existing access gates and draft/composer safety behavior.

## v0.16.63 — 2026-06-01

- **fix(inbox):** normalize GB-Agent connector message timestamps to strict ISO `Z` datetimes before queueing `connector.draft_run` jobs or proxying `draft_with_me` streams. Supabase/Postgres can return `timestamptz` strings with numeric offsets such as `2026-06-01T10:14:24+00:00`; GBCA's strict `z.string().datetime()` rejected that shape at `messages[0].createdAt`, causing worker-side draft-run failures and the inbox's 90s "GB-Agent draft timed out" client message. Payloads now emit `new Date(createdAt).toISOString()` (for example `2026-06-01T10:14:24.000Z`), with regression coverage on the queued connector route and the shared stream proxy payload builder.

## v0.16.62 — 2026-05-31

- **feat(inbox):** Slice 5 of the GB-Agent operator-copilot roadmap (Switchbord side) — a flag-gated-OFF “draft with me” streaming path. A new server proxy route consumes the GBCA `/api/agent/draft-stream` endpoint and re-streams a sanitized Server-Sent-Events feed (trace / draft_delta / final / error) to the inbox; only the final customer-facing reply is dropped into the composer, never auto-sent. The Vault bearer (`gb-agent-tool-surface-token`) is read just-in-time server-side and never reaches the client; every upstream frame is re-shaped to the documented contract (dropping unknown fields), and `safeToAutoSend:false` / `requiresHumanApproval:true` are re-asserted on the final envelope.
- **refactor(inbox):** extract the GB-Agent connector SSRF/endpoint hardening and the redacted payload builder into a shared `gb-agent-connector-request` module imported by both the existing `connector-drafts` route and the new stream proxy (no guard weakening; existing route behavior unchanged).
- **feat(inbox):** `use-gb-agent-draft-stream` client hook (SSE parse, draft accumulation, abort) and a `draft_with_me` trigger that is hidden unless the per-operator access mode is allowed, shows a collapsed-by-default reasoning/trace surface, and inserts only the final draft into the composer. Localized across all 7 locales. The mode stays OFF by default until the GBCA endpoint is deployed and the redaction boundary is signed off.
- **test:** stream proxy route (access gate, not-configured, frame sanitization, bearer never client-visible), the client hook (setDraft only on final, trace never enters composer, abort path, human_review handoff), the trigger component, and the refactored existing connector-drafts route.

## v0.16.61 — 2026-05-31

- **feat(inbox):** Slice 4 of the GB-Agent operator-copilot roadmap — capture per-draft outcome telemetry on the existing `responder_runs` audit row when an operator acts on a GB-Agent draft. Distinguishes `sent_unmodified` (`accepted`) from `sent_modified` (`accepted_edited`) and records `dismissed`/`timeout`/`failed`, with SHA-256 content hashes, edit distance + clamped ratio, char counts, and server-computed time-to-action. No raw customer text enters analytics — only digests and metrics.
- **feat(database):** the DB-owned accept RPC `accept_message_draft_for_dispatch` now takes the operator's final (possibly edited) content (`p_final_content`, 6-arg; the prior 5-arg signature is dropped in the same migration to avoid overload ambiguity), sends that content, and stamps the telemetry in-transaction so the accept stays a single owned transaction. `digest()` is schema-qualified (`extensions.digest`) for the RPC's pinned `search_path`.
- **feat(inbox):** new dismiss route records an abandon outcome (telemetry-only — no send, no draft transition) behind the same GB-Agent access gate, via a TOCTOU-safe single guarded UPDATE that can never overwrite a terminal accept/reject. The accept route forwards `finalContent` parsed defensively after the `human_review` 409 hard-block, so bodyless accepts never 500.
- **test:** database adapter + migration-integrity coverage (final-content forwarding, outcome parsing, non-send outcome recorder), accept-route finalContent/bodyless/gate-order cases, and dismiss-route access + recording.

## v0.16.60 — 2026-05-31

- **feat(inbox):** Slice 2 of the GB-Agent operator-copilot roadmap — polish the inbox draft trigger UX. Rename the trigger to “Draft reply with GB-Agent” (localized across all 7 locales) and add inline run state: a `thinking` affordance after a successful queue or a soft `409 already_queued`, a 90s client-side `timeout` that re-enables the button so the operator can re-run, and a `staleContext` warning when a newer inbound message arrives mid-flight (warn-and-keep — the in-flight signal is no longer silently reset).
- **feat(inbox):** auto-clear the in-flight trigger state once a pending draft lands, leaving the existing pending-draft banner as the authoritative “ready” surface. Purely client-side: no API, worker, connector-contract, or defense-in-depth-gate changes; the GBCA bearer stays server-side.
- **test(inbox):** extend the GB-Agent draft trigger suite to cover thinking/timeout/stale-context/auto-clear states and the rename.

## v0.16.59 — 2026-05-31

- **perf(inbox):** replace offset-based conversation-list pagination with keyset (cursor) pagination ordered by `(last_message_at DESC, id DESC)`. Offset paging re-fetched already-seen rows whenever realtime reordered the list (a new message bumps a conversation to the top), so "load more" merged duplicates and appeared to do nothing — worst under the "Mine" assignee filter — and nothing loaded past the 250-row window at all. Keyset paging continues strictly after the oldest loaded `(last_message_at, id)` frontier via a monotonic server cursor, so it is immune to reordering and has no ceiling. Adds a composite index `(workspace_id, archived_at, last_message_at DESC, id DESC)` and gives the SSR seed query the matching `id` tie-breaker.
- **feat(inbox):** comprehensive inbox search. Operators can now search a person's name **and** words from the chat in one query (e.g. "Maria invoice"): a new combined path finds candidate contacts by any token (name/phone/email, fuzzy), then runs a websearch (token OR token) message full-text search constrained to those conversations and ranks combined hits highest. Multi-word queries auto-route to this path alongside phone/email. Workspace-scoped, hard-capped, `.in()` batched, and PostgREST or-grammar input sanitized so punctuated queries can't error.
- **fix(inbox):** restore translucent emerald send-side bubbles using the `success` theme token at low opacity (`bg-success/10`, dark `/20`). `success` is a registered theme token, so unlike a one-off `emerald-*` palette utility it is always present in the production bundle and dark-mode safe.
- **test(inbox):** keyset cursor math + frontier helper, route cursor contract, combined search (punctuation tolerance, cross-workspace isolation), and the updated outbound-bubble regression guard.

## v0.16.58 — 2026-05-30

- **fix(inbox):** defer the desktop selected-thread `react-virtuoso` renderer until after the first client mount, so the server and initial client paint use the same static message-list markup and avoid production hydration error events on `/inbox`.
- **fix(inbox):** keep the post-hydration virtualized renderer for runtime scrolling/performance while preserving the CTWA attribution card, date separators, media groups, lightbox, and flow-response rows through one shared render-item path.
- **test(inbox):** cover the virtualization mount gate so it cannot regress into pre-hydration virtualization.

## v0.16.57 — 2026-05-30

- **fix(inbox):** restore the orange Meta/CTWA attribution card inside the virtualized inbox thread so operators can see which campaign/ad/post a customer clicked before asking for “this”.
- **fix(inbox):** keep attribution cards in the shared desktop/mobile message render model and target virtualized bottom-scroll by render item count so prepended non-message rows do not break bottom positioning.
- **test(inbox):** cover CTWA attribution card insertion ahead of virtualized message rows.

## v0.16.56 — 2026-05-30

- **fix(inbox):** harden outbound chat bubbles by returning sent-message styling to theme-token `primary` tints instead of one-off emerald palette utilities, so optimistic/outbound rows retain visible paint across production bundle and theme variants.
- **test(inbox):** add regression coverage proving outbound bubbles use the theme-token classes and still render freshly sent body text.

## v0.16.55 — 2026-05-30

- **fix(observability):** capture server-side 500s in Sentry across all API routes. Sentry's `onRequestError` only fires for unhandled throws, but every route catches errors and maps them to a `NextResponse.json({...}, { status: 500 })` — so server 500s were invisible in Sentry while client-side render errors dominated the issue list. Added `captureException(error)` before every catch-all 500 return across 103 route handlers (156 sites) in `apps/app` and `apps/api`; known 4xx branches are left untouched.
- **feat(observability):** instrument the Railway worker with Sentry (`@sentry/node`). Adds init (service=worker tag, `NODE_ENV` environment, `RAILWAY_DEPLOYMENT_ID` release), `uncaughtException`/`unhandledRejection` handlers, `captureException` on permanently-failed outbox jobs, `captureMessage` on Realtime channel errors, and a re-entrancy-guarded graceful shutdown that flushes Sentry before exit. No-op when `SENTRY_DSN` is unset.
- **feat(observability):** wire the PostHog↔Sentry bridge so Sentry issues link to the PostHog session replay (`$sentry_dsn` / `$sentry_organization` / `$sentry_project_id` super-props).

## v0.16.54 — 2026-05-29

- **perf(inbox):** virtualize the desktop selected conversation message history with `react-virtuoso`, rendering only the visible message rows plus overscan on long threads.
- **perf(inbox):** preserve bottom-stick and remembered-position behavior with virtualized scroll commands while keeping lightbox and media-group rendering intact.
- **test(inbox):** cover virtualized scroll-command mapping for bottom, restore, and preserve intents.

## v0.16.53 — 2026-05-29

- **perf(inbox):** add opt-in debug timing for selected-thread render-model construction and cache-disabled direct message fetch/apply phases without logging workspace, conversation, contact, phone, email, name, or body values.
- **perf(api):** expose safe `Server-Timing` metrics for the inbox messages sync route so network traces can distinguish auth, query parsing, list, and total handler time.
- **test(inbox):** cover performance payload sanitization, count bucketing, debug gating, and server-timing header formatting.

## v0.16.52 — 2026-05-29

- **perf(inbox):** memoize message bubbles with a focused comparator so composer, lightbox, and unrelated thread state changes avoid repainting unchanged rows.
- **perf(inbox):** stabilize common desktop and mobile message-row handlers, including draft approve/dismiss and lightbox open callbacks.
- **test(inbox):** cover message-bubble comparator invalidation for status, media, metadata, run-boundary, override, and handler changes.

## v0.16.51 — 2026-05-28

- **fix(db):** swallow benign unique-constraint races at the database layer instead of letting them surface as `ERROR  duplicate key value violates unique constraint …` lines in the Supabase logs. The three hot paths involved — `conversation_label_links` (operator clicks a label twice / two tabs), `outbox_jobs(workspace_id, dedupe_key)` (Meta retries the same webhook before the previous response lands), and `webhook_events(dedupe_key)` (two concurrent Meta deliveries race past the SELECT-before-INSERT existence check) — now use `upsert(..., { onConflict, ignoreDuplicates: true })` so PostgREST emits `ON CONFLICT DO NOTHING` and Postgres never raises 23505 in the first place.
- **fix(webhook):** make `recordWebhookEventRowInSupabase` race-safe by upserting on the `dedupe_key` unique index and, on a duplicate, re-reading the row the other request inserted. Previously the SELECT-then-INSERT pattern could log a unique-violation under burst-retry pressure even though the caller would still see a valid row on the next webhook.
- **fix(outbox):** make `queueOutboxJobInSupabase` race-safe by upserting on `(workspace_id, dedupe_key)` with `ignoreDuplicates: true`. When the upsert no-ops on conflict, we re-raise the existing `outbox_jobs_workspace_id_dedupe_key_key` error message so callers like the Meta webhook handler (which already treats that message as idempotent success) keep matching it without code changes.
- **test(db):** teach the in-memory test admins for `journey-engine`, `transactional-template-sends`, `webhook-journey-resume`, and `campaigns` to accept the new `upsert` shape, including the `(workspace_id, dedupe_key)` conflict target on `outbox_jobs`, so the same dedupe semantics are exercised in unit tests.

## v0.16.50 — 2026-05-27

- **fix(analytics):** stop rendering `<VercelAnalytics beforeSend={…}>` from the App Router server layout. Mount Vercel Analytics through a dedicated `"use client"` wrapper (`VercelAnalyticsWithRedaction`) so the redaction closure stays inside the client boundary. The previous shape passed a function prop across the RSC boundary from `apps/app/app/layout.tsx`, which Next.js cannot serialize — every authenticated render of v0.16.49 surfaced as "An error occurred in the Server Components render" (digest `3008093043`), bricking the inbox thread view so outbound bubbles and the composer no longer appeared.
- **refactor(analytics):** extract the Supabase token / invite token / fragment redaction logic into a pure `strip-sensitive-data.ts` helper with no React or Next imports, so the URL-scrubbing rules can be exercised in node without jsdom.
- **test(analytics):** add unit coverage for `stripSensitiveData` — clean URLs pass through, sensitive query params (`code`, `token`, `token_hash`, `access_token`, `refresh_token`, `invite_token`, `reset_token`, `key`, `secret`) are stripped, implicit-flow tokens in the URL fragment are dropped, opaque invite-path tokens are replaced with `/invite/[token]`, and malformed URLs are dropped entirely rather than forwarded.

## v0.16.49 — 2026-05-26

- **fix(integrations):** repair GB-Agent connector test connections for Railway-hosted HTTPS services by preserving TLS SNI while still pinning the vetted DNS address before sending the workspace bearer token.
- **security(integrations):** require the exact `/api/agent/draft-run` connector endpoint with no query string, fragment, or embedded credentials across settings, inbox enqueue, and worker dispatch paths; fail test connections that do not report the `draft_run` capability; and reject private/special DNS results before any connector bearer token is read or sent.
- **docs(settings):** clarify that GB-Agent settings must store the full draft-run endpoint rather than the service root.

## v0.16.48 — 2026-05-25

- **perf(fingerprint):** schedule Fingerprint visitor-data collection in an idle browser slot so identification no longer competes with first paint or inbox interactions.
- **fix(fingerprint):** preserve pseudo visitor fallback, PostHog enrichment, and cleanup behavior when scheduled identification is canceled after unmount.
- **test(fingerprint):** cover idle scheduling, timeout fallback, cancellation, and post-unmount failure suppression.

## v0.16.47 — 2026-05-25

- **perf(inbox):** precompute desktop and mobile message render models in linear time, eliminating per-row selected-thread run-boundary lookups that could block the main thread on long histories.
- **perf(inbox):** defer composer focus audio warm-up to idle work while keeping existing gesture warm-up for browser autoplay compatibility.
- **test(inbox):** cover render-model run boundaries, media grouping, lightbox order, duplicate-id safety, and idle audio warm-up scheduling.

## v0.16.46 — 2026-05-25

- **feat(campaigns):** add a per-campaign Button reply automation toggle so negative WhatsApp button replies can send a final acknowledgement and archive the conversation.
- **fix(campaigns):** keep opt-out consent mutations active while gating acknowledgement/archive side effects behind the campaign toggle.
- **chore(worker):** bump the worker build marker so Railway rolls out the package-level campaign response-routing changes.

## v0.16.45 — 2026-05-24

- **fix(campaigns):** render outbound campaign template bodies from the canonical Meta BODY component when `templates.preview` is empty, preventing blank `/inbox` bubbles for approved image-header cold-reactivation campaigns.
- **fix(campaigns):** align campaign materialization previews with dispatch rendering so operator samples and queued messages use the same workspace-scoped template body fallback.
- **chore(worker):** bump the worker build marker so Railway rolls out the package-level campaign dispatch fix.

## v0.16.44 — 2026-05-24

- **feat(database):** add DB-backed template version performance rollups grouped by workspace, template, template version, channel, campaign, and day.
- **feat(app):** add the Templates → Performance page backed by pinned `template_version_id` rollups instead of template-name inference.
- **analytics:** include send, delivered, read, failed, replied, and conversion-proxy counts plus same-day status/quality event context for immutable template versions.

## v0.16.43 — 2026-05-24

- **feat(database):** attribute outbound WhatsApp template sends to immutable `template_version_id` at enqueue/materialization time for one-off, transactional API, and campaign sends.
- **fix(worker):** dispatch now prefers the message-pinned template version instead of re-inferring from mutable `templates.current_version_id`, preserving historical send attribution after template drift.
- **security(db):** add same-workspace validation triggers for message and campaign-recipient template version references.

## v0.16.42 — 2026-05-24

- **feat(database):** preserve Meta template lifecycle and version events in durable `template_version_events` history, including status, quality, component, category, and correct-category-detection webhooks.
- **fix(database):** make template webhook updates and Meta sync drift attribution transactional via `apply_template_update_event`, with same-workspace/template validation for version and webhook references.
- **chore(worker):** bump the worker build marker so Railway rolls out the package-level template lifecycle processing changes.

## v0.16.41 — 2026-05-24

- **feat(inbox):** add sticky centered date separator pills in desktop and mobile chat threads so operators can scan older conversation history without changing the normal latest-at-bottom chat order.
- **fix(inbox):** preserve and render image-header URLs for outbound WhatsApp template bubbles, including SWITCH5-style templates whose Meta send uses a runtime `image.id`, so operators can see the image that accompanied the customer send.
- **test(inbox):** cover chronological date separators, image-run date boundaries, sticky separator class contracts, and template header image derivation from stored payloads.

## v0.16.40 — 2026-05-24

- **feat(database):** BORD-758 adds an immutable `template_versions` foundation, `templates.current_version_id`, scoped version RLS, version immutability guards, current-version scope validation, and deterministic content hashes for versioned WhatsApp template history.
- **feat(templates):** create and Meta-sync template paths now create/reuse version records so future template performance analytics can attribute sends to exact template content.
- **fix(observability):** use `VERCEL_ENV` instead of `NODE_ENV` for Sentry environment tag and trace sample rate — preview-branch errors were tagged `production` in Sentry, inflating production issue counts (BORD-750).
- **fix(observability):** wire Sentry `setUser()` in `UserIdentify` component so every Sentry error event carries `user.id` and `user.email` for authenticated operators; also exports `setUser`, `captureException`, `captureMessage`, and `parseError` via `@repo/observability/error` subpath (BORD-751).
- **fix(observability):** enable Sentry Logs in all three runtimes (`enableLogs: true` + `consoleLoggingIntegration({ levels: ["warn","error"] })`); without this `console.warn`/`console.error` never reached Sentry Logs (BORD-752).

## v0.16.39 — 2026-05-22

- **fix(security):** align the Nosecone report-only CSP with the app enforcement policy for PostHog, Fingerprint, Sentry, Meta Pixel, Supabase realtime websockets, and blob workers so Sentry stops receiving false-positive report-only violations while the enforced policy remains unchanged.
- **test(security):** add report-only CSP regression coverage for `script-src-elem`, script-source parity, Supabase realtime, and blob worker sources.

## v0.16.38 — 2026-05-21

- **feat(billing):** add Stripe return banners for checkout success/cancel and portal return states, preserving the banner while cleaning the `stripe` query param from the billing settings URL.
- **feat(onboarding):** send newly created workspaces to Settings → Billing instead of `/inbox` so owners can complete subscription setup immediately.
- **fix(settings):** make fresh-workspace billing profile fields optional with defaults so empty corporate billing metadata can be saved before procurement details are available.

## v0.16.37 — 2026-05-20

- **docs(db):** BORD-723 standardizes lifecycle semantics for `deleted_at`, `archived_at`, `closed_at`, `completed_at`, and legacy `status='archived'` usage, with live inventory evidence for current soft-delete/archive columns and indexes.

## v0.16.36 — 2026-05-20

- **perf(db):** BORD-722 adds concurrent hot-path indexes for event timelines: `message_events (workspace_id, created_at DESC)`, `message_click_events (workspace_id, occurred_at DESC)`, and `message_click_events (message_id, occurred_at DESC)`.
- **docs(db):** attach live inventory for analytics/LLM/event index coverage and duplicate checks; confirm rollup uniqueness constraints are already in place.

## v0.16.35 — 2026-05-20

- **feat(billing):** BORD-742-746 wire Stripe billing foundations — `@repo/payments` package with customer/checkout/portal/webhook helpers, `stripe_webhook_events` idempotency ledger, billing metadata indexes, corporate billing settings UI with subscription status, Checkout and Customer Portal flows, and server-side RBAC (owner/billing roles only).
- **feat(auth):** collect first and last name from invited users at sign-up; persist onto `workspace_members` on invite acceptance.

## v0.16.34 — 2026-05-20

- **db:** BORD-721 adds additive `idempotency_key` compatibility columns/triggers for `webhook_events`, `outbox_jobs`, and `account_alerts` while preserving legacy `dedupe_key` constraints and runtime duplicate detection behavior.

## v0.16.33 — 2026-05-20

- **fix(api):** treat duplicate `process_webhook_event` outbox dedupe conflicts during Meta webhook redelivery as idempotent success instead of returning HTTP 503. This stops already-recorded GB webhooks from retry-storming when the matching outbox job already exists.
- **test(api):** add regression coverage for the `outbox_jobs_workspace_id_dedupe_key_key` duplicate path so webhook retries continue returning 200 while preserving the original webhook event.

## v0.16.32 — 2026-05-20

- **security(db):** designate `public.phone_number_routing` as the canonical Meta phone-number identity/routing source (BORD-720 Option B), and enforce numeric `phone_number_id` format plus single-active-routing-per-channel invariants.
- **security(db):** add bidirectional consistency guards and sync triggers between `channels` and `phone_number_routing` so active routing ownership cannot drift across workspace/channel boundaries.
- **docs(db):** add BORD-720 preflight artifacts documenting live aggregate drift, decision rationale, and transactional rehearsal outcomes.

## v0.16.31 — 2026-05-20

- **feat(inbox):** enforce GB-Agent access gates in the inbox trigger path. The manual trigger now checks the authenticated operator's `draft_reply` access before connector lookup or queueing, includes the requested mode in the dedupe key/payload, and narrows connector allowed actions to `draft_reply` for the current fast path.
- **feat(inbox):** add a lightweight `/api/inbox/gb-agent/access` endpoint so the inbox can hide GB-Agent UI when the connector is not configured or the operator lacks mode access.
- **security:** filter GB-Agent connector drafts from the pending-drafts API for operators without matching mode access, and gate accept/reject on GB-Agent drafts server-side before the draft transition RPC runs.
- **test(app):** cover access denied before queueing, access endpoint mode decisions, and trigger hiding when draft-reply access is denied.

## v0.16.30 — 2026-05-20

- **feat(app):** add the Settings → Integrations → GB-Agent page for configuring the existing connector endpoint/token, safe token status, workspace availability, mode toggles, and all-members vs explicit allowlist access.
- **feat(api):** add `/api/settings/connectors/gb-agent/settings` with owner/admin developer-config auth, strict payload validation, safe settings/member responses, workspace-scoped actor updates, allowlist size caps, and member validation.
- **test(app):** cover GB-Agent settings API auth/default/update/rejection paths and the allowlist UI save payload.
- **chore(release):** bump app/root package versions to v0.16.30 and add release notes for the settings UI/API slice. Runtime inbox gating remains intentionally out of scope for PR3.

## v0.16.29 — 2026-05-19

- **feat(database):** add GB-Agent workspace settings and per-user allowlist tables with workspace-scoped SELECT RLS, service-route-only writes, mode toggles, access mode, and composite workspace-member foreign keys.
- **feat(domain):** export GB-Agent settings/access domain contracts and defaults for the foundation API.
- **feat(database):** add Supabase adapters and admin-client wrappers to read defaults, update settings with same-workspace allowlist validation, and resolve per-user access decisions for draft reply, draft-with-me, and human-review preview modes.
- **test(database):** cover missing-row defaults, settings/allowlist reads, allowlist replacement and clearing, invalid member rejection, disabled workspace/mode denials, all-members and allowlist decisions, invalid mode normalization, and cross-workspace isolation.

## v0.16.28 — 2026-05-19

- **feat(integrations):** add a desktop inbox action that queues a draft-only gb-agent connector run from the selected conversation. The action selects the latest inbound message and POSTs only `{ inboundMessageId }` to the existing same-origin enqueue route; it does not send workspace IDs, endpoint URLs, bearer tokens, composer text, or message bodies from the browser.
- **safety:** keep the action manual and draft-only. Disable it when no inbound message exists, when a draft is already pending, while queueing, and after queued/already-queued states; treat duplicate 409s as a soft already-queued state.
- **test(app):** cover latest-inbound selection, disabled states, queue success, duplicate already-queued handling, and queue failure rendering.

## v0.16.27 — 2026-05-19

- **security(db):** denormalize `workspace_id` onto `conversation_label_links`, backfill it from parent conversations, and enforce direct workspace plus composite parent-match foreign keys so conversation-label links cannot cross tenant boundaries.
- **security(db):** add a trigger that derives or rejects `workspace_id` on future conversation-label link writes, and add workspace-leading indexes for conversation and label lookups.
- **docs(db):** add the BORD-732 live preflight showing 17292 existing links, zero missing parents, and zero cross-workspace parent pairs before enforcement.

## v0.16.26 — 2026-05-19

- **feat(integrations):** render a review-only handoff preview card for gb-agent connector drafts whose route is `human_review`. The new `apps/app/lib/connector-draft-preview.ts` pure mapper normalizes `message_drafts.metadata` (already populated by the connector worker — no API or schema changes) into a render-ready shape, dropping side-effect-only fields, non-https/userinfo evidence URLs, and any connector-secret-sensitive fields. The new `GbAgentHandoffPreviewCard` component (amber accent, no Accept/Send, no side-effect buttons, no customer-visible body) surfaces the handoff packet, review-only proposed actions, and capped evidence references inside the existing pending-draft container.
- **feat(feature-flags):** add the `inbox.gbAgentHandoffPreview` flag (default OFF, env override `NEXT_PUBLIC_FLAG_INBOX_GB_AGENT_HANDOFF_PREVIEW=1`) and a typed `useFeatureFlag(key)` helper. Variant B renders only when the flag is ON; the existing thin "Human review" badge is preserved exactly when OFF. Flippable per-deployment without code changes.
- **test(app):** 15 mapper tests (null on non-connector drafts, kind resolution, JSON handoff-packet parse + clamp, https/userinfo URL filtering, proposedActions filter, evidence cap, throw-safety on malformed metadata) and 11 component tests (subtitle/badges, conditional packet sections, review-only chips, evidence truncation, dismiss callback, no Accept/Send button, no customer-visible body, flag-OFF asserts Variant B is absent, flag-ON asserts it renders).
- **docs:** new `apps/docs/platform/gb-agent-connector.mdx` describing the connector at a high level, the two card variants, the dry-run boundary (no autosend, no CRM writes, no queue/unread mutations from the connector, all effects are manual operator actions), and the Settings/Vault flow. Runbook gains a gb-agent connector triage section; Mintlify nav updated.
- **ops:** additive slice — no database migrations, no API contract changes (`connector_draft_run_response_v1` untouched), no new realtime channels, no mobile layout changes.
- **fix(inbox):** treat Meta/Facebook `source_type=post` WhatsApp referrals as first-touch Meta attribution so the conversation row shows the Meta indicator and the operator-only orange context card renders the post headline/source URL instead of looking like an untagged chat.
- **data(db):** backfill inbound ad/post referral messages into `conversation_attributions`, attach the `meta` conversation label, and mark post rows as `unavailable/source_type_not_ad` so the worker never tries Marketing API ad enrichment for post ids.
- **test(database, app):** cover post referral ingestion/labeling, inbound attribution extraction, row Meta indicator rendering, and the post-specific orange card state with no ad-refresh action.

## v0.16.25 — 2026-05-19

- **feat(worker):** add `WORKER_DISPATCH_CONCURRENCY` env (default 1, range 1-64) and spawn N independent polling loops in `startWorker`. The DB-side `claim_next_outbox_job` already uses `SELECT FOR UPDATE SKIP LOCKED` so concurrent loops are race-safe. Default keeps current behaviour; tune higher (4-8) on Railway for faster backlog drain after a worker crash or pool incident. Loop-level error swallow plus 25 ms × loopId stagger keeps logs readable and prevents a thrown cycle from silently killing a loop.
- **fix(realtime):** thicken the outbound `MESSAGE_RECEIVED` broadcast payload emitted by `appendOutboundMessage` and `createDraftOutboundMessage` so a second operator viewing the same conversation can render the message optimistically without waiting for the debounced HTTP refresh. Payload now mirrors the inbound shape (camelCase + snake_case parity) and includes `direction`, `body`, `createdAt`, `authorLabel`, `sendMode`, `templateName`, `providerMessageId`, `clientMessageId`. Cross-operator visibility drops from ~500-700 ms to ~50 ms (broadcast latency only) — closes the window for two operators to start composing the same reply.
- **test(database, app):** add producer-side contract tests for the thick outbound payload, consumer-side contract tests asserting `buildMessageFromRealtimeRecord` reconstructs a non-null `Message` from the produced shape (covers freeform, draft, template, and null-message fallback), and two new worker tests covering parallel dispatch and loop-survives-throw.
- **ops:** continuation of the 2026-05-19 reliability sweep. Companion to v0.16.23 (proxy matcher) and v0.16.24 (auth proxy hard timeout + webhook fail-fast). After v0.16.25, the operator inbox should no longer surface double-answers driven by realtime lag, and a worker backlog after a pool blip drains in roughly 1/N of the previous time when `WORKER_DISPATCH_CONCURRENCY` is raised.

## v0.16.24 — 2026-05-19

- **fix(auth):** wrap `supabase.auth.getUser()` in the `@repo/auth` edge proxy with a configurable hard timeout (default 2000ms, `AUTH_PROXY_GETUSER_TIMEOUT_MS` env knob, clamped 250-8000ms) so a stalled GoTrue or Supavisor pool can no longer cascade into Vercel `MIDDLEWARE_INVOCATION_TIMEOUT` 504s for every authenticated request. On timeout/error, requests are treated as unauthenticated (existing semantics) and the response is stamped with `x-auth-degraded: 1` + `x-auth-degraded-reason: timeout|error` for log-drain observability.
- **fix(webhooks):** make `apps/api/webhooks/meta` and `apps/api/webhooks/whatsapp` fail fast with HTTP 503 + `retry-after: 30` on transient DB errors (`ECHECKOUTTIMEOUT`, connection terminated/refused/reset, `fetch failed`, generic timeout/pool keywords). Meta Cloud API retries any non-2xx with exponential backoff for ~7 days, so this turns Meta's redelivery queue into a durable buffer in front of Postgres. Logs a structured `webhook.ingest.failed` event (trace id, body sha256 hash, stage, error name/message, no PII) plus a `webhook.ingest.unexpected` line for non-transient errors so Sentry alerting can distinguish bugs from infra incidents.
- **test(app, api):** add 4 vitest cases per surface covering happy path, hard timeout, error-throw, and timeout clamping for the auth proxy; ECHECKOUTTIMEOUT, generic connection error, happy path, and non-transient bug for the meta-webhook fail-fast path.
- **ops:** complementary defense-in-depth fixes for the 2026-05-19 12:57-13:47 UTC Supavisor pool incident; hardens both the operator-app middleware path (which was 504-ing logged-in operators) and the inbound webhook ingestion path (which was silently dropping ~50 minutes of Meta deliveries).

## v0.16.23 — 2026-05-19

- **fix(app):** keep the Vercel proxy/middleware off unprotected API routes so Supabase auth network stalls cannot time out every route before handlers run.
- **test(app):** add proxy regression coverage proving unprotected API routes bypass `updateSession` while protected app and sign-in routes still run auth redirect logic.
- **ops(app):** restore API/app liveness after `MIDDLEWARE_INVOCATION_TIMEOUT` 504s caused by auth checks running globally through the proxy matcher.

## v0.16.22 — 2026-05-19

- **chore(release):** move the gb-agent enqueue release marker to a fresh patch slot so the next release tag can point at the merged main commit after v0.16.21 was created on the pre-merge branch commit.
- **docs(release):** preserve v0.16.21 as the feature changelog while making v0.16.22 the canonical post-merge package version.

## v0.16.21 — 2026-05-19

- **feat(integrations):** add an authenticated inbox route that queues draft-only `connector.draft_run` jobs for the configured gb-agent connector from trusted conversation context.
- **security(integrations):** derive workspace scope from operator access, reject unsafe configured connector endpoints before queueing, omit raw phone/provider/media/token fields from job payloads, and keep WhatsApp sends, opt-outs, tags, labels, journeys, and status mutations out of the trigger path.
- **test(integrations):** cover no-write auth/config/error paths, inbound-message validation, endpoint hardening including IPv6/DNS special ranges, redacted payload construction, deterministic dedupe, and duplicate queue handling.

## v0.16.20 — 2026-05-19

- **security(db):** denormalize `workspace_id` onto `campaign_mm_metrics` with parent-campaign validation, direct workspace indexing, and a trigger that derives or rejects tenant scope on future writes.
- **docs(db):** add the BORD-719 inherited-workspace preflight showing target table row counts, parent integrity, and first-slice selection rationale.
- **chore(release):** bump Switchbord to v0.16.20 for the first inherited-table workspace hardening slice.

## v0.16.19 — 2026-05-19

- **perf(db):** add targeted hot-path indexes for tenant-scoped message timelines, channel-scoped webhook timelines, and responder-run conversation history.
- **docs(db):** add the BORD-718 live index preflight with row counts, candidate-index decisions, and EXPLAIN evidence for worker claim, message timeline, and webhook timeline paths.
- **chore(release):** bump Switchbord to v0.16.19 for the first hot-path index hardening slice.

## v0.16.18 — 2026-05-19

- **feat(worker):** add the `connector.draft_run` worker runtime for calling draft-only external agents such as gb-agent and persisting validated responses through the connector draft-run finalizer.
- **security(integrations):** require trusted connector endpoint hosts, keep bearer tokens in workspace Vault, reject raw phone context before secret reads, restrict allowed connector actions to draft/human-review paths, and reject connector/run identity mismatches before persistence.
- **test(integrations):** add worker routing and connector caller coverage for redacted request bodies, missing-token failures, host mismatch rejection, raw-phone rejection, run-id mismatch rejection, and draft-only worker dispatch.

## v0.16.17 — 2026-05-19

- **security(db):** add a validated finite-value CHECK constraint for `public.broadcast_outbox.status`, limiting broadcast queue rows to `pending`, `sent`, or `failed`.
- **docs(db):** add the BORD-717 live preflight artifact showing zero `broadcast_outbox` rows and zero invalid status values before enforcement.
- **chore(release):** bump Switchbord to v0.16.17 for the broadcast outbox status hardening slice.

## v0.16.16 — 2026-05-19

- **feat(integrations):** add the gb-agent connector settings API for workspace-scoped endpoint configuration, Vault-backed bearer token storage, and safe test-connection checks.
- **security(integrations):** reject credential-bearing endpoint URLs, block localhost/private/reserved connector test targets before bearer tokens are sent, pin test fetches to vetted resolved IPs with manual redirects, and keep provider responses redacted.
- **test(integrations):** cover auth failure no-write behavior, token redaction, endpoint validation, existing integration preservation, and SSRF guardrails for the gb-agent connector setup route.

## v0.16.15 — 2026-05-19

- **security(db):** add validated format CHECK constraints for clean high-risk phone/email columns on `channels`, `website_widget_visitors`, `workspace_invites`, and `broadcast_outbox`.
- **docs(db):** add the BORD-716 live preflight artifact with aggregate-only dirty-row evidence, confirming that `contacts.phone_e164` and `contacts.email` require a separate cleanup decision before constraints can be enforced.
- **chore(release):** bump Switchbord to v0.16.15 for the phone/email constraint hardening slice.

## v0.16.14 — 2026-05-19

- **feat(database):** persist external connector draft-run responses into the existing `message_drafts` and `responder_runs` review surfaces, so gb-agent can produce operator-reviewed drafts without new tables or direct WhatsApp side effects.
- **security(integrations):** validate connector response identity before writes, keep external connector run IDs out of internal UUID/FK fields, and dedupe through `responder_runs` first so no-draft outcomes cannot replay into drafts.
- **test(database):** add connector draft-run persistence coverage for idempotency, non-draft outcomes, route/body mismatches, and invalid `agent_execution_id` UUID usage.

## v0.16.13 — 2026-05-18

- **security(db):** enforce `public.webhook_events.workspace_id` as `NOT NULL` after live preflight confirmed zero unresolved webhook event rows, closing the only nullable tenant key found in the DB hardening sweep.
- **security(webhooks):** add a fail-closed migration guard so environments with unresolved webhook rows abort before the tenant-boundary invariant is tightened.
- **docs(db):** document that unresolved raw webhooks must be rejected or staged outside the tenant-scoped `webhook_events` table.

## v0.16.12 — 2026-05-19

- **feat(integrations):** add generic connector manifest and draft-run domain contracts for external agents such as gb-agent without hardcoding GB/Travio behavior into Switchbord core.
- **security(integrations):** enforce the draft-only connector boundary: external agents can only expose human-approved `draft_run` capabilities, unsafe raw/autosend schema fields are rejected, duplicate manifest IDs fail validation, and draft responses require evidence with `safeToAutoSend=false`.
- **test(integrations):** add connector contract coverage for side-effect blocking, redacted contact context, unsafe manifest schema fields, duplicate IDs, and evidence-backed draft responses.

## v0.16.11 — 2026-05-18

- **fix(inbox):** keep selected-thread history loading independent from the Dexie/cache kill switch, so `NEXT_PUBLIC_INBOX_REALTIME_MODE=broadcast` or legacy cache disablement no longer leaves preview-only chats stuck on one bubble.
- **test(inbox):** add regression coverage for cache-disabled selected-thread network loading, rapid selection stale-result cancellation, and a true empty post-write IndexedDB re-read fallback.
- **ops(inbox):** emit no-PII telemetry for cache-disabled direct network apply and empty cache re-read fallback paths.

## v0.16.10 — 2026-05-18

- **docs(db):** add the BORD-714 RLS and tenant policy audit, classifying all 70 live public tables by tenant-scoping model, policy shape, risk verdict, and follow-up issue.
- **security(db):** document that live Supabase has RLS enabled on 70/70 public base tables and 109 public RLS policies, plus the high-risk tables that still require negative tenant-access tests.
- **chore(db):** correct the BORD-713 baseline policy-count summary from 241 to 109 after replacing TSV line counting with a JSON-safe live `pg_policies` re-query.

## v0.16.09 — 2026-05-18

- **docs(db):** add the BORD-713 live Supabase discovery baseline under `docs/ops/db-hardening`, including table sizes, live index inventory, RLS enablement/policies, triggers, functions, enum types, unused-index snapshot, and next-slice readiness notes.
- **security(db):** document the confirmed live DB posture for the DB hardening sweep: 70 public tables, 288 indexes, 70/70 public tables with RLS enabled, 241 RLS policies, and the live-vs-dump drift from `campaign_recipient_client_contexts`.
- **chore(release):** bump Switchbord to v0.16.09 for the DB hardening discovery baseline.

## v0.16.08 — 2026-05-16

- **feat(ops):** add a dry-run/apply importer for GB Travio practice-link rows generated by identity expansion, writing only numeric `travio_pratica_id` / `travio_pratica_ids` context for campaign recipients.
- **security(data):** validate workspace/campaign/contact/recipient ownership before writing, reject unexpected rich Travio/customer payload fields, strip malformed practice IDs, de-dupe, and cap imported IDs.
- **test(ops):** add importer coverage for rich-payload rejection and ID normalization.

## v0.16.07 — 2026-05-16

- **security(inbox):** narrow the GB/Travio inbox context surface to practice IDs and host-validated Travio links only; family, price, resort, target-date, and reservation detail fields are no longer exposed through the operator card.
- **security(data):** revoke authenticated direct SELECT access from the raw `campaign_recipient_client_contexts` table and add composite workspace-scoped foreign keys so imported context rows cannot cross tenant boundaries.
- **security(inbox):** gate the Travio practice-link context server-side to known GB workspaces via `GB_TRAVIO_CLIENT_CONTEXT_*`, strip `clientContext` from envelope-only refreshes, and keep list payloads/cache free of Travio context.
- **test(inbox):** add route, adapter, and card coverage for envelope stripping, workspace/contact/campaign mismatch rejection, and unsafe Travio link filtering.

## v0.16.06 — 2026-05-16

- **feat(inbox):** surface campaign-specific Travio client context in the inbox bio pane — resort name, target dates, gross price quoted, family (adults + children count and ages), last reservations, and a host-validated clickable pratica link to Travio. Operator-only PII surface; product-approved for authorized operators.
- **feat(database):** add the `campaign_recipient_client_contexts` table with workspace-scoped RLS (SELECT-only for `authenticated`), strict check constraints (`currency = upper(currency) AND ~ '^[A-Z]{3}$'`, `travio_pratica_id ~ '^[0-9]{1,32}$'`, length caps on `resort_name`/`source`/`source_import_id`, dates ordering, `last_reservations` array length ≤ 20), and unique indexes on `(workspace_id, campaign_recipient_id)` and `(workspace_id, campaign_id, contact_id)`.
- **feat(domain):** add `ClientFamilyContext`, `ClientReservationSnapshot`, and `ConversationClientContext` types; extend `Conversation` with `clientContext`.
- **security(inbox):** keep the inbox IndexedDB cache free of campaign PII by omitting `clientContext` on the list path; hydrate it only on direct conversation fetch and mark-read.
- **security(inbox):** distinguish list-refresh nulls from authoritative direct-hydration nulls in `mergeConversations` so server-side snapshot deletions immediately clear the bio card instead of leaving stale PII visible to operators.
- **security(inbox):** validate Travio operator links against an allow-listed origin (`https://new.travio.it`) and a strict `/pratiche/detail/\d+` path, rejecting embedded credentials, ports, query strings, and hash components.
- **chore(inbox):** add the `inbox.campaignContext` next-intl namespace and translate the new card copy into `en`, `it`, `fr`, `de`, `es`, `pt`, `zh`.
- **chore(inbox):** lock campaign date rendering to `Europe/Rome` so the same trip dates render identically for any operator regardless of browser timezone, and hide epoch-equivalent snapshot timestamps.
- **test(inbox):** add 8 card tests (URL bypass attempts, currency edge, family pluralization, snapshot epoch fallback, no-URL fallback), 4 adapter tests (cross-workspace recipient filter, malformed-input clamps, non-Travio-provider skip), and 5 merge-reducer tests (list-refresh preservation, authoritative-null clearing).

## v0.16.05 — 2026-05-15

- **security(api):** require `x-switchbord-compat-secret` on legacy compatibility contact and journey-trigger routes before any default-workspace lookup or tenant write can occur.
- **security(api):** let the explicitly route-authenticated legacy compatibility paths pass through middleware security headers to their route-level auth instead of relying on the shared internal API key.
- **test(api):** extend compatibility route coverage for missing compatibility secret rejection while preserving the legacy happy-path contracts for signed callers.

## v0.16.04 — 2026-05-15

- **security(public):** add an enforced OSS gitleaks workflow on pull requests and main pushes so public-repo secret scanning no longer depends on an optional disabled workflow.
- **security(api):** require Emarsys compatibility webhooks to present `x-emarsys-webhook-secret`, fail closed when the server secret is missing, and reject query-string secrets.
- **security(api):** compare the shared internal API key using hashed constant-time comparison in middleware instead of raw string equality.
- **security(meta):** stop putting the workspace Meta access token in the settings validation Graph URL; the route now sends it in the `Authorization` header.
- **chore(public):** update public repository and security-contact links from GBVAI to Switchbord and upgrade Next.js to 16.2.6 across the workspace.

## v0.16.03 — 2026-05-13

- **fix(inbox):** move assignment dropdown save/error copy into the `inbox.assign` message namespace so new operator-facing status text is i18n-backed by English fallbacks instead of hardcoded component strings.
- **fix(inbox):** keep assignment save confidence visible on the trigger after the popover closes with persistent Saved/Failed badges and aria-live status.
- **fix(inbox):** make selected-assignee removal explicit with per-row remove affordances and an undo action after destructive assignment changes.
- **perf(inbox):** coalesce queued assignment changes to the latest target assignee set while a request is in flight, reducing redundant PATCH chatter during rapid clicks.
- **chore(linear):** add a self-contained Linear filing script for the follow-up transactional assignment persistence ticket.

## v0.16.02 — 2026-05-13

- **fix(inbox):** remove assignment dropdown reshuffle by preserving a stable operator ordering across cached and authoritative roster refreshes, so options no longer jump after the menu first opens.
- **feat(inbox):** support explicit per-assignee toggling in the assignment menu with additive multi-assignee semantics, including `remove_assignee` intent wiring from UI → API → database adapter.
- **fix(inbox):** make assignment interactions feel instant and reliable with optimistic queueing, saved-state checkmark feedback, and delayed auto-close that only dismisses after pointer exits a 10px threshold.
- **fix(inbox):** normalize assignment error handling so expected domain failures map to clear 4xx responses (`operator_not_workspace_member`, `conversation_not_found`) instead of generic 500s.
- **fix(inbox):** align operator workload/open-conversation counting to active inbox states (`open`, `waiting`) and exclude archived rows for consistent assignment load indicators.
- **test(inbox):** expand route, adapter, and component coverage for remove-assignee intent, auto-close/search-reset behavior, optimistic coalescing, and stable-order refresh regressions.

## v0.16.01 — 2026-05-12

- **feat(mobile):** add the first native Switchbord mobile skeleton under `apps/mobile`, wired as an Expo/React Native app for both Android and iOS with a pnpm-safe local entrypoint, platform identifiers, and workspace registration.
- **feat(mobile):** scaffold the operator mobile MVP flow with React Native primitives for boot/auth, workspace selection, inbox list, conversation thread, and settings diagnostics without importing web-only design-system or database/server modules.
- **security(mobile):** add mobile public-config diagnostics that only accept `EXPO_PUBLIC_SUPABASE_URL` and explicitly reject API-key, service-role, and bundled workspace-id inputs so the native bundle is ready for the later Supabase JWT/BFF path.
- **test(mobile):** add Vitest coverage for route transitions, runtime workspace/conversation state, and secret-free mobile configuration; Android and iOS Expo export smoke tests now verify the skeleton bundles on both platforms.

## v0.15.68 — 2026-05-12

- **fix(inbox):** make conversation assignment UI in `/inbox` feel instant with optimistic additive multi-assignee updates backed by local zustand pending state, so operator clicks no longer wait on assignment round-trips before labels and selected assignees update.
- **fix(inbox):** keep operator roster selection non-blocking by showing cached assignees immediately, refreshing authoritative roster data in the background, and preserving inline assignment interactions while refresh runs.
- **fix(inbox):** add in-flight coalescing for redundant rapid same-operator assignment clicks, preventing duplicate PATCH requests while keeping queued additive intent intact.
- **fix(inbox):** add inline assignment feedback for saving/error states with rollback messaging so operators get clear status without popover jank.
- **test(inbox):** expand `conversation-assign` coverage for optimistic queue behavior, coalescing, inline feedback, name fallback wiring, roster sanitization, and forbidden-cache clear handling.

## v0.15.67 — 2026-05-12

- **fix(app):** keep `/inbox` loading on older mobile Safari/iOS WebViews by falling back to legacy `MediaQueryList.addListener` when `addEventListener` is unavailable, and avoid crashing entirely when `matchMedia` is missing.

## v0.15.66 — 2026-05-11

- **fix(inbox):** tighten the CTWA attribution hot path. `readCtwaAttributionFromMessages` now enforces `direction === "inbound"` inside its predicate so the listConversations path (which pre-filters to inbound) and the single-conversation hydrator (which receives the full thread) cannot diverge. Also gate `fetchAttributionEnrichmentForConversation` on a cheap in-memory referral check so non-CTWA conversations skip the extra Supabase round-trip on every mark-read / chat switch.

## v0.15.64 — 2026-05-11

- **fix(inbox):** the orange CTWA ad attribution card no longer disappears when the operator switches conversations and the auto mark-read refresh comes back. `hydrateConversationRow` (used by `markConversationRead`, `markConversationUnread`, `getConversationById`, and `startConversationForContact`) now fetches and merges the `conversation_attributions` row alongside messages/labels/contacts so the single-conversation refresh payload matches the listConversations payload. The orange card is now sticky across read/unread cycles.

## v0.15.62 — 2026-05-11

- **security(ctwa):** stop sending the workspace Meta access token in the Graph URL query string — every Graph call from the CTWA enrichment adapter now uses `Authorization: Bearer …` like the rest of the codebase, so tokens no longer leak into Sentry breadcrumbs / proxy access logs.
- **fix(ctwa):** classify Meta Graph errors by parsed `error.code` (codes `100` and `803` plus HTTP `404` are the only `unavailable` cases; everything else stays `failed`) instead of a brittle substring match, and require `meta-access-token` from Vault in production (drop the env-var fallback per BORD-152).
- **security(inbox):** validate CTWA referral image URLs against a Meta CDN allowlist (`fbcdn.net` / `cdninstagram.com` / `fbsbx.com`) at write time AND render time, so a spoofed referral payload can't ship an arbitrary URL to operators' browsers.
- **fix(inbox):** scope the `persistFailure` update on `conversation_attributions` by `workspace_id` as well as `id` (defense in depth for the admin-client write path).
- **fix(inbox):** the operator-only ad info card now uses `router.refresh()` instead of `window.location.reload()` after refreshing from Meta, so operators don't lose their scroll position or in-progress message draft.

## v0.15.60 — 2026-05-11

- **fix(inbox):** harden click-to-WhatsApp ad attribution: backfill the `meta` conversation label on every CTWA-attributed conversation, queue a `ctwa.attribution.enrich` outbox job on every CTWA inbound, and persist Meta Marketing API enrichment (campaign/adset/ad/creative names) on the conversation attribution row.
- **feat(inbox):** add an operator-only orange Meta-ad info card above the chat pane showing the original ad copy, image preview, campaign/adset/ad/creative names, UTM parameters, and a "Refresh from Meta" action. Customers never see this card.
- **fix(worker):** bump the Railway worker build marker so the new `ctwa.attribution.enrich` outbox handler is deployed with this release.

## v0.15.59 — 2026-05-11

- **fix(campaigns):** prevent STOP/opt-out replies from being archived before the friendly acknowledgement can be sent, add a journey `archive_conversation` node so opt-out acknowledgement journeys can send then archive in order, and add rendered-body sanity metadata for campaign launches.
- **fix(worker):** bump the Railway worker build marker for the campaign opt-out acknowledgement and archive sequencing rollout.

## v0.15.58 — 2026-05-11

- **feat(inbox):** add conversation review requests with a purple Review button/tag/highlight, assigned-operator close review flow, close-note capture into internal notes, and a Supabase audit table tracking who opened/closed each review.

## v0.15.57 — 2026-05-11

- **fix(whatsapp):** derive effective WhatsApp service-window openness from a future `service_window_closes_at` even when the stored enum is stale, so CTWA/ad-originated conversations like Mariella Scianni no longer show Template Required while freeform replies remain allowed.
- **fix(worker):** bump the Railway worker build marker for the service-window hardening rollout.

## v0.15.56 — 2026-05-11

- **fix(whatsapp):** preserve Meta click-to-WhatsApp inbound service-window eligibility by parsing Meta status `conversation.expiration_timestamp` values as Unix seconds before updating conversations, preventing fresh ad-originated inbound threads from being marked template-only while their freeform reply window is still open.
- **fix(worker):** bump the Railway worker build marker so the shared database adapter fix is deployed with webhook/status processing.

## v0.15.55 — 2026-05-11

- **fix(onboarding):** let established workspaces bypass the getting-started gate even when the historical `welcome_completed` event is missing, and add a visible “Go to inbox” escape action on `/settings/getting-started`.

## v0.15.54 — 2026-05-11

- **feat(analytics):** normalize Meta click-to-WhatsApp referral payloads on inbound messages, persist first-touch conversation attribution, auto-label ad-originated conversations with `meta`, and add a Meta Ads insights tab with source-level leads, conversations, contacts, and reply metrics.
- **feat(inbox):** show a compact Meta ad indicator on attributed conversation rows while preserving canonical conversation labels for filtering.

## v0.15.53 — 2026-05-10

- **feat(settings):** add `/settings/usage` with Meta WhatsApp usage and delivered-template cost monitoring, including 7-day, 30-day, and month-to-date windows, daily spend/volume charts, category breakdowns, read rate, free-traffic counts, and per-campaign attribution.
- **feat(inbox):** add a metadata-backed WhatsApp Groups foundation with group conversation summaries, a Groups-only inbox filter button, server-side `groupsOnly` filtering, and a Supabase metadata index for group conversation discovery.
- **feat(billing):** wire Stripe Billing foundations with a payments workspace package, Checkout and Customer Portal routes, signed Stripe webhook sync, billing metadata indexes, and a public-beta billing settings page for corporate identity, tax, address, and invoice references.
- **feat(auth):** collect first and last names during invite-based sign-up and persist them onto workspace memberships when invites are accepted.
- **docs:** document Meta usage monitoring, WhatsApp Groups foundations, updated inbox filtering, and known follow-ups for full Groups API lifecycle support.

## v0.15.52 — 2026-05-10

- **fix(inbox):** render WhatsApp Flow submissions as an orange `Flow Response` card with question/answer rows, hydrate missing redacted responses from canonical Flow events when older message payloads only show `Sent`, and add a supporting Flow-event message index.
- **fix(response-ai):** tighten customer-response prompts toward casual Italian WhatsApp copy so SwitchBot drafts sound warmer, shorter, and less wooden.

## v0.15.51 — 2026-05-09

- **fix(inbox):** backfill recent WhatsApp Flow completions into inbox message payloads, strip Flow transport fields from operator-visible metadata, and centralize recursive redaction before rendering Flow-response bubbles.

## v0.15.50 — 2026-05-09

- **feat(inbox):** render completed WhatsApp Flow submissions as temporary structured Flow-response bubbles in the inbox, gated by `NEXT_PUBLIC_INBOX_FLOW_RESPONSE_BUBBLE_ENABLED=false` for rollback, while preserving the original inbound Meta reply row.

## v0.15.49 — 2026-05-09

- **fix(response-ai):** hard-disable generic Response AI auto-send by default: the settings API rejects `auto_send`, the operator UI no longer offers it, and the worker downgrades legacy `auto_send` rows to draft-only while the full policy gate remains blocked.
- **fix(database):** scope `agent.run` conversation lookup by `job.workspace_id` so malformed outbox jobs fail closed before reading tenant messages, agent configs, contacts, provider secrets, or invoking the model.
- **docs(response-ai):** add the Response AI rollout truth table to `STATUS.md` and fix the Futura pilot runbook to query `message_drafts.proposed_at` instead of a non-existent `created_at` column.

## v0.15.48 — 2026-05-09

- **feat(campaigns):** route Futura campaign button replies into the quote-qualification WhatsApp Flow only after a positive customer tap, add visible-title fallbacks for the latest Futura buttons, preserve canonical opt-out safety, and add a per-campaign Flow automation kill switch.

## v0.15.47 — 2026-05-09

- **feat(app):** add an inbox conversation handoff link in the conversation actions menu so operators can copy `/inbox?conversation=…` and share it with authenticated teammates in the same workspace; shared links hydrate older conversations outside the first inbox page without exposing contact or message content in the URL.

## v0.15.46 — 2026-05-08

- **fix(app):** remove the duplicate top navigation search, enlarge the Switchbord wordmark by 15%, and brighten read inbox rows so unread threads stand out clearly.

## v0.15.45 — 2026-05-08

- **fix(app):** soften the public-beta shell toward the shadcn sidebar-08 pattern with a light, non-card menu rail, rounded floating content pane, and flex-contained inbox scrolling so the browser page no longer drifts while the composer stays anchored.

## v0.15.44 — 2026-05-08

- **feat(app):** polish the public-beta shell with an inset dark navigation rail, misted main surface, refined operator search, beta/environment pills, and a full-width avatar account menu.

## v0.15.43 — 2026-05-08

- **fix(observability):** Remove deprecated `disableLogger` option from `withSentryConfig`. The replacement (`webpack.treeshake.removeDebugLogging`) is not supported with Turbopack, which this project uses — Turbopack handles dead-code elimination natively. Eliminates the double build warning added in `@sentry/nextjs` v10.
- **feat(support):** fade the in-app “Talk to us” success card out over 1 second and auto-close the dialog at the 1-second mark after successful submission.
- **fix(support):** harden support intake routing with richer request metadata capture, resilient Linear + backup-email channel status reporting, and an optional requester-copy email toggle.
- **test(support):** add targeted support dialog timing/fade tests and API route coverage for auth, validation, and fallback behavior.

## v0.15.42 — 2026-05-08

- **fix(csp):** Add explicit `script-src-elem` directive to allowlist PostHog, Fingerprint, Sentry, and Meta Pixel scripts in Chromium v147+ which treats `script-src` and `script-src-elem` as separate directives. Also add explicit Supabase project WSS URL alongside the wildcard to fix Supabase Realtime connections on affected clients. Fixes 2,630+ Sentry CSP violation events. BORD-625.
- **fix(stt):** Pass `undefined` instead of `""` to the Stage 2 model `<Select>` when no model is resolved, preventing a Radix UI crash (`A <Select.Item /> must have a value prop that is not an empty string`) on the AI Providers settings page. BORD-629.
- **fix(mobile):** Wrap `MobileBottomBar` in a class error boundary (`MobileBottomBarIntlBoundary`) that catches `MissingNextIntlClientProviderError` and renders a degraded icon-only nav instead of crashing. Fixes a 31-event burst caused by the component temporarily landing outside the intl provider tree (release 46121570). BORD-630.
- **fix(inbox):** Add `mounted` state guard to `InboxWorkspace` so `useIsMobile()` returns `false` on first client paint (matching SSR), preventing React hydration mismatches and downstream `removeChild` DOM crashes. Add `apps/app/app/inbox/error.tsx` error boundary so any future server component crashes degrade gracefully with a retry prompt. BORD-626, BORD-627, BORD-628.

## v0.15.41 — 2026-05-06

- Consolidate Groq API-key management into the shared AI Providers settings page.
- Add a Speech-to-Text settings card with STT provider/model, language, Stage 2 correction, reasoning, prompt, activation, and audio backfill controls.
- Redirect the legacy `/settings/integrations/ai/groq` route to the consolidated provider page.
- Extend transcription settings to support OpenRouter, OpenAI, and Groq STT providers plus OpenRouter/OpenAI/Anthropic/Groq Stage 2 correction.
- Harden STT backfill dedupe with a config fingerprint and keep runtime provider-secret reads workspace-scoped.

## v0.15.40 — 2026-05-06

- **fix(campaigns):** wire workspace image header asset through broadcast composer and campaign create route so IMAGE-header templates render the header in both the inbox outbound bubble and the recipient's WhatsApp. Matches the inbox send path (PR #850 / #853). BORD-622.

## v0.15.39 — 2026-05-05

### Fixed

- **Production-blocking outage** (2026-05-05 12:53–13:50 UTC): the Railway worker crashed at boot when the v0.15.38 STT runtime release added `import { downloadFile } from "@repo/storage"` as a top-level static import. Root cause was a missing `"type": "module"` declaration in `packages/storage/package.json` — Node's ESM loader treated the package as CJS and rejected the named import. 31 outbound operator messages sat in `queued` for ~50 minutes before the bad commit was reverted. This release re-lands the STT runtime with the storage package fix applied.

### Added

- `"type": "module"` to `packages/storage/package.json` so Node's ESM loader exposes named exports correctly. Belt-and-braces: also declared `@repo/storage` as a workspace dependency of `apps/worker` and `apps/api` so the resolver finds it directly even if a future change adds another static import.
- **Worker boot smoke test** (`apps/worker/src/__tests__/boot.test.ts`) — spawns `tsx` in a subprocess (the same loader Railway uses, not vitest's Vite resolver) and asserts `import("@repo/database")` succeeds end-to-end. Catches the regression class that caused this outage.
- **Outbox lease sweeper** (BORD-617) — `release_stuck_outbox_jobs(p_max_age interval)` SQL function + `apps/worker/src/jobs/stale-lease-sweep.ts` (every 5 min, 10-min lease threshold). When a worker crashes mid-job the row no longer sits in `status='running'` forever; it returns to `pending` (or `failed` on exhausted retries) within ~15 min worst case.
- **Outbox priority constants** (BORD-616) — `packages/database/src/outbox-priorities.ts` exported as `OUTBOX_PRIORITY` from `@repo/database`. `OPERATOR_DISPATCH` is now equal to `WEBHOOK_INGEST` (both at 10) so a backlogged webhook queue can no longer starve operator outbound sends. `TEMPLATE_DISPATCH` (campaigns) stays at 40, behind real-time tiers.

## v0.15.38 — 2026-05-05

### Added

- **Groq STT settings page** — new dedicated `/settings/integrations/ai/groq` page with API credential card (vault-stored) and full Speech-to-Text configuration pane: transcription provider/model selection, default locale hint, post-processing LLM correction toggle with model picker, editable system prompt with Default/Clear/Save actions.
- **Audio transcription runtime** — two-pass inbound WhatsApp voice message transcription: pass 1 via Groq Whisper or OpenRouter STT (`openai/whisper-large-v3-turbo`), pass 2 via LLM correction (default `~google/gemini-flash-latest` via OpenRouter family tag). Replaces `[audio message]` placeholder with real transcript in inbox. **Note:** this release was rolled back in production due to a worker boot crash; functionality re-shipped in v0.15.39 with the underlying ESM/storage-package fix.
- **Batch re-transcription** — "Re-transcribe existing messages" button in STT settings with cost estimation card and background processing (caps at 2000 messages per run, idempotent).
- `groq-api-key` added to WorkspaceSecretKind and Supabase Vault.
- `workspaces.stt_config` jsonb column for per-workspace STT configuration.
- `messages.transcript` jsonb column for transcription metadata (raw, corrected, language, models used).
- `audio.transcribe` outbox job type with automatic queueing on inbound audio webhooks.
- OpenRouter STT provider option alongside Groq native.
- `MESSAGE_CLASSIFIED` broadcast event now routed through `onMessageUpdated` in realtime subscriptions for live inbox updates after transcription.
- Settings sidebar: Groq entry with MicIcon, below ElevenLabs.

### Changed

- Default post-processing model set to `~google/gemini-flash-latest` (OpenRouter family tag — auto-updates to newest Gemini Flash).
- Worker build marker bumped for Railway redeploy.

## v0.15.36 — 2026-05-05

### Changed
- Inbox now receives deploy notifications in real time: a `public.app_releases` row is upserted from `/api/version` on the first request after a new build, and every authenticated client subscribes via Supabase Realtime (`postgres_changes` INSERT). Operators see a "new version available" toast with **Refresh now** / **Later** actions within seconds of a release.
- If **Later** is chosen, a persistent banner re-prompts the user 30 minutes after dismissal. An independent idle-fallback auto-reloads the tab after 10 minutes of no mouse/keyboard activity so stragglers with pinned-but-untouched tabs don't run an outdated bundle indefinitely. The reload remains deferred while the user is focused in an editable element (input/textarea/contenteditable).
- The 5-minute polling loop becomes a 10-minute fallback now that realtime is the primary signal.

## Versioning policy proposal — 2026-04-28

Until alpha, Switchbord should use deliberate **release-train semver** rather than one minor version per PR:

- **Patch** (`0.12.1` → `0.12.2`) for fixes, docs corrections, release hygiene, and small hardening.
- **Minor** (`0.12.x` → `0.13.0`) for a coherent shipped capability wave: e.g. Campaigns v1, WhatsApp Flows runtime, or alpha readiness.
- **Major** waits for 1.0 semantics.

Do **not** mint a minor version for every PR. PR-level versioning would create noisy public history and make the repo look more stable than the alpha reality. Instead, every PR that changes user-visible behavior must update docs/changelog material for the next release train.

Release invariants:

1. `package.json` version is the repo release version.
2. Git tag must match exactly at release time: `package.json` `0.12.1` ↔ tag `v0.12.1`.
3. Root `CHANGELOG.md` must contain `## vX.Y.Z` for the package version.
4. Public web changelog entries under `apps/web/content/changelog/*.mdx` must use factual dates backed by git history.
5. GitHub Releases should be generated from the matching semver tag; they are the distribution artifact, while this changelog is the curated human-readable narrative.

Normal feature/fix PRs after a release do not need to bump the version if they are not intended as a release train. They do need docs/changelog updates when behavior changes, and the next release train will collect those notes.

Current mismatch to fix after this PR: only `v0.0.1` exists as a git tag, while `package.json` is `0.12.1`. Before alpha, back-mint missing tags for deliberate release points only if the referenced commits are known and stable; otherwise start strict matching at the next release train (`v0.13.0`) and document earlier sections as historical reconstruction.

## v0.15.35 — 2026-05-04

### Fixed
- Template dispatch now validates WABA/channel ownership for campaign, transactional, and internal template-send paths, preventing a template bound to one WABA from being sent through a different-WABA channel while preserving legacy unbound templates.

## v0.15.34 — 2026-05-04

### Changed
- Release-train bump after the outbox channel propagation fix, preserving the v0.15.33 responder draft review release and moving the current package version forward for the latest merged runtime change.

## v0.15.33 — 2026-05-04

### Changed
- Inbox draft review card now surfaces responder metadata: route badge (color-coded by type), intent chip, confidence %, qualification fields (destination, date window, party size), and handoff indicator.
- Reject button now shows an optional reason input before confirming, with reject state cleared when switching conversations.

## v0.15.32 — 2026-05-04

### Fixed
- Campaign Performance read rates now count campaign-scoped recipient rows whose WhatsApp provider status is `read`; inbound customer replies and shared template-name matches no longer inflate the metric. Recipient stats are paginated to avoid Supabase row-limit truncation on large campaigns.

## v0.15.31 — 2026-05-04

### Added
- Manual Futura campaign responder pilot runner script (`scripts/run-futura-campaign-responder-pilot.mjs`): dry-run by default, orchestrates classifier → AI executor → draft finalizer, workspace-scoped exclusion filters, outbound-message invariant check, and audit summary. Operator runbook at `planning/operations/2026-05-04-futura-draft-responder-pilot.md`.

## v0.15.30 — 2026-05-04

### Added
- Structured Futura campaign responder AI executor in `packages/ai`: calls the Vercel AI SDK with `responderOutputV1Schema` validation, short-circuits model call on classifier-resolved opt-out, falls back to `human_review` on parse failure. No DB writes, no auto-send, no MCP.

## v0.15.29 — 2026-05-04

### Added
- Deterministic Futura campaign reply classifier: pure function that identifies opt-out signals (STOP, NON CONTATTARE, etc.), button intents (Sì idee, Solo preventivi), nurture signals (Quest'anno no), and already-booked phrasing before any LLM call. Also extracts partial signals (destination, party size, date window) to enrich LLM context.

## v0.15.28 — 2026-05-04

### Changed
- Journey handoff nodes now set `conversations.needs_human = true` when reached, enabling real human takeover in flow-based conversations. Handoff metadata (target, id, priority, note) is persisted in `journey_runs.context`.
- Inbound webhook auto-reply guard: `agent.run` is no longer enqueued when `conversation.needs_human` is already true, preventing the AI agent from interrupting an operator handoff.

## v0.15.27 — 2026-05-04

### Changed
- Hardened campaign responder draft idempotency with a DB-level unique index on `(workspace_id, idempotency_key)`, replacing the previous metadata-scan approach. Concurrent responder runs for the same inbound message can no longer create duplicate drafts.
- Draft accept is now claim-safe: the status check and transition are atomic, preventing duplicate outbound messages from concurrent operator clicks. Dispatch failures attempt a rollback to keep the draft retryable.
- Draft reject is now canonical: writes `reviewed_by`, `rejected_at`, and `rejected_reason` through a dedicated adapter used consistently by both the API route and future automation.

## v0.15.26 — 2026-05-03

### Added
- Inbox conversation pane filters for canonical conversation labels and assigned operators, backed by workspace-scoped server queries and persisted inbox filter preferences.

## v0.15.25 — 2026-05-03

### Changed
- Release bump to v0.15.25.

## v0.15.24 — 2026-05-03

### Fixed
- Italian (it.json) locale: translated 258 previously untranslated strings across sidebar, settings, channel configuration, inbox, welcome, and emoji picker surfaces.

## v0.15.21 — 2026-05-03

### Added
- Comprehensive test suite for `browser-message-notifications.ts` — 31 test cases covering device record persistence, permission detection, native notification creation, and error resilience.
- Server-synced notification preferences: `soundEnabled`, `soundVariant`, and `visualEnabled` now persist to the workspace member JSONB preferences column alongside `popupEnabled`. No database migration required.
- Notification diagnostics panel in user settings — collapsible card showing browser permission status, device record state, local preferences, tab visibility, and a test sound button.
- Sound alerts toggle, sound variant selector (pop/ding/soft), and visual badge toggle in the user settings Notifications card.
- Notification stack handoff document at `planning/design/2026-05-03-notification-stack-handoff.md`.

## v0.15.20 — 2026-05-03

Notification opt-in and inbox visual polish patch. This release makes Chrome desktop notification permission explicit in the inbox, records browser/device consent locally, and tightens the chat/sidebar visual treatment.

- **fix(notifications):** default notification preference remains on, but `/inbox` now prompts operators to enable browser notifications when the current browser/device has not recorded permission. Granted browser notifications are saved locally and required before native notifications fire.
- **fix(notifications):** selected conversations only suppress notifications while the operator is actively viewing the inbox; hidden or unfocused tabs can still notify. Eligible foreground messages fall back to the in-app popup when system notifications are not appropriate.
- **fix(settings):** user-settings notification card now follows the working `/settings/general` notification card structure so text and the switch lay out correctly.
- **fix(inbox):** replaces the Mine pill with an assignment-style assignee filter menu, removes secondary email/UUID text from assignment menus, makes chat bubbles opaque, and adds restrained bubble/chat-pane depth shadows around the tiled background.
- **fix(nav):** nudges the enlarged wordmark closer to the top edge, wires uploaded workspace logos into the workspace selector, and restyles the bottom user menu button/dropdown with an emerald hairline surround.

## v0.15.19 — 2026-05-03

Inbox/auth/operator UX polish release train. This patch adds the 1024px chat-pane background tile, improves auth completion affordances, upgrades desktop notifications, and tightens inbox assignment/nav ergonomics.

- **feat(inbox):** added `apps/app/public/images/inbox-bg-tile.v1.webp`, a 1024 × 1024 WebP tile encoded from `/root/switchbord_bg_gp.png` (~14 KB compressed), and applied it to desktop/mobile message panes in light mode while preserving the neutral dark-mode radial fallback.
- **fix(auth):** added the Switchbord wordmark inside sign-in/sign-up cards and locked successful sign-up forms before redirecting to sign-in after one second.
- **fix(notifications):** replaced “MSN-style” user-settings copy with desktop notification language, requests browser notification permission when enabled, and uses system notifications for off-window inbound messages with the in-app popup as fallback.
- **fix(inbox):** expanded the assignment picker to fit up to 15 operators before scrolling, kept it searchable for larger teams, and highlighted assigned operators with an emerald rail/fill.
- **fix(notes):** resolved internal note author UUIDs to workspace member display names when profile fields are available.
- **fix(nav):** enlarged the sidebar wordmark by 20% and changed active nav rows from gray to the same emerald-tinted highlight language as internal settings menus while keeping the left emerald rail.

## v0.15.17 — 2026-05-02

Inbox realtime pipeline consolidation. Eliminates the message-disappearance race between broadcast-applied messages and stale HTTP refresh responses.

- **fix(inbox):** guard `mergeConversations` against preview-only message regression — a hydrated thread can never be collapsed to fewer messages by a stale aggregate refresh.
- **fix(inbox):** targeted broadcast refreshes now fetch envelope-only (`?envelopeOnly=1`) so the HTTP response never races against broadcast-applied message content.
- **fix(inbox):** remove `postgres_changes` WAL subscription — broadcast is now the sole realtime transport, halving event processing per inbound message.
- **feat(inbox):** unify `NEXT_PUBLIC_INBOX_LOCAL_CACHE_ENABLED` + `NEXT_PUBLIC_INBOX_LOCAL_CACHE_METRICS` into single `NEXT_PUBLIC_INBOX_REALTIME_MODE` (`broadcast` | `cache` | `full`), defaulting to `cache` (Dexie ON for all operators).

## v0.15.16 — 2026-05-02

Inbox private realtime delivery hotfix. This patch restores live `/inbox` materialization by making server-side webhook broadcasts match the private Supabase Realtime channels used by the app.

- **fix(realtime):** publish workspace broadcast events with `private: true` so worker/webhook `httpSend()` messages reach private inbox subscribers.
- **fix(realtime):** move `broadcast.self` into the Supabase channel `config` object so the SDK actually enables self-delivery semantics.
- **fix(inbox):** log low-noise postgres_changes safety-net subscription errors/timeouts without exposing customer PII.

## v0.15.15 — 2026-05-02

Inbox realtime performance patch release. This release lands the scoped WhatsApp webhook broadcast pipeline and the matching operator inbox realtime UX hardening.

- **feat(database):** emit workspace-private, message-scoped webhook broadcasts for inbound WhatsApp messages and provider status updates.
- **fix(inbox):** apply scoped realtime message/status broadcasts immediately in `/inbox`, including optimistic outbound dedupe by client message id.
- **fix(inbox):** clarify customer presence/activity labels and refresh customer last-seen state from inbound realtime materialization.

## v0.15.14 — 2026-05-02

Inbox realtime performance hardening release train. This patch aligns the repository and operator app version before the BORD-561/BORD-562/BORD-563 scoped realtime PR wave lands.

- **chore(release):** align root and `apps/app` package versions to v0.15.14 so subsequent inbox realtime hardening PRs share the same release train baseline.

## v0.15.12 — 2026-05-02

Canonical inbox conversation tags (BORD-559).

- **fix(inbox):** reset the conversation label picker whenever the selected conversation changes so labels added to one thread cannot appear on another reused React component instance.
- **feat(inbox):** hydrate inbox rows and selected conversations from the normalized `conversation_labels` / `conversation_label_links` tables instead of the legacy `conversations.tags` array, with server-side `/api/inbox/conversations` label filters.
- **feat(campaigns):** add explicit `tag_conversation` campaign response actions alongside existing `tag_contact`, keeping audience contact tags separate from operator inbox triage labels.

## v0.15.11 — 2026-05-02

Full SEO stack for apps/web (BORD-552 through BORD-557).

- **feat(seo):** register `packages/seo` in workspace, add `@repo/seo` dep to `apps/web`, migrate all 12 sub-pages from raw `Metadata` inline to `createMetadata()` — every page now gets OG/Twitter card defaults automatically
- **feat(seo):** `sitemap.ts` covering 11 static routes + dynamic changelog and customer slugs with correct `lastModified` dates
- **feat(seo):** `robots.ts` with crawl rules (`allow /`, `disallow /api/ /_next/`) and sitemap pointer
- **feat(seo):** JSON-LD structured data — `Organization` (homepage), `SoftwareApplication` (product), `FAQPage` (pricing, 6 Q&A), `Article` (changelog entries), `BreadcrumbList` (compare pages)
- **feat(seo):** canonical URLs and hreflang alternates for all 7 locales (en/it/es/de/fr/pt/zh + x-default) via `pathname` field on `createMetadata()`
- **feat(seo):** per-page OG images via `next/og` `ImageResponse` — shared dark template with emerald glow, white wordmark, per-page title/desc; dynamic for changelog entries and customer stories
- **chore:** standardise metadata title separators to ` | Switchbord` across all 7 locale message files

## v0.15.10 — 2026-05-02

Transactional template and webhook integration docs (BORD-548). This patch adds the external-system guides needed to use the BORD-535 through BORD-547 transactional messaging foundation safely.

- **docs(api):** added `POST /api/v1/template-sends` reference with authentication, idempotency, body variables, URL button variables, DOCUMENT headers, responses, and error classes.
- **docs(guides):** added receipt-link and PDF/document receipt walkthroughs for direct API sends and inbound webhook mappings.
- **docs(webhooks):** documented HMAC-only inbound webhook signing, dry-run rollout, sanitized run logs, mapping expressions, and the current live-promotion lock.
- **docs(nav):** added Guides navigation and linked the transactional-send reference from the API Reference tab.

## v0.15.9 — 2026-05-02

Hardened the Fingerprint Pro client identify flow against timeouts so the
`Failed to fetch visitor data on mount: FingerprintError: Client timeout`
warning that fired on every inbox load no longer breaks PostHog identify
for users on slow or filtered networks.

- Switched `useVisitorData` to `immediate: false` and now drive `getData()`
  ourselves on mount. @fingerprint/react v3 hardcodes a `console.error` in
  its own auto-fetch effect (`fingerprint-react.mjs:194`) which rrweb
  session-replay was recapturing as an ~80-line stack trace in production
  on every Client timeout. With manual invocation, all logging flows
  through our structured `formatFingerprintError` warn path and the
  library's `console.error` never fires.

- `apps/app/lib/use-fingerprint-identify.ts` now passes
  `timeout: 10_000` to `useVisitorData`, pinning the @fingerprint/agent
  v4 client timeout explicitly at the call site instead of relying on
  the SDK default. Slow operator devices on hotel/corporate Wi-Fi were
  the dominant failure mode.
- The mount log line is now structured and grep-able:
  `[fingerprint] visitor-data timeout` for client timeouts and
  `[fingerprint] visitor-data error: <msg>` for anything else (invalid
  key, wrong region, network blocked). Replaces the noisy
  `Failed to fetch visitor data on mount: FingerprintError: …` format.
- Added a localStorage pseudo-id fallback under
  `inbox_pseudo_visitor_id`. When Fingerprint errors, we generate a
  stable per-device UUID and push it to PostHog as
  `fp_pseudo_visitor_id` (super-property + person property), so
  cohorting and pre/post-login session merging continue to work even
  when Fingerprint is unreachable.
- The fallback runs at most once per mount via a ref guard, and any
  `posthog.register/identify` throw is caught locally so analytics
  failures never escape into the React render path.
- Healthy Fingerprint paths are unchanged: `fp_visitor_id` /
  `fp_request_id` registration, the userId-gated `posthog.identify`,
  and the server-side `/api/fingerprint/identify` enrichment call all
  behave exactly as before.

## v0.15.8 — 2026-05-02

Guided inbound webhook mapping builder (BORD-547). This patch turns the Webhooks & API configurator from raw JSON mapping into a tenant-friendly builder for transactional template webhooks.

- **feat(webhooks):** Settings now loads approved Utility templates, extracts body, URL-button, and document-header requirements, and guides operators through payload-path/literal/JSON mappings.
- **feat(webhooks):** added sample-payload dry-run previews that render the resolved transactional template-send request and block creation until required mappings validate.
- **security(webhooks):** server routes reject unsafe mapping targets, block direct live-mode promotion, and keep created webhook configs dry-run/disabled until a future run-log verified promotion flow lands.
- **fix(webhooks):** inbound webhook mapping now supports nested transactional variables, prefixed mapping expressions, named BODY variables, and prototype-pollution-safe mapping targets.
- **test:** added mapping-builder, inbound-webhook adapter, and transactional-template component coverage for receipt-link/PDF workflows and unsafe mapping inputs.

## v0.15.7 — 2026-05-02

Inbox local cache — default ON for the full cohort. Both kill switches
now default to **enabled** in production; flip to `false` via env var
to opt out.

- `apps/app/lib/inbox-cache/flags.ts` reads
  `NEXT_PUBLIC_INBOX_LOCAL_CACHE_ENABLED` and
  `NEXT_PUBLIC_INBOX_LOCAL_CACHE_METRICS` with default ON. Only an
  explicit `"false"` (case-insensitive) opts out.
- `window.__inboxLocalCache.{enable,metrics}` overrides remain
  available for dev/test, and now write authoritatively (previously
  ORed with the env value, which couldn't disable).
- All BORD-512/513 cache wiring shipped behind these flags is now
  user-facing: cached-first reads, delta sync, status-mutation
  reconciliation via the realtime bridge, and shadow-mode metrics.
- Pairs with v0.15.6 (BORD-551) which fixed the CHANNEL_ERROR race
  on the Broadcast subscription. Without that fix this rollout would
  silently miss status mutations on already-cached rows.

If something breaks for a specific environment, set
`NEXT_PUBLIC_INBOX_LOCAL_CACHE_ENABLED=false` in Vercel to fall back
to the pre-cache behaviour without rebuilding the rest of the inbox.

## v0.15.6 — 2026-05-02

Fixed a CHANNEL_ERROR race in the inbox Broadcast subscription
(BORD-551). The `private: true` workspace channels declared in
`packages/realtime/src/subscribe.ts` need an authenticated JWT on the
realtime websocket to satisfy the RLS policy added in
`20260511000000_realtime_broadcast_workspace_rls.sql`. The
`@supabase/ssr` browser client populates the session asynchronously,
so the previous code subscribed before the JWT was attached and every
inbox load logged `[realtime] Channel workspace:<ws>:messages error`.

- `subscribeToWorkspace` now awaits `client.auth.getSession()` and
  forwards the access token to `supabase.realtime.setAuth(jwt)` before
  opening any channel. Channels are deferred to a microtask so the
  function signature stays sync (no callsite changes needed).
- Added `client.auth.onAuthStateChange` listener that re-runs
  `realtime.setAuth(jwt)` on every `TOKEN_REFRESHED` and `SIGNED_IN`
  event so long-lived inbox sessions don't drop their broadcast
  connection when the session rotates.
- `unsubscribe` now also tears down the auth-state listener.
- Unblocks the BORD-513 realtime-cache bridge so it can actually
  receive broadcasts when the kill switches flip on.

## v0.15.5 — 2026-05-02

Inbound webhook authentication hardening (BORD-546). This patch removes raw webhook secret transmission from inbound webhook requests and standardizes tenant webhook verification on timestamped HMAC signatures.

- **security(webhooks):** `POST /api/v1/inbound-webhooks/:slug` now rejects both `?secret=` and the deprecated `X-Switchbord-Webhook-Secret` header before the request reaches the processor.
- **feat(webhooks):** inbound webhook signatures now use `X-Switchbord-Signature: t=<unix>,v1=<hmac>` with a five-minute replay window and timing-safe digest comparison.
- **test:** added adapter and API-route coverage for valid signatures, missing timestamps, expired timestamps, invalid signatures, duplicate `v1` digest formats, and raw-secret rejection.
- **docs:** updated the inbound webhook API reference and Settings UI copy to show signature-only requests and remove raw-secret examples.

## v0.15.4 — 2026-05-02

Inbox local cache — Phase 4 wiring complete (BORD-513). The
realtime-cache bridge module added in v0.15.3 is now connected to the
existing Supabase Realtime listener in `inbox-workspace.tsx`, so when
the kill switches flip on the cache picks up new rows and status
mutations as broadcasts arrive.

- `inbox-workspace.tsx` instantiates `bridgeRealtimeBroadcastsToCache`
  in a flag-gated effect (returns a no-op when both
  `NEXT_PUBLIC_INBOX_LOCAL_CACHE_ENABLED` and
  `NEXT_PUBLIC_INBOX_LOCAL_CACHE_METRICS` are off).
- The realtime listener's `queueConversationRefresh` helper now also
  dispatches the conversationId to the bridge. The existing
  120 ms debounce + aggregate refresh path is preserved as a safety
  net; the bridge runs in parallel with its own 250 ms per-conversation
  debounce.
- No production behaviour change. Both kill switches still default OFF.
- Phase 4 is now feature-complete behind the kill switch. Rollout
  sequence (per the offline-first roadmap): enable
  `NEXT_PUBLIC_INBOX_LOCAL_CACHE_METRICS=true` in staging, watch
  `inbox_cache_divergence` for 7 days, then 5 % / 25 % / 100 %.

## v0.15.3 — 2026-05-02

Inbox cache status-mutation reconciliation (BORD-513 client wiring, Phase 4 of BORD-508). All cache machinery for status-mutation propagation lands behind the existing kill switches, both of which remain OFF in production.

- `syncConversationMessages` now takes a `mode: "delta" | "status-reconcile" | "both"` (default `"both"`). The status-reconcile pass uses the new `updatedAfter`+`updatedAfterId` cursor merged in PR #976 to pick up status mutations (sent → delivered → read → failed) on already-cached rows.
- `sync_state` rows persist a separate `latestMessageUpdatedAt` / `latestMessageUpdatedId` watermark, advanced from `pageInfo.latestUpdatedWatermark`. The createdAt-based delta watermark and the updatedAt-based reconcile watermark are tracked independently so neither pass can clobber the other.
- `useConversationCacheEffect` runs delta first, then status-reconcile, on every selection change so the cached snapshot reflects mutations before the shadow-mode divergence harness compares cache vs. network.
- New `bridgeRealtimeBroadcastsToCache` module (in `apps/app/components/inbox/realtime-cache-bridge.ts`, also re-exported from `@/lib/inbox-cache`) maps Supabase Realtime broadcast events to a `syncConversationMessages` "both" call, with a 250 ms per-conversation debounce. The module is **not** wired into `inbox-workspace.tsx` yet — that's a thin follow-up.
- New helpers `getLatestUpdatedWatermark` / `setLatestUpdatedWatermark` for the persisted updatedAfter cursor; the public `InboxCacheStore` interface is unchanged.
- Both kill switches (`NEXT_PUBLIC_INBOX_LOCAL_CACHE_ENABLED`, `NEXT_PUBLIC_INBOX_LOCAL_CACHE_METRICS`) still default OFF, so production behaviour is unchanged by this PR.

## v0.15.2 — 2026-05-02

Transactional template API and inbound webhook configurator (BORD-535). This patch release publishes the full utility-first transactional messaging batch after PRs #969, #972, and #974 landed on main.

- **feat(api):** added `POST /api/v1/template-sends`, an API-key authenticated transactional WhatsApp template-send endpoint that resolves workspace scope from the caller's API key, sends by recipient phone/external id, validates approved UTILITY templates, compiles runtime components, and queues existing `message.dispatch` jobs.
- **feat(templates):** added receipt-link and PDF/document receipt starter UTILITY templates for payment and instalment confirmations in Italian and English, plus implementation guidance for Option A URL buttons and Option B DOCUMENT headers.
- **feat(webhooks):** added inbound webhook configs/runs with workspace-scoped RLS, HMAC ingress, one-time secret reveal, dry-run-by-default posture, sanitized run logs, and Settings > Integrations > Webhooks & API.
- **security:** blocked marketing templates by default, kept tenant resolution server-side, removed query-string secret support, prevented invalid-signature idempotency poisoning, and avoided storing raw customer payloads/variables in webhook run logs.
- **docs:** added public docs for inbound webhook authentication, mapping, run logs, and current execution behavior.

## v0.15.1 — 2026-05-02

Inbox selected-thread hydration patch — fixes a BORD-521 interaction where the optimized conversation list payload correctly returned only the latest message preview, but the selected conversation detail pane skipped its direct full-history refresh because the SSR list payload was treated as freshly hydrated.

- **fix(inbox):** selected conversations with list-preview-only message state now run the direct `getConversationById` refresh so the thread hydrates the full chain instead of a single latest bubble
- **test:** added regression coverage for preview-only selected conversations and redundant-refresh skipping after full-thread hydration

## v0.15.0 — 2026-05-02

Inbox local cache — Phase 3 foundation (BORD-512). Selected-conversation
flow now has a cached-first read path wired into `apps/app/components/inbox-workspace.tsx`,
gated behind two kill switches that default OFF in production
(`NEXT_PUBLIC_INBOX_LOCAL_CACHE_ENABLED`, `NEXT_PUBLIC_INBOX_LOCAL_CACHE_METRICS`).

This release opens the `0.15.x` train to collect the remaining BORD-508
offline-first phases (BORD-513 realtime → cache reconciliation, BORD-514
virtualization, BORD-515 cached conversation list, BORD-516 observability
+ rollout). Patch versions inside `0.15.x` will batch related work as
described in the offline-first roadmap doc.

- New `useConversationCacheEffect` hook seeds the message thread from
  Dexie on selection change when the cache flag is on, then runs a delta
  sync against `/api/inbox/conversations/:id/messages`.
- New shadow-mode harness: when metrics is on but cache is off, both
  paths run, message arrays are hashed, and `inbox_cache_divergence`
  events fire on mismatch (throttled to once per conversation per minute).
- New PostHog wrapper (`captureCacheEvent`) emits `inbox_cache_hit`,
  `inbox_cache_miss`, `inbox_cache_write_ms`, `inbox_cache_divergence`,
  and `inbox_cache_clear` (the last fed from the Dexie store's
  `onClearEvent` hook landed in BORD-523).
- The existing aggregate-event refresh path is preserved as a safety
  net; the cache hook only owns the message thread, not the conversation
  envelope.
- No production behavior change. Rollout sequence (per the offline-first
  roadmap): enable metrics in staging, watch divergence for 7 days,
  then 5% / 25% / 100% cohorts.

## v0.14.14 — 2026-05-02

Supabase Auth email delivery patch — routes hosted Supabase Auth through Resend, adds branded TokenHash templates, and keeps recovery/invite callbacks compatible with the App Router auth flow.

**Highlights:**

- **chore(email):** defaulted Switchbord transactional email to `info@switchbord.ai` and documented `RESEND_API_KEY` / `RESEND_FROM_EMAIL` usage across local examples.
- **feat(auth):** added branded Supabase Auth templates for confirmation, recovery, magic link, Supabase Auth invite, email change, and reauthentication with the Switchbord wordmark.
- **fix(auth):** taught the App Router callback to recover safe nested `next` paths from Supabase `redirect_to` values for TokenHash links.
- **ops(auth):** added a reproducible Supabase Management API script and runbook for applying Resend SMTP and template config.

## v0.14.15 — 2026-05-02

Consent keyword tightening — removes all broad opt-out keywords ("NO", "BASTA", "FINE", "CANCEL", etc.) that caused false positive opt-outs when contacts replied conversationally. New rule: only "STOP" and "NON CONTATTARMI" trigger an opt-out. This was raised by a real incident (Vincenza Sinesi opted out by replying "No" to a question about travel dates).

- **fix(consent):** `STOP_KEYWORDS` reduced to `{"STOP", "NON CONTATTARMI"}` — removes NO, STOPALL, UNSUBSCRIBE, CANCEL, END, QUIT, PARE, BASTA, FERMATI, CANCELLA, ANNULLA, DISISCRIVITI, FINE, NO PIU, SAIR, CANCELAR, ALTO, PARAR
- **fix(consent):** `OPT_OUT_KEYWORDS` in `classifier.ts` aligned to the same two-keyword policy
- **test:** consent-keywords test suite updated — 29 tests, explicitly asserting NO and removed keywords no longer trigger opt-out

## v0.14.12 — 2026-05-02

User Management — renames Settings > Access to "User Management" and lets workspace admins edit any member's first name, last name, and avatar from the panel. Also fixes the UUID display bug in assignment dropdowns for users who never set their name.

- **feat(settings):** renamed "Access" → "User Management" in sidebar nav, tab label, and all 7 locale files (en/it/es/de/fr/pt/zh)
- **feat(settings):** `WorkspaceMemberSummary` extended with `firstName`, `lastName`, `displayName` fields
- **feat(settings):** edit dialog (pencil icon per row) lets admins pre-populate and save any member's profile without touching their locale or notification preferences
- **feat(api):** new `PATCH /api/settings/access/members/[userId]/profile` endpoint — admin-only, preserves existing locale + preferences
- **fix(inbox):** UUID display bug fixed in assignment dropdowns — users with no name set now show as `User c9d3ab1f` instead of the full raw UUID

## v0.14.11 — 2026-05-02

Mark as unread — operators can now flag any conversation as unread from the `...` actions menu. Sets `unread_count = 1`, the green dot appears in the sidebar immediately (optimistic update), and the conversation is deselected so it bubbles to the top of the inbox list.

- **feat(inbox):** added "Mark as unread" item to `ConversationActionsMenu` with `MailIcon`
- **feat(api):** extended `PATCH /api/inbox/conversations/[id]/actions` with `mark_unread` action (`unread_count = 1`)
- **feat(db):** added `markConversationUnread` adapter and public export
- **feat(i18n):** `markAsUnread` key added across all 7 locale files
- **chore:** synced root `package.json` version to match `apps/app` (both now `0.14.11`)

## v0.14.9 — 2026-05-01

Draft-only campaign responder foundation — adds the structured responder contract, campaign inbound attribution, and a deterministic draft-only finalizer for safe operator-reviewed Futura campaign replies.

**Highlights:**

- **feat(ai):** added `responder_output_v1`, a strict structured output contract for campaign responders.
- **feat(campaigns):** added a workspace-scoped campaign responder context resolver that attributes inbound replies to campaign messages or marks them ambiguous/unsolicited.
- **feat(inbox):** added a draft-only finalizer that creates `message_drafts` metadata without sending outbound WhatsApp messages.
- **security(ai):** blocks LLM execution before consent failures or existing human-handoff conversations, validates caller-supplied context against workspace/inbound DB truth, and uses read-before-insert draft idempotency.
- **docs(ops):** added implementation plan and Futura responder runbook for draft-only piloting.

## v0.14.8 — 2026-05-01

WhatsApp-style emoji picker in the inbox composer.

- New `EmojiPicker` popover next to the paperclip in both desktop (`inbox-workspace`) and mobile (`inbox-mobile-layout`) composers.
- Nine categories (recents, smileys, people, animals, food, activities, travel, objects, symbols, flags) with category tabs and tokenised AND-search across name + keywords.
- localStorage-backed recents with dedupe-and-prepend (cap 24); recents tab auto-shows when populated.
- Desktop inserts at the textarea cursor with caret restore via `requestAnimationFrame`; mobile appends since the mobile composer doesn't expose a textarea ref.
- Hand-rolled unicode catalogue (~700 emoji) — no npm dependency added.
- 18 new vitest cases covering catalogue invariants (no in-category dupes, every entry valid), search semantics, and the `updateRecents` pure helper.
- i18n keys added across all 7 locale files; non-English locales use English fallback per the project rule. Existing `replyPicker` translations preserved.

## v0.14.7 — 2026-05-01

Sidebar-09 navigation and campaign launch control patch — updates the app operator sidebar to follow the shadcn sidebar-09 interaction pattern and lets operators start staged campaign batches from `/campaigns` while preserving image-header template components and staged first-name personalization.

**Highlights:**

- **feat(app-sidebar):** added a sidebar navigation search input that filters top-level items, nested children, and grouped settings entries in real time.
- **feat(app-sidebar):** aligned section behavior with sidebar-09 style patterns by keeping collapsible groups open while searching and by surfacing a clear empty-results state.
- **fix(app-sidebar):** normalized active-state handling across nested routes so submenu items correctly highlight without marking index submenu items active on sibling routes.
- **feat(i18n):** added localized `sidebar.searchNavigation` and `sidebar.noNavigationResults` labels across `en`, `it`, `es`, `de`, `fr`, `pt`, and `zh` bundles.
- **feat(campaigns):** add a guarded Start campaign action for draft campaigns with materialized queued recipients.
- **fix(campaigns):** merge campaign runtime template components into dispatch payloads before body variables, enabling V10_b IMAGE-header sends from product dispatch.
- **fix(personalization):** prefer staged recipient/contact `first_name` metadata before falling back to full contact names, avoiding all-caps first-name sends.
- **test(campaigns):** cover runtime component ordering, first-name precedence, and launch-to-dispatch payload behavior.

## v0.14.6 — 2026-05-01

Inbox local cache foundation patch — adds the staged architecture plan, workspace-scoped message delta API, and browser-safe local cache primitives for cached-first inbox history without enabling cached-first UI behavior yet.

**Highlights:**

- **docs(inbox):** added the implementation plan for IndexedDB-backed inbox cache, delta sync, realtime reconciliation, virtualization, rollout flags, metrics, and privacy guardrails.
- **feat(inbox):** added `GET /api/inbox/conversations/:conversationId/messages` for latest-page, after-watermark, and before-cursor message sync with workspace-scoped reads.
- **feat(inbox):** added local cache primitives for conversations, messages, sync state, metadata, retention pruning, workspace cache clearing, and scoped `clientMessageId` optimistic-message reconciliation.
- **security(cache):** minimized local persistence by whitelisting conversation/contact/media fields and dropping binary blobs, `data:` URLs, and `blob:` URLs from cached media metadata.

## v0.14.3 — 2026-04-30

Conversation assignment safety patch — prevents ambiguous assignment payloads from clearing ownership unless the operator explicitly chooses to unassign.

**Highlights:**

- **fix(inbox):** require explicit `{ intent: "unassign" }` before clearing a conversation assignment.
- **fix(inbox):** keep assign requests compatible with `{ operatorId }` while supporting explicit `{ intent: "assign", operatorId }` payloads.
- **test(inbox):** cover empty bodies, ambiguous payloads, explicit unassign, and assign route behavior.

## v0.14.2 — 2026-04-30

Inbox notification patch — adds an old-school MSN-style bottom-right pop-up for eligible inbound conversations while Switchbord is minimized or in another tab.

**Highlights:**

- **feat(inbox):** added a bottom-right message pop-up for inbound inserts when the app is hidden or unfocused.
- **fix(notifications):** suppresses pop-ups, audio, and badge side effects for conversations assigned to another operator.
- **feat(settings):** added a user settings notification toggle for the pop-up preference.

## v0.14.1 — 2026-04-30

Worker outbox latency hotfix — restores the Railway worker's low-latency outbox path after operator sends queued behind webhook-status bursts.

**Highlights:**

- **fix(worker):** start the production worker through `apps/worker/src/index.ts` so realtime outbox wakeups and scheduler startup code are active.
- **fix(worker):** force the Railway worker poll fallback to 1s for the process, overriding the stale 5s service variable until dashboard cleanup lands.
- **fix(worker):** build the worker from `src/index.ts`, remove the direct `worker.ts` auto-start to avoid bundled double-starts, and log the effective entrypoint/poll interval at startup.
- **docs(ops):** document the queue-latency root cause and production-scale outbox lane/concurrency plan tracked by BORD-483.

## v0.14.0 — 2026-04-30

Inbox outbound media rendering and image-template hardening release — makes outbound image attachments and approved image-header template sends visible in the inbox while guarding WhatsApp runtime media compatibility.

**Highlights:**

- **fix(inbox):** render outbound media attachments from queued message payloads when media columns are absent.
- **fix(inbox):** render outbound template IMAGE header media from `templateComponents` so image-header templates show their sent photo in the thread.
- **fix(messages):** validate WhatsApp template IMAGE header assets as JPEG/PNG before enqueueing to avoid asynchronous Meta `131053` media failures.
- **fix(webhooks):** route Meta template lifecycle webhooks by WABA id when phone number metadata is absent.

## v0.13.1 — 2026-04-30

Inbox hotfix patch — fixes selected-conversation refreshes that could stay capped/stale around the inbox page boundary.

**Highlights:**

- **fix(inbox):** loaded id-filtered conversation refreshes through workspace-scoped `getConversationById` instead of filtering the first inbox page, preserving full hydrated message history for long threads.
- **test(inbox):** added a regression covering a 67-message selected conversation refresh.

## v0.13.0 — 2026-04-29

WhatsApp Flows runtime release — turns the prior Flows planning work into a shippable runtime path: local Flow registry, Flow JSON validation, Meta management wrappers, interactive Flow sends from journeys/campaign follow-ups, lifecycle/completion webhooks, and the Futura quote-interest starter Flow.

**Highlights:**

- **feat(flows):** added Flow JSON/domain validators with current Meta version gates through Flow JSON 7.3 and Data API 4.0.
- **feat(flows):** added Meta Flow Management API wrappers for create/update/upload/publish/preview/deprecate/delete on Graph API v25.0.
- **feat(flows):** added `whatsapp_flows` and `whatsapp_flow_events` persistence with workspace-scoped RLS and redacted event summaries.
- **feat(messages):** added outbound-safe `interactive.type = "flow"` dispatch support with flow tokens and published-flow checks.
- **feat(journeys):** wired `send_flow` runtime nodes to send WhatsApp Flow messages and resume on `nfm_reply` completions.
- **feat(campaigns):** added campaign response → journey bridge support for Futura-style sequential follow-up flows.
- **feat(app):** added `/journeys/flows` runtime registry UI and starter Futura quote-interest Flow import/validation.
- **fix(webhooks):** normalized Flow completion replies and lifecycle status webhooks into workspace-scoped flow events.

**Between versions:** `v0.13.0` is the coherent Flows runtime train. It intentionally does not claim the full visual Meta Flow builder or encrypted endpoint-powered Data Exchange backend; those remain future builder/runtime phases.

## v0.12.2 — 2026-04-29

Inbox responsiveness and internationalization hardening patch — keeps the operator composer usable while outbound replies are queued and makes language selection meaningful beyond the app sidebar by wiring marketing runtime locale negotiation, Languine-managed web bundles, and docs-localization workflow.

**Highlights:**

- **fix(inbox):** kept the desktop/mobile composer editable while text/template sends are pending (#799).
- **fix(inbox):** added optimistic outbound bubbles plus composer-level pending/failed retry feedback (#799).
- **fix(inbox):** moved operator typing indicators directly above the composer on desktop and mobile (#799).
- **fix(messages):** threaded `clientMessageId` through inbox sends and scoped idempotency lookups by workspace/conversation/client id (#799).
- **fix(messages):** de-duped optimistic local messages against server/realtime messages and preserved retry idempotency keys (#799).
- **feat(web):** added Next Intl runtime wiring, locale cookies, `x-next-intl-locale` proxy headers, localized root metadata, and web message bundles for `en`, `it`, `es`, `de`, `fr`, `pt`, and `zh`.
- **fix(app):** removed `en`/`it`-only allowlists so all configured locales can drive `html lang` and app shell locale state.
- **fix(app):** applied locale cookies/headers to auth redirect responses and translated the mobile bottom navigation labels.
- **docs(i18n):** added the public docs internationalization plan and a message-key parity audit script for app and web bundles.

**Between versions:** `v0.12.2` combines a focused messaging QoL patch after the Futura campaign release train with the i18n runtime foundation needed to complete Italian-first localization across app, web, and docs.

## v0.12.1 — 2026-04-27

Futura campaign flow release — typed segmentation, materialized recipients, personalized template dispatch, button replies, safe launch, provider status reconciliation, and runbook/compliance artifacts.

**Highlights:**

- **feat(campaigns):** materialized tagged campaign recipients before dispatch (#741).
- **feat(campaigns):** personalized campaign template dispatch from metadata bindings (#742).
- **feat(webhooks):** normalized campaign button replies and recorded marketing opt-outs (#743).
- **fix(journeys):** resumed waits with button routes and workspace-scoped journey resume (#744).
- **fix(campaigns):** supported typed segment custom-field filters for Futura audience filters (#745).
- **feat(campaigns):** added safer launch/dispatch orchestration and recipient claiming (#758).
- **fix(campaigns):** reconciled provider delivery statuses into campaign recipients (#762).
- **feat(campaigns):** replaced legacy launch with draft → materialize → preview → explicit LAUNCH confirmation (#763).
- **docs(campaigns):** added Futura dry-run fixtures, launch/pause/rollback runbook, docs page, and compliance package (#764).

**Between versions:** `v0.12.1` was not a small patch in product terms; it was the Futura campaign launch-readiness wave. It should have been rolled as a coherent campaign release train with the changelog and docs updated at the same time as the launch artifacts.

## v0.12.0 — 2026-04-26

Media, notifications, template improvements, Marketing Messages API wiring, and the immediate pre-Futura campaign foundation.

**Highlights:**

- **feat(notifications):** audio and visual inbound message alerts (BORD-421).
- **feat(inbox):** file-type icons and PDF inline preview for inbound documents (#708).
- **feat(inbox):** template variable fill and live preview dialog.
- **feat(templates):** Android deep-link button and Call Permission Request template support.
- **feat(mm-api):** Marketing Messages API integration (BORD-352, BORD-373).
- **fix(inbox):** modernized message bubbles and media rendering.
- **fix(hydration):** replaced locale-dependent date strings with deterministic formatting across app components.

**Between versions:** `v0.12.0` was the bridge from general alpha product polish into a campaign-capable system. It should be treated as the pre-launch media/template/marketing-infrastructure release.

## v0.11.0 — 2026-04-17

Builder and public-surface release — template renderer/builder, graphical journey editor, command palette, consent ledger, social proof, public changelog, footer expansion, and docs strip.

**Highlights:**

- **feat(templates):** pixel-accurate WhatsApp template renderer (#315).
- **feat(templates):** visual three-pane template builder (#316).
- **feat(journeys):** graphical journey editor with React Flow (#317).
- **feat(ui):** command palette (⌘K) (#309).
- **feat(consent):** consent ledger and STOP/START keyword handler (#306).
- **feat(web):** live GitHub stars widget and real social-proof strip (#412).
- **feat(web):** expanded footer and added the three-card docs strip (#415).
- **feat(web):** shipped `/changelog`, entry pages, and RSS feed (#416).

**Between versions:** This was the release where Switchbord became visibly productized: authoring surfaces, compliance primitives, and the public marketing/changelog surfaces arrived together. The original web changelog backfill used fabricated historical dates; this entry now reflects the actual 2026-04-17 merge wave.

## v0.10.0 — 2026-04-17

Alpha UX polish release — inbound agent drafts, first-run onboarding, inbox density, design primitives, and landing-page presentation.

**Highlights:**

- **feat(agent):** auto-triggered `agent.run` on inbound messages plus draft accept/reject APIs (#307).
- **feat(ui):** settings auto-reply toggle and inbox draft banner (#310).
- **feat(onboarding):** first-run-to-first-message guided wizard (#305).
- **feat(design):** shared tokens, motion helpers, empty states, and skeleton primitives (#311).
- **feat(inbox):** density pass with 64px rows, active-state polish, Settings collapse, and unread-in-title (#312).
- **chore(ui):** microcopy sweep (#313).
- **feat(web):** landing polish with hero mockup, feature depth, mesh gradient, and sticky CTA (#314).

**Between versions:** `v0.10.0` turned foundational runtime work into a more usable alpha: better first-run, better inbox pacing, and clearer operator controls.

## v0.9.0 — 2026-04-16

Webhook and operations hardening release — audit logs, Meta account alerts, multi-tenant verification, and clearer channel validation.

**Highlights:**

- **feat(audit):** workspace-scoped audit logs, usage stats, and rate limiting.
- **feat(webhook):** Meta `account_alerts` webhook handler and operations panel.
- **fix(webhook):** multi-tenant Meta webhook verification.
- **feat(settings):** restored Meta verify token generation for customer orgs.
- **refactor:** merged inbox sidebar into the operator-sidebar pattern.
- **fix(validation):** resolved target channel by `activeChannelId` instead of fallback phone-number lookups.

**Between versions:** `v0.9.0` moved WhatsApp ingestion from a blind webhook path toward an observable, multi-tenant operational surface.

## v0.8.0 — 2026-04-15

Security and multi-tenancy release — auth guards, workspace threading, PII redaction, GDPR retention, asset storage, API key generation, and Meta API v25 alignment.

**Highlights:**

- **feat(security):** hard auth guard on `/api/ai-assistant`.
- **fix(security):** gated env-secret fallback and open-redirect fixes.
- **feat(security):** `resolveCallerWorkspace` and workspace threading across app/database paths.
- **feat(compliance):** GDPR data retention and session hardening.
- **feat(security):** JWT workspace claims and edge middleware.
- **feat(storage):** workspace asset storage via S3-compatible pipeline.
- **feat(api):** API key generation with `swb_` prefix.
- **chore(whatsapp):** bumped default Meta Graph API version from v23 to v25.

**Between versions:** This was the trust-foundation release. It corrected the early single-workspace posture and made later alpha work safer to build on.

## v0.5.0 — 2026-04-14

Messaging capability release — rich media, interactive WhatsApp messages, click-to-chat, campaign dispatch fan-out, and Margaret agent executor.

**Highlights:**

- **feat(media):** image/video/document/audio outbound sends via Meta WhatsApp API.
- **feat(interactive):** outbound button/list messages via Meta WhatsApp API.
- **feat(utilities):** click-to-chat link generator.
- **feat(broadcasts):** campaign dispatch fan-out engine.
- **feat(margaret):** agent executor runtime with tool calling, thread persistence, and execution history.
- **feat(ui):** sidebar-09 collapsible groups, settings sub-nav, and breadcrumbs.

**Between versions:** `v0.5.0` was the first release where outbound WhatsApp capability began to look like a platform instead of single-message plumbing.

## v0.4.0 — 2026-04-14

Broadcast engine foundation and Supabase migration sync.

**Highlights:**

- **feat(broadcasts):** create/launch/pause campaigns plus v1 API endpoints.
- **feat(db):** pushed API key and LLM provider migrations to Supabase.
- **docs:** removed stale control-plane and mock-mode references from public docs.

## v0.3.0 — 2026-04-14

Public REST API and inbox/settings UX release.

**Highlights:**

- **feat(api):** public REST API v1 for messages, contacts, conversations, and templates (#163).
- **feat(docs):** generated OpenAPI 3.1.0 spec with CI drift guard (#165).
- **feat(ui):** inbox dual-sidebar layout and sidebar theme/logo fixes (#173).
- **feat(setup):** individual credential saves and improved readiness UI (#174).
- **feat(inbox):** empty states and conversation row improvements (#175).
- **feat(settings):** usage tab with monthly message volume and job breakdowns (#176).

## v0.2.0 — 2026-04-12

Inbox production hardening and WhatsApp Flows planning foundation.

**Highlights:**

- **feat(inbox):** app-local inbox API surface with auth and workspace-access gating.
- **fix(inbox):** batched/debounced realtime refreshes and safer optimistic send reconciliation.
- **docs(flows):** WhatsApp Flows reference research artifact.
- **docs(flows):** detailed Flows Builder objective map and acceptance criteria.

## v0.1.8 — 2026-04-12

Setup semantics and runtime status clarity for Meta webhook onboarding.

**Highlights:**

- Relabeled webhook signing secret field to **Meta App Secret**.
- Clarified verify token copy and endpoint rendering.
- Surfaced runtime status when `SUPABASE_DB_URL` is absent.

## v0.1.7 — 2026-04-12

Provider credential workflow hardening.

**Highlights:**

- Fixed webhook callback endpoint rendering.
- Mapped missing DB URL errors to clearer operational diagnostics.
- Improved setup validation success/error copy.

## v0.1.6 — 2026-04-12

Settings secret generation and provider setup fixes.

**Highlights:**

- Fixed false 403s on settings secret generation.
- Hardened provider credential endpoint behavior.

## v0.1.5 — 2026-04-12

Release hygiene checkpoint.

**Highlights:**

- Bumped package version and changelog state after early alpha hardening.
- Kept the release train aligned enough for follow-up automation.

## v0.1.4 — 2026-04-12

Alpha legal/docs hygiene and CI scaffolding.

**Highlights:**

- Added docs hygiene scaffolding.
- Added OpenAPI sync and pending-doc-updates tracking.
- Enabled automatic branch deletion on merge.

## v0.1.3 — 2026-04-11

Dependabot and dependency upkeep baseline.

**Highlights:**

- Added weekly grouped Dependabot updates.
- Stabilized dependency review posture for the repo’s GitHub plan.

## v0.1.2 — 2026-04-11

Provider secret UX and early settings polish.

**Highlights:**

- Added SecretInput preview coverage.
- Continued provider secret UI hardening.

## v0.1.1 — 2026-04-11

Semver and changelog hygiene baseline.

**Highlights:**

- Established root semver and changelog conventions.
- Documented release helper commands.

## v0.1.0 — 2026-04-11

SecretInput and token generation release.

**Highlights:**

- **feat:** SecretInput with reveal/copy/generate.
- **feat:** provider secrets panel upgrade.
- **feat:** one-click Meta verify token generation.

## v0.0.1 — 2026-03-23

Initial repository release.

**Highlights:**

- Established the `next-forge`-aligned monorepo.
- Added Mintlify docs for architecture and operations.
- Established schema baseline and CI posture.
