# Meta / Facebook / WhatsApp Configuration Surface Audit — Switchbord

Date: 2026-04-17
Auditor: Hermes subagent (read-only)
Graph API version: v25.0
Scope: Inventory and risk assessment of the Meta-side configuration for the
Switchbord WhatsApp Business infrastructure. No mutations were performed —
all HTTP calls were GET only. Token NOT logged, only redacted fingerprint
shown.

## 0. Identity recap

| Item                   | Value                                            |
|------------------------|--------------------------------------------------|
| FB user                | 10100970087538740                                |
| System user (name)     | switchboard (id 61570711705690)                  |
| Meta App ID            | 1485717133228319 ("Switchbord.ai")               |
| WABA ID                | 1265675975158561 ("Switchbord")                  |
| Access token (in env)  | EAAV...ZDZD  (length 195, type SYSTEM_USER)      |
| Env file               | /root/switchbord/.env.local                      |

---

## 1. Token status  (GET /debug_token)

    is_valid            : true
    type                : SYSTEM_USER
    application         : Switchbord.ai   (app_id 1485717133228319)
    issued_at           : 1776350219  (2026-04-16 UTC)
    expires_at          : 0           (never — permanent system user token)
    data_access_expires_at : 0        (no 90-day re-consent cliff)
    scopes (31):
      read_insights, publish_video, catalog_management,
      threads_business_basic, pages_show_list, ads_management, ads_read,
      business_management, pages_messaging, instagram_basic,
      instagram_manage_comments, instagram_manage_insights,
      instagram_content_publish, leads_retrieval,
      whatsapp_business_management, instagram_manage_messages,
      pages_read_engagement, pages_manage_metadata,
      pages_read_user_content, pages_manage_ads, pages_manage_posts,
      pages_manage_engagement, whatsapp_business_messaging,
      instagram_shopping_tag_products, instagram_branded_content_brand,
      instagram_branded_content_ads_brand, manage_app_solution,
      pages_utility_messaging, paid_marketing_messages,
      whatsapp_business_manage_events, public_profile

### Findings / Risks
- Token is a non-expiring system user token issued from the right app. Good.
- Scope surface is very wide. For a WhatsApp-only MVP we only need
  `whatsapp_business_management` and `whatsapp_business_messaging`
  (+ optionally `business_management`, `whatsapp_business_manage_events`,
  `pages_show_list`). 26 of 31 scopes are unused by current code paths and
  represent lateral blast radius if the token leaks.
- `manage_app_solution`, `paid_marketing_messages`, `ads_management`,
  `pages_manage_ads`, `catalog_management`, `leads_retrieval` are sensitive
  and should NOT be on a daily-driver messaging token.
- No token-rotation metadata surfaced (system user tokens have to be
  manually rotated in Business Manager → System Users → Generate New Token).
  Rotation cadence is not documented anywhere in-repo.

---

## 2. App details  (GET /{APP_ID})

    id    : 1485717133228319
    name  : Switchbord.ai
    link  : https://www.facebook.com/games/?app_id=1485717133228319

Fields `category`, `app_domains`, `namespace`, `privacy_policy_url`,
`terms_of_service_url` returned empty / not exposed to a system user token
(require app-secret-proof or the app-token).

### Findings / Risks
- The `link` resolves to the Facebook **Games** canvas URL. This is Meta's
  default fallback when no site URL / category is set on the app. To outside
  observers the app looks like a game, not a business messaging app. This
  has previously been implicated in `name_status: DECLINED` (see §4) and in
  app-review friction.  **HIGH**.
- Because the audit token lacks app-secret-proof we cannot remotely verify
  `privacy_policy_url`, `terms_of_service_url`, `app_domains`, `category`,
  `icon_url`, `business_use_case`. These need to be cross-checked in the
  App Dashboard UI.

---

## 3. WABA details  (GET /{WABA_ID})

    id                          : 1265675975158561
    name                        : Switchbord
    currency                    : EUR
    timezone_id                 : 12
    message_template_namespace  : 28e6cb4d_25ad_4f69_b653_bd66bbea55b4
    account_review_status       : APPROVED
    business_verification_status: verified
    ownership_type              : SELF

    on_behalf_of_business_info  : gated (requires BSP app)  ✗
    owner_business_info         : gated (requires BSP app)  ✗

### Findings / Risks
- WABA is **verified and approved** — strongest trust level available for a
  self-owned (non-BSP) account. Good.
- `message_template_namespace` captured and should be the value passed to
  any MM-Lite / template send via the cloud API. Currently not referenced
  in repo env — verify.
