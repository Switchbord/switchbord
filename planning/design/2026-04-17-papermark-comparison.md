# Papermark comparison + Switchbord marketing-surface improvement backlog

**Date:** 2026-04-17
**Author:** Max Lenarciak (via agent)
**Branch:** `design/papermark-comparison`
**Status:** Proposal — design only, no UI changes in this PR. See linked Linear parent.
**Scope:** `apps/web` (switchbord.ai) + `apps/docs` (docs.switchbord.ai). Operator app (`apps/app`) out of scope.

## Executive summary

Switchbord's marketing surface has a solid open-source hero and a strong
mega-menu, but trails Papermark on three production-quality marketing patterns:
(1) a real **changelog surface** with entries, dates, tags and an RSS feed;
(2) **social proof density** (named customer logos, named testimonials, at
least one case study); and (3) a **dedicated security/trust page** plus a
pricing section that the footer already points at but does not yet exist.
This doc proposes ten concrete, sub-three-day improvements, ranked, and lists
five things Switchbord already does better than Papermark so we keep them.

## 1. Scope of exploration

### 1.1 Papermark surfaces sampled (public fetch, 2026-04-17)

| URL | Status |
|---|---|
| `/` | fetched, structure summarised |
| `/pricing` | fetched — 4 tiers, compare table, calculator, FAQ |
| `/changelog` | fetched — reverse-chrono, dated entries, no RSS, no email subscribe |
| `/blog` | fetched — long-tail SEO, listicles ("N Best X in 2026") |
| `/enterprise` | fetched — self-host + security emphasis, FAQ, testimonial rail |
| `/customers` | fetched — 20+ named case studies with logos |
| `/data-room` | fetched — product-centric deep page with use-cases grid |
| `/security` | fetched — encryption, residency, open-source transparency, audit trails |
| `/oss-friends` | fetched — OSS cross-link page |
| `/privacy-policy`, `/terms-and-conditions` | fetched — dense but standard |
| `/docs` | 404 — Papermark has no dedicated docs subdomain; uses `/help` help-centre instead |
| `/self-hosted` | 404 — self-host CTA lives inside `/enterprise` + GitHub README |

### 1.2 Switchbord surfaces audited (local)

| Path | Notes |
|---|---|
| `apps/web/app/page.tsx` | single 731-line landing page |
| `apps/web/components/landing-nav.tsx` | mega-menu for Product + Solutions, plain links for Pricing / Docs / GitHub |
| `apps/web/components/sticky-cta.tsx` | sticky bottom CTA |
| `apps/web/app/product/page.tsx` | feature deep page |
| `apps/web/app/solutions/page.tsx` | solution-per-team deep page |
| `apps/web/app/legal/privacy`, `apps/web/app/legal/terms` | present |
| `apps/docs` | Mintlify docs — Intro, Quickstart, Environment, Contributing, Platform, Operations, Security, API reference |
| `CHANGELOG.md` | repo-local, markdown, short-form entries back to v0.1 |

## 2. Comparison matrix

Legend: ✅ strong · ⚠️ present but weaker · ❌ missing · 🚫 N/A

