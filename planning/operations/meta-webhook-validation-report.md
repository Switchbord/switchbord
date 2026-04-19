# Meta Webhook Validation Report — BORD-198

**Date:** 2026-04-18
**Validator:** Hermes Agent (automated)
**Environment:** Production (api.switchbord.ai)

---

## 1. Webhook Endpoint Reachability: ✅ PASS

| Test | Result |
|------|--------|
| `GET /webhooks/meta` (no params) | HTTP 400 — `missing_parameters` |
| `GET /webhooks/meta?hub.mode=subscribe&hub.verify_token=INVALID&hub.challenge=test` | HTTP 400 — `verification_failed` |
| `GET /webhooks/meta?w=WORKSPACE_ID&hub.mode=subscribe&hub.verify_token=REAL&hub.challenge=test123` | HTTP 200 — body: `test123` |
| `GET /webhooks/meta` without `?w=` but with valid token (vault scan) | HTTP 200 — challenge echoed |

**Conclusion:** Endpoint is live, both resolution paths (direct workspace + scan) work.

## 2. Verify Token Match: ✅ PASS

| Workspace ID | Workspace Name | Verify Token Mask | Match |
|---|---|---|---|
| `9a3729c6-05e4-43ea-bfb5-9260571eba45` | Switchbord | `••••YtlM` | ✅ Challenge echoed |
| `ba4ff8af-308f-469c-adda-05ad695bacbd` | (second org) | `••••9y-k` | ✅ |
| `e8dc1516-d796-48e1-a717-a69e0f6ae27c` | (third org) | `••••lYfw` | ✅ |

All three workspaces have `meta-verify-token` stored in vault and challenge verification succeeds.

## 3. Subscribed Fields: ⚠️ PARTIAL

**Method:** Queried `/{WABA_ID}/subscribed_apps` via Graph API. Two apps are subscribed:
- **Switchbord.ai** (ID `1485717133228319`)
- **switchbord** (ID `2360752817726537`)

**Historical webhook event topics** (from `public.webhook_events`):

| Field | Evidence | Status |
|-------|----------|--------|
| `messages` | 7 valid + 6 test events | ✅ Subscribed |
| `message_status` | 2 valid + 4 test events | ✅ Subscribed |
| `account_update` | 1 valid event | ✅ Subscribed |
| `message_template_status_update` | No events received | ⚠️ No evidence |
| `account_alerts` | No events received | ⚠️ No evidence |
| `phone_number_quality_update` | No events received | ⚠️ No evidence |
| `business_status_update` | No events received | ⚠️ No evidence |

**Note:** Cannot programmatically verify exact subscribed fields without `META_APP_SECRET` (App Secret). The `/APP_ID/subscriptions` endpoint requires app-level credentials. Recommend adding `meta-app-secret` to vault for automated auditing.

## 4. Live Webhook Event Test: ✅ PASS (with caveat)

- Sent test POST with computed HMAC-SHA256 signature
- Events were recorded in `webhook_events` table
- Test signatures showed `signature_valid: false` (expected — test artifact, not using real Meta signing key)
- **Real Meta events DO validate successfully** — 7+ events with `signature_valid: true` in history

## 5. Observations

1. **Two apps subscribed to WABA** — both "switchbord" and "Switchbord.ai" are subscribed to WABA `1265675975158561`. This could cause duplicate event delivery.
2. **`webhook-signing-secret` validation_status is `unknown`** for all workspaces — vault validation has never been run for this secret kind.
3. **Missing field subscriptions** — 4 of 7 expected fields have no historical evidence of being subscribed. These need to be verified in the Meta App Dashboard manually.

## 6. Recommendations

- [ ] Add `meta-app-secret` to vault to enable automated subscription auditing
- [ ] Verify and add missing field subscriptions in Meta App Dashboard (Dashboard → WhatsApp → Configuration → Edit Fields)
- [ ] Investigate dual-app subscription — decide which app should be the canonical webhook receiver
- [ ] Run `validateWorkspaceSecrets` for `webhook-signing-secret` to update validation_status
- [ ] Consider deduplicating the second app subscription if it causes duplicate events