- `on_behalf_of_business_info` is gated because the switchbord app is not a
  registered Business Solution Provider. That's OK for self-use but blocks
  any future multi-tenant resale model. **MEDIUM**.

---

## 4. Phone numbers  (GET /{WABA_ID}/phone_numbers)

One number registered:

    id                        : 1111425798714508
    display_phone_number      : +39 06 8115 0354
    verified_name             : Switchbord
    quality_rating            : GREEN
    code_verification_status  : VERIFIED
    name_status               : DECLINED   ⚠
    new_name_status           : NONE
    messaging_limit_tier      : (not returned — implies TIER_1K or unset)
    platform_type             : CLOUD_API
    throughput.level          : STANDARD
    status                    : CONNECTED
    is_official_business_account : false
    account_mode              : LIVE
    is_pin_enabled            : true
    search_visibility         : NON_VISIBLE

### WhatsApp business profile (GET /{PHONE_ID}/whatsapp_business_profile)

    about              : "Hey there! I am using WhatsApp."  ⚠ default
    description        : The open-source WhatsApp AI platform.
    email              : info@switchbord.ai
    websites           : https://switchbord.ai/, https://docs.switchbord.ai/
    vertical           : PROF_SERVICES
    profile_picture_url: (set — Switchbord logo)

### Findings / Risks
- `name_status = DECLINED` is a **BLOCKER** for any future rebranding and
  may be the reason `is_official_business_account` is false and
  `search_visibility = NON_VISIBLE`. The display name "Switchbord" was
  rejected by Meta review. Requires resubmission with proof (trademark,
  clear business evidence, matching legal name on the Meta Business).
- `about` field is still the WhatsApp factory default
  *"Hey there! I am using WhatsApp."* — looks unprofessional to the first
  message a customer sees in chat info. Easy one-line fix. **HIGH**.
- `messaging_limit_tier` not surfaced by the API in this response,
  strongly indicating the number is still in the default 250/24h
  un-tiered starter state or TIER_1K. No throughput escalation yet.
  **MEDIUM** for outbound scale.
- `throughput.level = STANDARD` (not HIGH). Fine for MVP; 80 msgs/sec cap.
- `is_pin_enabled = true` — 2FA PIN is set. Good.
- No secondary / sandbox number. Single point of failure: if quality
  drops to RED the whole platform halts. **MEDIUM**.

---

## 5. Message templates  (GET /{WABA_ID}/message_templates)

Total templates: **1**

| Name        | Lang   | Category | Status   | Quality | Rejected reason |
|-------------|--------|----------|----------|---------|-----------------|
| hello_world | en_US  | UTILITY  | APPROVED | UNKNOWN | NONE            |

Components: HEADER(text "Hello World") + BODY (Meta sample copy) + FOOTER.
No variables / placeholders — pure static sample.

### Findings / Risks
- **BLOCKER for alpha.** Only the canned Meta "hello_world" sample exists.
  Switchbord will need at minimum:
  - AUTHENTICATION: OTP / login code template (1+ language)
  - UTILITY: account notification, appointment confirmation, shipping
    update, receipt, password-reset
  - MARKETING: opt-in confirmation, promo, re-engagement (24h window break)
  - SERVICE/opt-in management: opt-in capture, opt-out confirm
- No multilingual coverage. The phone is an Italian number
  (+39), yet only `en_US` exists. Expected at least `it` for the local
  market. **HIGH**.
- No templates exercise dynamic `{{1}}`-style variables → product flows
  that inject user data are currently impossible. **BLOCKER**.
- `quality_score = UNKNOWN` (no volume yet) — not itself a risk.

---

## 6. Flows  (GET /{WABA_ID}/flows)

One flow exists:

    id                 : 2210459123044617
    name               : Anagrafica Live
    status             : DRAFT        ⚠
    categories         : [CUSTOMER_SUPPORT]
    validation_errors  : []
    application        : (not returned)

### Findings / Risks
- Flow is `DRAFT`, not `PUBLISHED`. Cannot be sent in production messages.
  Needs review + publish. **HIGH** if product depends on it, **LOW**
  otherwise.
- No flow for onboarding, consent capture, lead qualification, appointment
  booking — typical SaaS flows are missing. **MEDIUM**.
- No `validation_errors` is the one good signal — the JSON compiles.

---

## 7. Subscribed apps on WABA  (GET /{WABA_ID}/subscribed_apps)

    [
      {
        whatsapp_business_api_data: {
          id:   1485717133228319,
          name: Switchbord.ai,
          link: https://www.facebook.com/games/?app_id=1485717133228319
        }
      }
    ]
    override_callback_uri: (not returned / empty)