| Category | Papermark | Switchbord today | Verdict |
|---|---|---|---|
| Landing hero (value prop + dual CTA + social-proof strip) | One crisp headline, primary CTA + trust-strip with 10 real logos | Strong headline + dual CTA (sign-up + GitHub star), but trust strip uses mono text placeholders ("travio, plain, wise…") that look like mock data | ⚠️ |
| Feature showcase (cards + interactive tabs + screenshots) | Tabbed interactive demo on landing, dedicated product pages per feature | Static feature grid (6 cards) + mock-inbox SVG; no tabbed "product tour" | ⚠️ |
| Pricing page (tiers, compare table, FAQ, calculator) | `/pricing` with 4 tiers, feature compare matrix, seat calculator, 10-item FAQ | **Footer links to `/#pricing` anchor that does not exist.** No tier table, no compare matrix, no FAQ | ❌ |
| Changelog (public page, dates, tags, RSS) | `/changelog` with 100+ dated entries back to 2023, tags, screenshots, headings | Footer "Changelog" → GitHub Releases; repo `CHANGELOG.md` exists but no public web page | ❌ (BORD-277) |
| Blog / SEO long-tail | `/blog` with ~200 long-tail posts ("N Best X in 2026", how-to guides) | No blog surface | 🚫 for alpha; defer |
| Customer case studies | `/customers` + per-customer pages (Yuno, Backtrace, Two, Orbotix…) with named quotes, logos, $-volume stat | No customer page, no named quotes, no logos | ❌ (but alpha → will accrue) |
| Security / Trust page | `/security` — hosting regions, AES-256, TLS, audit trail, permissions, OSS transparency | Mintlify `docs/security/*` exists but no landing-linked `/security` marketing page | ⚠️ |
| Dev experience (API docs, SDKs, integration guides) | Help centre articles, no formal SDK | Mintlify `api-reference` + OpenAPI spec + `/v1` REST + webhook docs | ✅ stronger than Papermark |
| Open-source story (badges, stars widget, sponsor, self-host CTA) | `/oss-friends`, open-source badge on `/security`, GitHub link prominent, AGPLv3-style licence, but no visible star count, no sponsor button | AGPLv3 pills in hero, dedicated "Transparent by default" section with 4 deploy CTAs (GitHub / Self-host docs / Railway / Vercel), but no live GitHub-star widget, no `/oss-friends` equivalent, no sponsor link | ⚠️ |
| Solutions pages (per-industry / per-use-case) | `/solutions/*` individual landing variants: fundraising, document-tracking, investor-updates, etc. | Single `/solutions` page with 3 team-level sections (Support / Sales / Ops) | ⚠️ |
| Top nav composition | 5 items: Data Room, Pricing, Enterprise, Blog, Customers + lang picker + Log in + Start now | 5 items: Product (mega), Solutions (mega), Pricing, Docs, GitHub + Sign in + Get started | ✅ richer mega-menu |
| Footer link density | ~45 links across Product / Resources / Papermark for / Support / Tools / Data Room / Alternatives | ~15 links across Product / Resources / Legal / Community | ⚠️ |
| Status / uptime | No public status page | No public status page | 🚫 (defer) |
| Site-wide search | None visible | None | 🚫 |
| EU / data-residency copy | Heavy — EU/US/UAE regions on `/security`, hosting claims on hero | Hero line "Italian-hosted cloud"; footer "Made with care in Italy" | ✅ but could be deeper |
| Enterprise page | `/enterprise` — self-host, SSO, custom integrations, FAQ, testimonials | None | ❌ (defer to post-alpha) |
| Legal subprocessors list | `/subprocessors` present | None | ⚠️ |

## 3. What Switchbord already does BETTER than Papermark

Keep these. Do not regress.

1. **Deploy-now prominence.** Four one-click deploy CTAs (GitHub, self-host docs, Railway template, Vercel clone) sit above-the-fold of the OSS section. Papermark points to `github.com/mfts/papermark` and a self-host link inside `/enterprise` only.
2. **Developer docs entry point.** `docs.switchbord.ai` (Mintlify) ships a real API reference, architecture doc, webhook operations doc, and security section. Papermark ships a help-centre only.
3. **Dual mega-menu with product + solutions segmentation.** Product by feature, Solutions by funnel stage (Acquisition / Conversion / Retention). Papermark's top nav is flat.
4. **Licence transparency at the hero.** AGPLv3 pill in the hero with status dots (Self-host ready, Italian-hosted cloud). Papermark's hero says "Open-source core" in prose but no visible licence badge.
5. **Real tech-stack strip.** "Built with modern tools — Next.js / Supabase / TypeScript / Tailwind / shadcn / Turborepo". Speaks to the technical audience we currently have. Papermark hides its stack entirely.

