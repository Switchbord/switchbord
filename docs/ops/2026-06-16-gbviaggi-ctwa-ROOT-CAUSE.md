# GB Viaggi CTWA Attribution — ROOT CAUSE CONFIRMED (2026-06-16)

**Status:** Root cause identified with live Graph API data (Switchbord app `2209531039803105`,
system user `122093143761327712`, full scopes incl. `business_management` +
`whatsapp_business_management`).

---

## THE BUG: ad account and WhatsApp number live in TWO DIFFERENT businesses

CTWA `ctwa_clid` attribution only flows when the **ad account + page + WhatsApp number/WABA**
are linked **within the same Business Manager**. GB Viaggi has them split across two BMs:

| Asset | Business Manager | ID |
|---|---|---|
| Ad account `act_474265269673453` ("GB Viaggi") | **BM A** — "GB Viaggi" (verified, 2018) | `108183010071870` |
| Page `810449102484598` ("GB Viaggi") | **BM A** | `108183010071870` |
| WABA `1521005712715549` ("GB Viaggi") + number **`+39 06 8115 0355`** (node `1035860172949802`) — the ad-traffic number | **BM B** — "GB Viaggi" (separate) | `2088406045351784` |
| WABA `1593736748502183` ("Wildix - GB Viaggi") + number `+39 06 8115 0356` (node `1095530023634834`) — a DIFFERENT, owned number | BM A (owned) | `108183010071870` |

- Ads run in **BM A** and target number **`...0355`**.
- Number **`...0355`** is owned by **BM B** and merely **shared into BM A as a "client WABA."**
- Meta opens WhatsApp on the cross-business number but **does not mint/pass `ctwa_clid`
  across the business boundary** → inbound arrives with no `referral` → ~93% unattributed,
  and account insights show **67,385 link_clicks but ~1 `messaging_conversation_started`**
  in 14 days against €17K spend.

Supporting facts:
- WABA `1521005712715549` `owner_business_info` = `2088406045351784` (BM B);
  `on_behalf_of_business_info` = same, type SELF, status APPROVED.
- BM B `marketing_messages_onboarding_status = NOT_STARTED`.
- Number `...0355` itself is healthy: GREEN quality, APPROVED name, LIVE, PIN enabled — the
  number is fine; the **ownership topology** is the problem.
- Switchbord ingestion is NOT at fault — `normalizeWebhookReferral` parses the full CTWA
  referral correctly whenever Meta sends one.

---

## THE FIX (in order of preference)

### Option 1 — Consolidate the WABA into BM A (recommended)
Transfer WABA `1521005712715549` (number `...0355`) so it is **owned by BM A
`108183010071870`** — the same business that owns the ad account + page. This is the
WhatsApp-asset ownership-transfer flow (Business Settings → WhatsApp accounts → request /
transfer ownership; both BM admins must approve). After transfer:
1. Re-confirm number `...0355` is enabled for "Ads that click to WhatsApp" on BM A.
2. Re-verify ad account `474265269673453` + page `810449102484598` + WABA are all linked
   in BM A.
3. Send one live CTWA test click (known-good `WHATSAPP_MESSAGE` ad) and check the inbound
   in Switchbord carries `payload.referral.ctwa_clid`.

Why preferred: keeps the ad account (with its €1.13M history/billing) put, moves the
lighter asset (WABA). `phone_number_id` may change on transfer — update Switchbord's
`channels` row + webhook wiring (the `...0355` node id is currently `1035860172949802`).

### Option 2 — Move ad account + page into BM B
Reverse consolidation. Harder (ad-account history/billing transfer), not recommended.

### Option 3 — Perfect the cross-business CTWA share
Meta does allow an ad account in BM A to use a WABA shared from BM B for CTWA, but it
requires the number to be explicitly enabled for that ad account's CTWA and the businesses
properly linked. This is likely what is **half-configured today** (number is shared as a
client WABA, but attribution still doesn't flow). Fragile; consolidation is more reliable.

---

## SECONDARY FIX (independent of the above): 5 ads have no WHATSAPP_MESSAGE CTA
Still valid from the first handoff. 5 active ads in WHATSAPP-destination ad sets are boosted
organic posts with `call_to_action_type = NONE` — they would not pass `ctwa_clid` even after
the BM consolidation. With the now-available `pages_read_engagement` + `ads_management`,
these CAN be rebuilt programmatically (read source post → new `object_story_spec` creative
with `WHATSAPP_MESSAGE` CTA → swap ad creative → publish PAUSED). Ads:
`120247761099720050`, `120247344636770050`, `120247421888620050`, `120247661372820050`,
`120247645337540050`. Reference good creative: `1339391871472967`.

Also: every CTWA ad set has `smart_pse_enabled = false` — evaluate enabling.

---

## WHO NEEDS TO ACT
The asset transfer (Option 1) requires **admin on BOTH** BM A (`108183010071870`) and BM B
(`2088406045351784`). The Switchbord system user has MANAGE on the WABA and visibility into
both businesses, but ownership transfer is an admin/owner action in the Business Settings UI
(or the owning business initiates a transfer request the receiving business accepts).
"Gianluca Falbo" (`992165586932841`) also has MANAGE on the WABA.

## VERIFY-IT-WORKED CHECK (post-fix)
```
GET /act_474265269673453/insights?date_preset=last_7d&level=account
  &fields=spend,actions
# expect onsite_conversion.messaging_conversation_started_7d to climb from ~1
```
```sql
-- Switchbord prod DB: referral coverage should jump
SELECT (payload ? 'referral') has_ref, count(*) FROM messages
WHERE direction='inbound' AND payload->>'from_user_id' LIKE 'IT.%'
  AND created_at > now() - interval '2 days' GROUP BY 1;
```