### Findings / Risks
- **Exactly one app** is subscribed to this WABA — the Switchbord.ai app.
  Good: no stale/dev apps are siphoning webhook events.
- `override_callback_uri` is empty, so webhooks flow to the default
  callback URL configured in the App Dashboard → WhatsApp → Configuration
  screen (not visible to system-user tokens; verify in UI).
- Because only one app is subscribed, rotating the webhook endpoint
  requires updating the single app config — no fan-out to worry about.

---

## 8. App-level webhook subscriptions  (GET /{APP_ID}/subscriptions)

    {"error":{"message":"(#190) Application Secret required for this endpoint",
              "type":"OAuthException","code":190}}

This endpoint requires an app access token (appid|appsecret) or
appsecret_proof, neither of which are available to a system user token.

### Findings / Risks
- Cannot remotely enumerate which webhook fields (messages, message_status,
  account_update, message_template_status_update, flows, etc.) are
  subscribed without the app secret. **Action**: verify in App Dashboard
  UI that at least these whatsapp_business_account fields are subscribed:
      messages, message_status, message_template_status_update,
      account_alerts, account_update, phone_number_quality_update,
      business_status_update
- Confirm callback URL points at the Switchbord production webhook
  handler, not a dev tunnel, and that the `verify_token` matches
  `WHATSAPP_WEBHOOK_VERIFY_TOKEN` (or equivalent) in `.env.local`.

---

## 9. Assigned system users on WABA  (GET /{WABA_ID}/assigned_users)

    {"error":{"message":"(#100) The parameter business is required.",
              "type":"OAuthException","code":100}}

And  GET /{SYSTEM_USER_ID}/assigned_whatsapp_business_accounts  →
`(#200) Missing Permissions`.

### Findings / Risks
- Cross-listing assigned users requires a Business ID and
  `business_management` on a user-context token (the system-user token
  cannot enumerate its own business). This is normal Meta behavior.
- Action: in Business Manager → Users → System Users → `switchboard`,
  confirm it has **Full Control** on the WABA and the Phone Number. If
  only "Tasks" are assigned, template sending still works but phone-
  management endpoints (register, deregister, update profile) will 403.
  **MEDIUM**.
- Only one system user should be assigned; confirm no leftover dev
  system users (e.g. a personal test user) still have WABA access.

---

## 10. Insights / analytics (last 7 days)

`GET /{WABA_ID}/conversation_analytics?granularity=DAILY` →
**empty data**  (`{"data": []}`). No paid conversations were initiated in
the last 7 days (matches "mostly dev traffic" expectation).

`GET /{WABA_ID}/pricing_analytics?granularity=DAILY` (30-day window):

    data_points: [
      { start: 1776117600, end: 1776204000, volume: 1, cost: 0.0248 (EUR) }
    ]

Exactly **1 billable conversation in the last 30 days**, 2.48 €¢ total
spend. All other days zero.

### Findings / Risks
- Effectively no production traffic yet → no customer-facing conversation
  cost/quality signal. Not a risk by itself, but it means template quality
  scores and messaging-tier upgrades will take weeks to accumulate once
  alpha customers come on.
- Because volume is near-zero, `quality_rating = GREEN` is essentially a
  default, not a proof. Expect a dip on first real burst; protect with
  template-pacing logic server-side.

---

## 11. Template-category coverage vs. a typical SaaS baseline

| Category / need                        | Present? | Notes                              |
|----------------------------------------|----------|------------------------------------|
| AUTHENTICATION — OTP / login code      | ❌       | MUST-HAVE for any signup flow      |
| UTILITY — account/txn notification     | ❌       | (hello_world is decorative only)   |
| UTILITY — receipt / order / delivery   | ❌       | Needed if doing commerce           |
| UTILITY — appointment reminder         | ❌       | Needed for scheduling use-case     |
| MARKETING — promo / broadcast          | ❌       | Needed for re-engagement > 24h     |
| MARKETING — re-engagement / winback    | ❌       | —                                  |
| Opt-in capture / confirmation          | ❌       | Compliance (GDPR + Meta policy)    |
| Opt-out acknowledgement                | ❌       | Compliance                         |
| Multi-language (it, en at minimum)     | ❌       | Italian number, zero `it` tpls     |
| Templates using {{variables}}          | ❌       | No dynamic templates authored yet  |
| Flow-embedded template (FLOW button)   | ❌       | Anagrafica Live flow not linked    |
| Quick-reply / CTA button templates     | ❌       | —                                  |