## 4. Recommendations (ranked by impact × size)

Each is sized to land in 1-3 days, touches ≤ 4 files, and has one clear owner.
"PM studiable" = Papermark's implementation is public enough to review as structural reference.

### R1 — Ship the changelog page (BORD-277 input) — Priority High, Size M

Scope: `/changelog` route in `apps/web` backed by MDX frontmatter (`apps/web/content/changelog/*.mdx`) with
title, date, tags, optional hero image. Reverse-chronological list + deep-linked entry pages. RSS at
`/changelog/feed.xml`. Backfill v0.8 → v0.11 from repo `CHANGELOG.md`.

Rationale: footer already links to Changelog but routes to GitHub Releases. Public changelog is the #1
"we're alive and shipping" signal for OSS products. BORD-277 already exists — this doc informs direction:
**go with MDX (Option 2)**, not Canny, not Linear scraping. Reasons:
- Zero new infra / auth.
- MDX is a natural fit with existing Next.js stack and Fumadocs/Mintlify patterns already in repo.
- Authoring flow = PR review = same approval gate we already trust.
- Papermark's page has no RSS and no email subscribe — keep that scope tight too. RSS at `/feed.xml` is a 20-line addition and worth shipping for feed readers.

Files: new `apps/web/app/changelog/page.tsx`, `apps/web/app/changelog/[slug]/page.tsx`,
`apps/web/app/changelog/feed.xml/route.ts`, `apps/web/content/changelog/*.mdx` (~6 entries), minor
nav link update in `apps/web/components/landing-nav.tsx`. PM studiable: **yes** (page is public).

### R2 — Add a real Pricing section / page — Priority High, Size M

Scope: create `/pricing` (route segment) with 3-tier card layout (Community / Cloud / Enterprise),
feature compare table, and a 6-8 item FAQ. Keep it deliberately simpler than Papermark's seat calculator
for alpha. Fix the dead `/#pricing` anchor in landing footer.

Rationale: the footer and top nav both link to pricing; users clicking hit a dead anchor. This is
trust-damaging. Papermark's four-tier + calculator is too much for alpha; 3 tiers (Community / Cloud / Enterprise-contact-us) is the right dose.

Files: new `apps/web/app/pricing/page.tsx`, update footer + nav anchors. PM studiable: yes.

### R3 — Dedicated `/security` marketing page — Priority High, Size S

Scope: consolidate AGPLv3 / AES-256 / EU-hosted / GDPR / opt-in-management / audit-trail messaging on a
single landing-linked `/security` page. Pull content from `apps/docs/security/*` and reuse the same
headings to avoid duplication.

Rationale: enterprise buyers expect a `/security` page before they'll trial. Papermark's `/security` is
a clean pattern to study. Our Mintlify security docs are strong but hidden; landing-linked helps sales.

Files: new `apps/web/app/security/page.tsx`, nav link, footer link. PM studiable: yes.

### R4 — Replace placeholder trust-logo strip with real logos (or hide it) — Priority High, Size S

Scope: replace the mono-text `travio, plain, wise, cursor, linear, vercel` array in `apps/web/app/page.tsx:78`
with either (a) real alpha-customer logos as SVGs when we have them, or (b) remove the strip entirely and
replace with a GitHub-stars counter + deploy-count stat.

Rationale: the current strip reads as mock data because the names are lowercase, same font, no actual logos —
it damages rather than builds trust. Until we have real logos, a stars-and-deploys stat line is more honest.

Files: `apps/web/app/page.tsx` (trustLogos const + Trusted Logos section). PM studiable: partially (their
logos are real SVG assets).

### R5 — "Why Switchbord" comparison page vs respond.io / Charles — Priority Medium, Size M

Scope: new `/compare` page (or `/vs/respond-io`, `/vs/charles`) with a side-by-side feature matrix.
Papermark has "Alternatives" section in footer with 20+ comparison pages — the SEO signal is huge.

