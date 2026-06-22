# Handoff — GB Viaggi CTWA Attribution Fix

**Date:** 2026-06-16
**Prepared by:** Switchbord (automated diagnostic)
**Ad account:** `act_474265269673453` — "GB Viaggi" (EUR, Europe/Rome, ACTIVE, €1.13M lifetime spend)
**Page:** `810449102484598`
**WhatsApp number / channel:** `390681150355` (Switchbord channel id `0738f226-c386-4fda-b39c-d13188310fc8`, provider `meta_whatsapp_cloud`)
**WABA-side scopes needed to finish:** `business_management`, `whatsapp_business_management`, `pages_read_engagement`
(The diagnostic token had only `ads_management` + `ads_read` — enough to find the problem, not to fix the WABA linkage or read page posts.)

---

## TL;DR

Inbound WhatsApp messages that are obviously from GB Viaggi ads (e.g. the icebreaker
"Richiedi un preventivo o parla con un consulente di viaggi.") arrive in Switchbord
with **no Meta ad attribution** (`adContext` empty, no `referral` / `ctwa_clid` on the
message). Switchbord's ingestion is **not** at fault — its webhook parser
(`normalizeWebhookReferral` in `packages/whatsapp/index.ts`) correctly reads the full
CTWA `referral` object when Meta sends one. The problem is **upstream in the Meta ad
account configuration**: Meta is not minting/passing `ctwa_clid` for the bulk of this
traffic.

### Evidence
- **538 inbound messages / 525 distinct conversations / 524 distinct users** opened with
  the exact same icebreaker text in the last ~month (May 13 – Jun 16). Pre-cooked text +
  unique users = ad traffic, not organic.
- Only **2 of 538** of those carried a `referral`; only **16 of 525** conversations have an
  attribution row. Even the **first** inbound message of these conversations lacks a
  referral in **518 of 525 (98.7%)** cases — so this is NOT a first-touch-persistence bug.
- Account-wide last 14 days: **spend €16,930, link_click 67,385, but
  `messaging_conversation_started_7d = 1`** and `messaging_first_reply = 1`. Meta is
  booking this as generic link clicks, not CTWA conversions → no `ctwa_clid` → no referral.
- The 2 that DID attribute resolve cleanly to GB Viaggi CTWA ads (`source_type=ad`,
  `headline="GB Viaggi"`, fb.me / instagram.com source URLs), confirming the source.

---

## Problem 1 — 5 active "WhatsApp" ads are boosted organic posts with NO CTA (fix-ready)

These 5 ads sit in `destination_type=WHATSAPP` ad sets (number `390681150355`) but their
creatives are **boosted organic page posts** (`object_type=PHOTO`/`STATUS`, referencing an
`object_story_id`) with **`call_to_action_type = NONE`**. A boosted organic post opens
WhatsApp via a generic link → Meta logs a `link_click`, attaches no `ctwa_clid`, and the
inbound reply has no referral. Creatives are immutable, so you **cannot** add a CTA in
place — each needs a **new CTWA creative** swapped in.

| Ad ID | Ad name (short) | Ad set | Current CTA | Backing post |
|---|---|---|---|---|
| `120247761099720050` | baia del sole 6 notti giugno | villaggi whatsapp last second giugno | NONE | `810449102484598_1424116439742039` |
| `120247344636770050` | fruit 20% giugno | villaggi whatsapp last second giugno | NONE | `810449102484598_1420090020144681` |
| `120247421888620050` | riva del sol last second | villaggi whatsapp costa ripa | NONE | `810449102484598_1420658220087861` |
| `120247661372820050` | Secret offer barone di mare | villaggi whatsapp nuovo numero | NONE | `810449102484598_1423269306493419` |
| `120247645337540050` | agosclub e best | villaggi whatsapp nuovo numero last sec | NONE | `810449102484598_1422629036557446` |

**Known-good reference** (mirror this): ad `120247247384190050` ("costa ripa giugno"),
creative `1339391871472967` —
- `object_type=SHARE`, `call_to_action_type=WHATSAPP_MESSAGE`
- `url_tags = utm_source=facebook&utm_medium=paid&utm_campaign={{campaign.name}}&utm_content={{ad.name}}`
- `contextual_multi_ads.enroll_status = OPT_IN`
- name pattern `api.whatsapp.com …`

### Fix per ad (Ads Manager UI is fastest given page access; API spec below for automation)
For each of the 5:
1. Duplicate the ad (or create a new ad in the same ad set).
2. Use the **same image and primary text** from the original organic post.
3. Set the call-to-action to **"Send WhatsApp message" (WHATSAPP_MESSAGE)** to number
   `390681150355`, page `810449102484598`.