Net: the template catalog is essentially **empty** relative to what an
alpha launch requires. Every outbound-first customer journey will hit
"no approved template" within minutes.

---

## Prioritized Meta-side action items

BLOCKER (must land before alpha gate)
- **B1** — Author + submit the minimum template set: one AUTHENTICATION
  (OTP), one UTILITY (generic notification with 2 variables), one
  MARKETING (opt-in / re-engagement) in **both en and it**. Target
  milestone: `alpha.messaging.foundations`.
- **B2** — Resolve `name_status = DECLINED` on +39 06 8115 0354 (resubmit
  verified display name with trademark/business registration evidence, or
  change requested display name to one Meta will approve). Without this,
  `is_official_business_account` stays false and the "green checkmark"
  path is closed. Milestone: `alpha.brand.identity`.
- **B3** — Validate webhook subscription in the App Dashboard (endpoint
  reachable, verify token matches, subscribed fields include `messages`,
  `message_status`, `message_template_status_update`, `account_alerts`,
  `phone_number_quality_update`). Cannot be done via API with current
  token. Milestone: `alpha.ops.observability`.

HIGH
- **H1** — Scope-minimize the system-user token. Regenerate with only
  `whatsapp_business_management`, `whatsapp_business_messaging`,
  `business_management`, `whatsapp_business_manage_events`. Drop ads_*,
  pages_*, instagram_*, catalog_management, paid_marketing_messages,
  manage_app_solution. Milestone: `alpha.security.hardening`.
- **H2** — Replace the default "Hey there! I am using WhatsApp." `about`
  text with an on-brand one-liner via
  `POST /{PHONE_ID}/whatsapp_business_profile`. Not done in this read-only
  audit. Milestone: `alpha.brand.identity`.
- **H3** — Fix the app's public surface: set App Dashboard → App Details
  category (Business), App Domains, Privacy Policy URL, Terms URL, so the
  `link` field stops resolving to `/games/?app_id=…`. Milestone:
  `alpha.compliance.legal`.
- **H4** — Author Italian-language variants of every English template
  (phone is +39, primary market is IT). Milestone:
  `alpha.messaging.foundations`.

MEDIUM
- **M1** — Publish the `Anagrafica Live` flow (currently DRAFT) or mark
  it deprecated + remove. Milestone: `alpha.flows.v1`.
- **M2** — Add a secondary/backup phone number (test-tier) so a quality
  drop on the production line doesn't brick the whole platform.
  Milestone: `alpha.reliability.backups`.
- **M3** — Plan the path to BSP status (or at least document that
  multi-tenant is NOT available until then, because
  `on_behalf_of_business_info` is gated). Milestone: `beta.multitenancy`.
- **M4** — Verify in Business Manager that the `switchboard` system user
  has Full Control (not just Tasks) on both the WABA and the phone
  number asset. Milestone: `alpha.ops.access`.
- **M5** — Document token-rotation SOP (cadence, owner, rollback) —
  system-user tokens never expire on the server side but can be revoked
  manually; we need a runbook. Milestone: `alpha.ops.runbooks`.

LOW
- **L1** — Consider enabling `search_visibility = VISIBLE` once the
  `name_status` DECLINED is cleared (§B2). Milestone: `beta.discovery`.
- **L2** — Once real traffic flows, re-pull `conversation_analytics` and
  `template_analytics` weekly; currently both are empty and provide no
  signal. Milestone: `alpha.ops.observability`.
- **L3** — Request throughput upgrade from STANDARD → HIGH after sustained
  80msg/s ceiling pressure (not urgent; no volume yet). Milestone:
  `beta.scale`.

---

## Raw artifacts

Stored in /tmp/meta_audit/ (on this sandbox; ephemeral):

    01_debug_token.json       10b_analytics.json
    02_app.json               10c_analytics.json
    03_waba.json (gated)      10d_pricing.json
    03b_waba.json             10d_pricing_30d.json
    04_phone_numbers.json     10e_analytics_dim.json
    04b_phone_detail.json     11_template_analytics.json (gated)
    04c_profile.json          12_system_user.json
    05_templates.json         12b_sysuser_wabas.json (#200)
    06_flows.json
    07_subscribed_apps.json
    07b_subscribed_apps.json
    08_app_subscriptions.json (#190 – needs app secret)
    09_assigned_users.json    (#100 – needs business id)

Token never written to disk. Fingerprint captured: EAAV...ZDZD (len 195).