Rationale: our hero already says "alternative to respond.io and Charles". A comparison page lets that
claim carry search weight and gives sales a link to share. Start with one page (respond.io), not 20.

Files: new `apps/web/app/compare/respond-io/page.tsx`. PM studiable: yes. Content source:
`planning/COMPETITIVE_FEATURE_MATRIX.md` already exists in-repo.

### R6 — Customer stories shell + first case study — Priority Medium, Size M

Scope: new `/customers` index + `/customers/[slug]` MDX-backed case-study route. Ship with one real alpha
customer (or a self-cast "how we used Switchbord to migrate from Charles at GBVAI" case study) to avoid
an empty-state page.

Rationale: Papermark's biggest social-proof lever is 20+ named case studies. We cannot fake them —
but we can ship the shell and one entry, so every future alpha customer just becomes a PR. Do NOT ship
an empty `/customers` page.

Files: new `apps/web/app/customers/page.tsx`, `apps/web/app/customers/[slug]/page.tsx`,
`apps/web/content/customers/gbvai.mdx`. PM studiable: yes.

### R7 — Live GitHub-stars widget in hero + footer — Priority Medium, Size S

Scope: client component that fetches `github.com/repos/GBVAI/switchbord` star count at build time
(or ISR-cached at the edge). Show next to the "Star on GitHub" CTA. Render "★ N" inline.

Rationale: OSS proof. Papermark does not show a star count on its landing — this is a small
differentiator we can do better. Cache at the edge to avoid rate-limiting GitHub on every render.

Files: new `apps/web/components/github-stars.tsx`, thread into hero + footer. PM studiable: N/A.

### R8 — Expand the footer — Priority Medium, Size S

Scope: grow the footer from 4 columns to 5-6, adding a "Developers" column (API reference,
webhooks, CLI, SDKs) and a "Compare" column (respond.io, Charles, Twilio). Match Papermark's link density
without blindly cloning its sections.

Rationale: footer link density drives SEO internal-link graph and is the #1 place enterprise visitors
look for "is this a real company?" signals (security page, subprocessors, terms, status).

Files: `apps/web/app/page.tsx` (footer block, lines 518-725). PM studiable: yes.

### R9 — Solutions per industry (verticalised landing variants) — Priority Low, Size M

Scope: re-shape `/solutions` from team-level (Support / Sales / Ops) to use-case-level
(E-commerce / Travel / Financial services / Healthcare). Each becomes `/solutions/[slug]` with
industry-specific copy. Keep the existing team-level sections as top-of-page.

Rationale: Papermark has 10+ per-solution landing pages optimised for long-tail search
(fundraising, investor updates, real estate…). We already have an ERP of solutions in the mega-menu —
this turns each into a landing page.

Files: restructure `apps/web/app/solutions/page.tsx` + new `apps/web/app/solutions/[slug]/page.tsx`.
PM studiable: yes.

### R10 — Docs landing CTA block on `/` and sticky "What's new?" — Priority Low, Size S

Scope: add a small docs-entry block to the landing page between Features and Open-Source sections
linking to Quickstart + API reference + Self-hosting guide. Add a subtle sticky "What's new in v0.11?"
pill anchored to the changelog top entry (once R1 lands).

Rationale: today `Docs` is only in the nav; a landing block with 3 deep links drives more doc
engagement and answers the controller question "do we need landing-page-linked docs the way Papermark does?"
**Our answer: yes — a small block, not a full docs section.** Papermark links docs via its help centre only, which is a regression we should not copy.

Files: `apps/web/app/page.tsx`. PM studiable: partially — pattern is common across OSS landings
(Supabase, Trigger.dev, Documenso).

## 5. Direction answers for specifically-asked questions

