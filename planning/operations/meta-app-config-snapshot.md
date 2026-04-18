# Meta App Configuration Snapshot — BORD-201

**Date:** 2026-04-18
**App ID:** 1485717133228319
**App Name:** Switchbord.ai
**Issue:** BORD-201 — Alpha HIGH: Fix Facebook App public surface

## Current State (as read from Graph API)

| Field | Current Value | Required Value | Status |
|-------|--------------|----------------|--------|
| `name` | Switchbord.ai | Switchbord.ai | ✅ |
| `link` | `https://www.facebook.com/games/?app_id=1485717133228319` | Should NOT contain `/games/` | ❌ |
| `category` | (not set / Games) | Business | ❌ |
| `app_domains` | (not set) | `["switchbord.ai"]` | ❌ |
| `privacy_policy_url` | (not set) | `https://switchbord.ai/legal/privacy` | ❌ |
| `terms_of_service_url` | (not set) | `https://switchbord.ai/legal/terms` | ❌ |
| `contact_email` | (not set) | `info@switchbord.ai` | ❌ |
| `icon_url` | Default Facebook placeholder | Switchbord logo | ❌ |

## Root Cause

The app was created without specifying a category, so Meta defaulted to "Games". This causes:
1. The public `link` field resolves to `facebook.com/games/?app_id=...`
2. Meta reviewers and automated checks classify the app as a game
3. This blocks the WhatsApp Business API approval process (Meta audit §2 H3)

## Required Manual Changes (Meta App Dashboard)

### Step 1: App Settings → Basic
Navigate to: https://developers.facebook.com/apps/1485717133228319/settings/

- [ ] **Category** → Set to "Business" (or "Business Productivity")
- [ ] **App Domains** → Add `switchbord.ai`
- [ ] **Privacy Policy URL** → `https://switchbord.ai/legal/privacy`
- [ ] **Terms of Service URL** → `https://switchbord.ai/legal/terms`
- [ ] **App Icon** → Upload Switchbord logo (use `apps/web/public/favicon.svg` or `apps/web/public/og-image.png`)
- [ ] **Contact Email** → `info@switchbord.ai`

### Step 2: App Review → Business Use
Navigate to: https://developers.facebook.com/apps/1485717133228319/app-review/

- [ ] Select **"Messaging"** as the primary use case
- [ ] Select related use cases: "Manage conversations", "Send messages"

### Step 3: Verify the fix
Run the verification script:
```bash
node planning/operations/verify-meta-app.mjs
```

Or manually check:
```bash
curl -s "https://graph.facebook.com/v21.0/1485717133228319?fields=id,name,link,category,app_domains,privacy_policy_url,terms_of_service_url,contact_email&access_token=$WHATSAPP_META_ACCESS_TOKEN" | python3 -m json.tool
```

The `link` field should no longer contain `/games/`.

## Pre-requisites (Verified ✅)

- [x] Privacy Policy page is live: https://switchbord.ai/legal/privacy (200 OK)
- [x] Terms of Service page is live: https://switchbord.ai/legal/terms (200 OK)
- [x] Domain `switchbord.ai` resolves and is the production domain
- [x] App exists at Meta: ID 1485717133228319

## Blocker

**Requires Meta App Secret** to update these fields via API. The app secret is not stored in our env files and must be retrieved from the Meta App Dashboard → Settings → Advanced.

If the app secret is available, the following API call can apply all changes at once:
```bash
APP_TOKEN="$(curl -s "https://graph.facebook.com/v21.0/oauth/access_token?client_id=1485717133228319&client_secret=$META_APP_SECRET&grant_type=client_credentials" | python3 -c 'import sys,json; print(json.load(sys.stdin)["access_token"])')"

curl -s -X POST "https://graph.facebook.com/v21.0/1485717133228319?access_token=$APP_TOKEN" \
  -d "category=Business" \
  -d "app_domains=[\"switchbord.ai\"]" \
  -d "privacy_policy_url=https://switchbord.ai/legal/privacy" \
  -d "terms_of_service_url=https://switchbord.ai/legal/terms" \
  -d "contact_email=info@switchbord.ai"
```