4. Add URL tags: `utm_source=facebook&utm_medium=paid&utm_campaign={{campaign.name}}&utm_content={{ad.name}}`.
5. Publish **PAUSED**, eyeball in Ads Manager, then flip the new ad ON and pause the old one
   (don't run both — avoids double-spend on the same creative).

### API shape (if rebuilding programmatically with a page-enabled token)
```
POST act_474265269673453/adcreatives
{
  "name": "ctwa-<slug>-2026-06",
  "object_story_spec": {
    "page_id": "810449102484598",
    "link_data": {
      "message": "<original post copy>",
      "image_hash": "<hash of original image>",
      "link": "https://api.whatsapp.com/send?phone=390681150355",
      "call_to_action": { "type": "WHATSAPP_MESSAGE",
                          "value": { "app_destination": "WHATSAPP" } }
    }
  },
  "url_tags": "utm_source=facebook&utm_medium=paid&utm_campaign={{campaign.name}}&utm_content={{ad.name}}",
  "contextual_multi_ads": { "enroll_status": "OPT_IN" }
}
POST act_474265269673453/ads { "name": "...", "adset_id": "<same adset>",
  "creative": {"creative_id": "<new id>"}, "status": "PAUSED" }
# then PAUSE the old ad id once verified.
```
Image hashes/copy must come from the source posts — the diagnostic token couldn't read
`810449102484598_*` posts (needs `pages_read_engagement`).

**These 5 were left ACTIVE and untouched** — pausing them would have cut live (if
untracked) lead-gen on an unanswered decision. Decide whether to pause-on-replace or
straight pause.

---

## Problem 2 — ROOT CAUSE: 67K clicks but ~1 messaging conversion (WABA/attribution linkage)

Even the 13 ads that DO have `WHATSAPP_MESSAGE` CTA are being booked as `link_click`, not
`messaging_conversation_started`. That points at the **CTWA conversion / WABA attribution
linkage**, which is the bigger lever. Check, in order:

1. **WhatsApp Manager → number `390681150355` → "Ads that click to WhatsApp"**
   - Confirm the number is enabled for CTWA ads and that **attribution / conversion
     reporting is ON** for this number.
   - Confirm the WABA is connected to ad account `act_474265269673453` AND to page
     `810449102484598`.

2. **Business Settings → Accounts → WhatsApp accounts → (GB Viaggi WABA)**
   - Verify the ad account `474265269673453` is an assigned partner/asset with access.
   - Verify the page `810449102484598` is linked to the same WABA.
   - A WABA↔ad-account↔page triangle that isn't fully linked is the classic cause of
     "clicks but no messaging conversions / no ctwa_clid".

3. **Smart PSE / smart click-id is OFF.** Every active ad set shows
   `promoted_object.smart_pse_enabled = false`. Enabling the smarter Page-Scoped→WhatsApp
   attribution path improves `ctwa_clid` delivery. Evaluate enabling it on the CTWA
   engagement ad sets.

4. **Events / dataset:** confirm a Conversions API / dataset is associated for messaging
   events if you want the conversion to register as a tracked outcome (not just traffic).

5. **Objective sanity:** the CTWA campaigns are `OUTCOME_ENGAGEMENT` with
   `optimization_goal=CONVERSATIONS` — correct. Don't change these; the gap is linkage +
   creative CTA, not objective.

### What "fixed" looks like
After the linkage + creative fixes, new inbound CTWA messages should arrive with a
populated `messages[].referral` (`source_type=ad`, `ctwa_clid`, `source_id`, `source_url`,
`headline`), Switchbord's `conversation_attributions` rows will populate, the inbox
`adContext` orange card will render, and Meta's account insights will start reporting
`messaging_conversation_started` instead of only `link_click`.

---

## Problem 3 — Switchbord-side fallback (optional, parallel track)

~93% of Meta-surface inbound (`from_user_id` prefix `IT.`) arrives without a `ctwa_clid`.
Even after the Meta fixes, historical + edge traffic will lack it. Recommend a **heuristic
fallback attribution** in Switchbord:
- Signal A: inbound `payload.from_user_id` starts with `IT.` (Meta-graph contact).
- Signal B: first inbound body matches a known ad icebreaker (e.g. the exact
  "Richiedi un preventivo o parla con un consulente di viaggi." string, per channel).
- Action: write a low-confidence `conversation_attributions` row
  (`source_type='meta_inferred'`, provider `meta_whatsapp_cloud`, channel-scoped) so these
  conversations at least roll up under "Meta / GB Viaggi CTWA" in Insights, flagged as
  inferred vs. `ctwa_clid`-confirmed.
- This is additive and reversible; it does not block the real Meta-side fix.

---

## Quick reference — verification queries (prod DB)
Source `SUPABASE_DB_URL` from `apps/api/.env.prod.real`. Note `text` is a JSON object:
use `payload->'text'->>'body'`, not `payload->>'text'`.

```sql
-- coverage of a known ad icebreaker
SELECT (payload ? 'referral') AS has_ref, count(*)
FROM messages
WHERE direction='inbound'
  AND payload->'text'->>'body'='Richiedi un preventivo o parla con un consulente di viaggi.'
GROUP BY 1;

-- Meta-surface inbound without referral (the gap), last 14d
SELECT count(*) FILTER (WHERE payload ? 'referral') AS with_ref,
       count(*) FILTER (WHERE NOT (payload ? 'referral')) AS without_ref
FROM messages
WHERE direction='inbound'
  AND payload->>'from_user_id' LIKE 'IT.%'
  AND created_at > now() - interval '14 days';
```