**Q: Changelog pattern (BORD-277 input).**
Choose **MDX in `apps/web/content/changelog/*.mdx`** over Linear-scrape or Canny. Reasons: zero extra
auth/infra, PR review = authoring gate, trivial RSS, works with existing Next.js stack. Skip email
subscribe and "What's new" in-app pill for v1 of the changelog — ship a clean public page, add RSS
at `/feed.xml`. Backfill v0.8-v0.11 from `CHANGELOG.md`. Do NOT build Papermark's tag-filter UI in v1;
add flat reverse-chrono list first, tags later.

**Q: Docs pattern — do we need landing-linked docs the way Papermark does?**
**Yes, but lighter.** Papermark routes "Docs" to a help centre; we already have a real Mintlify
documentation subdomain which is stronger. Recommendation: keep the top-nav Docs link (already
present), add a 3-card docs CTA strip on the landing page (Quickstart, API reference, Self-hosting
guide). Do NOT migrate away from Mintlify — it's a competitive advantage.

**Q: Open-source-specific patterns — stars widget, self-host CTA, sponsor link.**
- **Stars widget:** ship it (R7). Small, high-signal.
- **Self-host CTA:** already strong (4 deploy buttons in OSS section). Keep as-is. Consider moving
  the "Self-hosting guide" link higher, near the hero, so the pattern is discoverable without scroll.
- **Sponsor link:** add `github.com/sponsors/GBVAI` button (if enabled) in the footer Community column.
  Low-cost, signals the OSS model is fundable. Skip if sponsors account not enabled yet — file a
  `chore` to enable it instead.
- **`/oss-friends` page:** **skip for alpha.** Papermark's page is a cross-link SEO play; our repo
  doesn't have the reciprocal relationships yet. Revisit at 1k GitHub stars.

## 6. Non-goals for this round

- No blog. Papermark's `/blog` is 200 listicle posts; we shouldn't chase SEO listicles at alpha.
- No localisation / language picker. Papermark's EN dropdown has no live alternates; it's a tease.
- No public status page. Defer until GA.
- No site-wide search. Our surface is small enough that footer navigation suffices.
- No cloning Papermark copy, layout pixels, or imagery. Pattern-level reference only.

## 7. Suggested phasing

| Wave | Tickets | Target |
|---|---|---|
| Wave 1 (unblock what's broken) | R1 (changelog), R2 (pricing), R4 (trust strip) | Fix dead links + publish what we ship |
| Wave 2 (enterprise-ready signals) | R3 (security), R6 (case study shell), R8 (footer) | Give enterprise buyers the signals they scan for |
| Wave 3 (SEO + OSS polish) | R5 (compare), R7 (stars widget), R10 (docs CTA) | Harvest search / social proof |
| Deferred | R9 (verticalised solutions) | Post-alpha, once we have a second vertical |

## 8. Appendix — Papermark footer structure, for reference only

Product | Resources | Papermark for | Support | Tools | Data Room | Alternatives
---|---|---|---|---|---|---
Papermark, Pricing, Data Room, VDR Report, Enterprise, Analytics, Watermarking, Screenshot Protection, Password Protection, One-Click NDA, AI Assistant, Notion Sharing, Secure File Sharing, Workflows | About, M&A Hub, Changelog, Privacy Policy, Terms of Service, Security, Subprocessors, Customers, Partners, Launch Week | Startups, Fundraising, Document Tracking, OSS Doc Sharing, Investor Updates, Pitch Deck Sharing | Help Center, Data Room Guide, Deal Room Guide, Create Shareable Link, Link Permissions, Custom Domain, Versions, Analytics | OSS Investors, Investor DB (7k+), Data Room Price Compare, Data Room Examples, Startup Valuation Calc, Burn Rate Calc, Due Diligence Calc | Startup Data Rooms, Investor VDR, M&A VDR | DocSend alt, Dropbox DR alt, Firmex alt, Ansarada alt |

Do NOT clone this table. Use it as the density benchmark for R8.
