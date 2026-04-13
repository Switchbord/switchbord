# Meta WhatsApp Cloud API — Complete Reference

> **API Version:** Runtime-configurable (default currently `v23.0`, set via `WHATSAPP_META_API_VERSION`)
> **Base URL:** `https://graph.facebook.com/{WHATSAPP_META_API_VERSION}`
> **Last updated:** 2026-04

---

## Table of Contents

1. [Account Setup](#1-account-setup)
2. [Phone Number Registration — Italy +39](#2-phone-number-registration--italy-39)
3. [Business Verification in Italy](#3-business-verification-in-italy)
4. [Message Types — Full JSON Examples](#4-message-types--full-json-examples)
5. [Webhook Setup](#5-webhook-setup)
6. [Inbound Webhook Format — All Message Types](#6-inbound-webhook-format--all-message-types)
7. [Delivery Status Events](#7-delivery-status-events)
8. [Template Management](#8-template-management)
9. [24-Hour Conversation Window](#9-24-hour-conversation-window)
10. [Messaging Limits and Tiers](#10-messaging-limits-and-tiers)
11. [Rate Limits](#11-rate-limits)
12. [Quality Rating and Tier Demotion](#12-quality-rating-and-tier-demotion)
13. [Media Upload and Size Limits](#13-media-upload-and-size-limits)
14. [Mark as Read](#14-mark-as-read)
15. [Error Codes Reference](#15-error-codes-reference)
16. [API Version Pinning](#16-api-version-pinning)

---

## 1. Account Setup

### 1.1 Meta Business Account (MBA)

A Meta Business Account (MBA) — also called a Business Manager — is the root entity that owns all WhatsApp Business Accounts (WABAs).

**Steps:**

1. Go to [business.facebook.com](https://business.facebook.com) and click **Create Account**.
2. Enter your legal business name, your name, and your business email.
3. Complete business verification (see §3).
4. Enable **Two-Factor Authentication** on the account.

> **Tip:** Use a company email address, not a personal Gmail. Meta associates the MBA with the email domain for verification purposes.

### 1.2 WABA Creation (WhatsApp Business Account)

A WABA is the container for WhatsApp phone numbers, templates, and message ledgers. One MBA can hold multiple WABAs.

**Via Meta Business Suite:**

1. In Business Manager, go to **WhatsApp Accounts** → **Add**.
2. Accept the WhatsApp Business API Terms of Service.
3. Name your WABA (e.g., `Acme Italia WABA`).
4. Select the time zone (for Italy: `Europe/Rome`).
5. Note the **WABA ID** (you will need this for `channels.waba_id` in the platform).

**Via Embedded Signup (recommended for SaaS platforms):**

Use the Embedded Signup flow to allow the business owner to connect their own WABA directly inside your platform. This generates an access token scoped to that WABA. See the [Meta Embedded Signup docs](https://developers.facebook.com/docs/whatsapp/embedded-signup).

### 1.3 App Setup (Meta Developer App)

The Meta App is the OAuth application that holds the API credentials.

1. Go to [developers.facebook.com](https://developers.facebook.com) → **My Apps** → **Create App**.
2. Select **Business** as the app type.
3. Add the **WhatsApp** product to the app.
4. Under **WhatsApp → API Setup**, you will see your test phone number, access token, and WABA ID.
5. For production, generate a **permanent System User token** (see §1.4).

### 1.4 System User Token Generation

Temporary tokens expire after 24 hours. Production systems require a System User token.

**Steps:**

1. In Meta Business Manager, go to **System Users** under **Business Settings**.
2. Click **Add** → name the system user (e.g., `whatsapp-api-prod`).
3. Assign the role **Admin** (required for template management and phone registration).
4. Under **Add Assets**, add your WABA and grant **Full Control**.
5. Click **Generate New Token**.
6. Select your app, then check these permissions:
   - `whatsapp_business_messaging`
   - `whatsapp_business_management`
   - `business_management`
7. Set expiration to **Never** (or 60/90 days for rotation policy).
8. Copy the token — it will not be shown again.
9. Store it in the platform via **Settings → Provider → Provider secrets** in the workspace UI (stored in Supabase Vault). The `WHATSAPP_META_ACCESS_TOKEN` environment variable is supported as a fallback.

> **Security:** System User tokens are server-side secrets only. Never embed them in frontend code or expose them in client responses.

---

## 2. Phone Number Registration — Italy +39

### 2.1 Number Requirements

| Requirement | Detail |
|---|---|
| Format | E.164: `+39XXXXXXXXXX` |
| Types allowed | Mobile (cellular), landline with SMS capability, VoIP (some) |
| Types NOT allowed | Toll-free numbers already registered with WhatsApp consumer app |
| Previous WhatsApp usage | Must not be an active WhatsApp account; delete existing account at [wa.me/delete](https://wa.me/delete) first |
| SMS or call capability | Required — Meta will send OTP via SMS or voice call |

**Italy-specific notes:**

- Italian mobile numbers have the format `+393XXXXXXXXX` (10 digits after `+39`).
- Italian landlines: `+390X XXXXXXXX` — not recommended for high-volume; use mobile or VoIP.
- Virtual Italian numbers from providers like **Vonage**, **Twilio**, or **WINDTRE Business** work well.

### 2.2 Adding the Number to WABA

```
POST /v23.0/{WABA_ID}/phone_numbers

{
  "cc": "39",
  "phone_number": "3XXXXXXXXX",
  "verified_name": "Acme Italia",
  "cert": "<base64-encoded-certificate>"
}
```

> For cloud API, the `cert` field is optional; the OTP flow handles verification.

### 2.3 OTP Verification Flow

```
# Step 1 — Request OTP
POST /v23.0/{PHONE_NUMBER_ID}/request_code

{
  "code_method": "SMS",   // or "VOICE"
  "language": "it"
}

# Step 2 — Verify OTP
POST /v23.0/{PHONE_NUMBER_ID}/verify_code

{
  "code": "123456"
}
```

**On success:** the phone number status changes to `CONNECTED`.

### 2.4 Set Two-Step Verification PIN

```
POST /v23.0/{PHONE_NUMBER_ID}/

{
  "pin": "123456"
}
```

Store this PIN securely. It is required for number migration or port operations.

---

## 3. Business Verification in Italy

Meta requires business verification before you can move past the sandbox tier.

### 3.1 Documents Required (Italy)

| Document | Description |
|---|---|
| **Visura camerale** | Business registry extract from CCIAA (Camera di Commercio). Must be dated within 6 months. Download from [telemaco.infocamere.it](https://telemaco.infocamere.it) or [impresainungiorno.gov.it](https://impresainungiorno.gov.it). |
| **Partita IVA** | Your Italian VAT number. Must match the name on the MBA. |
| **Documento d'identità del legale rappresentante** | ID document (carta d'identità or passaporto) of the legal representative. |
| **Utility bill or lease** (optional) | May be requested if address verification is triggered. |

### 3.2 Verification Steps

1. In Business Manager → **Business Settings** → **Business Info** → **Start Verification**.
2. Select **Italy** as the country.
3. Upload the **visura camerale** as the primary document.
4. Enter your **Partita IVA** in the tax ID field.
5. Enter the legal representative's details exactly as they appear on the ID document.
6. Submit — review typically takes 1–5 business days for Italian entities.

### 3.3 Verification Levels and What They Unlock

| Level | Meaning | Sends/day |
|---|---|---|
| Not verified | Sandbox only | 250 (to verified numbers only) |
| Verified (Tier 1) | Live, restricted volume | 1,000 unique conversations/day |
| Verified (Tier 2) | Standard operations | 10,000 unique conversations/day |
| Verified (Tier 3) | High volume | 100,000 unique conversations/day |
| Verified (Tier 4+) | Enterprise | Unlimited |

Tier upgrades happen automatically based on message quality and volume within 30 days of hitting 80% of the current tier.

---

## 4. Message Types — Full JSON Examples

All outbound messages use:

```
POST /v23.0/{PHONE_NUMBER_ID}/messages
Authorization: Bearer {WHATSAPP_META_ACCESS_TOKEN}
Content-Type: application/json
```

### 4.1 Text Message

```json
{
  "messaging_product": "whatsapp",
  "recipient_type": "individual",
  "to": "+393XXXXXXXXX",
  "type": "text",
  "text": {
    "preview_url": true,
    "body": "Ciao Mario! Il tuo ordine #1234 è stato spedito. Traccia qui: https://example.com/track/1234"
  }
}
```

### 4.2 Template Message (with components and variables)

```json
{
  "messaging_product": "whatsapp",
  "to": "+393XXXXXXXXX",
  "type": "template",
  "template": {
    "name": "order_shipped_it",
    "language": {
      "code": "it"
    },
    "components": [
      {
        "type": "header",
        "parameters": [
          {
            "type": "image",
            "image": {
              "link": "https://cdn.example.com/shipping-banner.jpg"
            }
          }
        ]
      },
      {
        "type": "body",
        "parameters": [
          { "type": "text", "text": "Mario" },
          { "type": "text", "text": "#1234" },
          { "type": "text", "text": "GLS Express" }
        ]
      },
      {
        "type": "button",
        "sub_type": "url",
        "index": "0",
        "parameters": [
          { "type": "text", "text": "ABC123456IT" }
        ]
      }
    ]
  }
}
```

### 4.3 Interactive — Buttons (Reply Buttons)

Up to 3 buttons. Used within a 24-hour service window.

```json
{
  "messaging_product": "whatsapp",
  "to": "+393XXXXXXXXX",
  "type": "interactive",
  "interactive": {
    "type": "button",
    "header": {
      "type": "text",
      "text": "Assistenza Ordine"
    },
    "body": {
      "text": "Come possiamo aiutarti con il tuo ordine #1234?"
    },
    "footer": {
      "text": "Risposta entro 1 ora"
    },
    "action": {
      "buttons": [
        {
          "type": "reply",
          "reply": {
            "id": "track_order",
            "title": "Traccia ordine"
          }
        },
        {
          "type": "reply",
          "reply": {
            "id": "cancel_order",
            "title": "Cancella ordine"
          }
        },
        {
          "type": "reply",
          "reply": {
            "id": "contact_agent",
            "title": "Parla con un agente"
          }
        }
      ]
    }
  }
}
```

### 4.4 Interactive — List Message

Up to 10 sections, 10 rows per section. Max 5 sections total.

```json
{
  "messaging_product": "whatsapp",
  "to": "+393XXXXXXXXX",
  "type": "interactive",
  "interactive": {
    "type": "list",
    "header": {
      "type": "text",
      "text": "Scegli un argomento"
    },
    "body": {
      "text": "Seleziona l'area di supporto che ti interessa:"
    },
    "footer": {
      "text": "Supporto disponibile Lun-Ven 9-18"
    },
    "action": {
      "button": "Mostra opzioni",
      "sections": [
        {
          "title": "Ordini",
          "rows": [
            { "id": "order_status", "title": "Stato ordine", "description": "Verifica dove si trova il tuo pacco" },
            { "id": "return_request", "title": "Reso / rimborso", "description": "Avvia una pratica di reso" }
          ]
        },
        {
          "title": "Account",
          "rows": [
            { "id": "account_help", "title": "Aiuto account", "description": "Accesso, password, dati personali" }
          ]
        }
      ]
    }
  }
}
```

### 4.5 Interactive — CTA URL Button

```json
{
  "messaging_product": "whatsapp",
  "to": "+393XXXXXXXXX",
  "type": "interactive",
  "interactive": {
    "type": "cta_url",
    "body": {
      "text": "Completa il tuo acquisto prima che il carrello scada!"
    },
    "action": {
      "name": "cta_url",
      "parameters": {
        "display_text": "Vai al carrello",
        "url": "https://shop.example.com/cart/recover?token=abc123"
      }
    }
  }
}
```

### 4.6 Image Message

```json
{
  "messaging_product": "whatsapp",
  "to": "+393XXXXXXXXX",
  "type": "image",
  "image": {
    "link": "https://cdn.example.com/product-123.jpg",
    "caption": "Il tuo nuovo prodotto preferito — disponibile ora!"
  }
}
```

Or using a previously uploaded Media ID:

```json
{
  "image": {
    "id": "1234567890123456",
    "caption": "Descrizione immagine"
  }
}
```

### 4.7 Video Message

```json
{
  "messaging_product": "whatsapp",
  "to": "+393XXXXXXXXX",
  "type": "video",
  "video": {
    "link": "https://cdn.example.com/tutorial.mp4",
    "caption": "Guarda come usare il prodotto"
  }
}
```

### 4.8 Audio Message

```json
{
  "messaging_product": "whatsapp",
  "to": "+393XXXXXXXXX",
  "type": "audio",
  "audio": {
    "link": "https://cdn.example.com/voice-note.ogg"
  }
}
```

### 4.9 Document Message

```json
{
  "messaging_product": "whatsapp",
  "to": "+393XXXXXXXXX",
  "type": "document",
  "document": {
    "link": "https://cdn.example.com/invoice-1234.pdf",
    "caption": "Fattura ordine #1234",
    "filename": "fattura_1234.pdf"
  }
}
```

### 4.10 Sticker Message

```json
{
  "messaging_product": "whatsapp",
  "to": "+393XXXXXXXXX",
  "type": "sticker",
  "sticker": {
    "link": "https://cdn.example.com/sticker.webp"
  }
}
```

Requirements: WebP format, <100 KB static, <500 KB animated.

### 4.11 Reaction Message

React to a specific message:

```json
{
  "messaging_product": "whatsapp",
  "to": "+393XXXXXXXXX",
  "type": "reaction",
  "reaction": {
    "message_id": "wamid.HBgNMzk...",
    "emoji": "👍"
  }
}
```

To remove a reaction, set `emoji` to `""`.

### 4.12 Location Message

```json
{
  "messaging_product": "whatsapp",
  "to": "+393XXXXXXXXX",
  "type": "location",
  "location": {
    "longitude": 12.4964,
    "latitude": 41.9028,
    "name": "Acme Italia S.r.l.",
    "address": "Via della Repubblica 12, 00186 Roma, Italia"
  }
}
```

### 4.13 Contacts Message

```json
{
  "messaging_product": "whatsapp",
  "to": "+393XXXXXXXXX",
  "type": "contacts",
  "contacts": [
    {
      "name": {
        "formatted_name": "Mario Rossi",
        "first_name": "Mario",
        "last_name": "Rossi"
      },
      "phones": [
        { "phone": "+393XXXXXXXXX", "type": "CELL" }
      ],
      "emails": [
        { "email": "mario.rossi@example.com", "type": "WORK" }
      ],
      "org": {
        "company": "Acme S.r.l.",
        "title": "Responsabile acquisti"
      }
    }
  ]
}
```

### 4.14 Order Message

Used in commerce-enabled WABAs:

```json
{
  "messaging_product": "whatsapp",
  "to": "+393XXXXXXXXX",
  "type": "order",
  "order": {
    "catalog_id": "CATALOG_ID",
    "text": "Riepilogo ordine",
    "product_items": [
      {
        "product_retailer_id": "SKU-001",
        "quantity": 2,
        "item_price": 19.99,
        "currency": "EUR"
      },
      {
        "product_retailer_id": "SKU-042",
        "quantity": 1,
        "item_price": 9.50,
        "currency": "EUR"
      }
    ]
  }
}
```

---

## 5. Webhook Setup

### 5.1 Subscribe Webhook to WABA

```
POST /v23.0/{WABA_ID}/subscribed_apps
Authorization: Bearer {WHATSAPP_META_ACCESS_TOKEN}
```

No body required. The app associated with the access token is subscribed.

### 5.2 Configure Webhook URL in App Dashboard

1. Go to your Meta App → **WhatsApp → Configuration**.
2. Set **Callback URL** to your public endpoint, e.g.:
   `https://api.yourplatform.com/webhooks/meta`
3. Set **Verify Token** to the value configured in **Settings → Provider → Provider secrets** (or the `META_WEBHOOK_VERIFY_TOKEN` env var fallback).
4. Click **Verify and Save** — Meta will immediately send a `GET` challenge.
5. Subscribe to the **messages** field.

### 5.3 Verify Challenge (GET)

Meta sends:

```
GET /webhooks/meta?hub.mode=subscribe&hub.verify_token=YOUR_TOKEN&hub.challenge=1234567890
```

Your endpoint must respond with `200` and the raw value of `hub.challenge`:

```typescript
// Next.js Route Handler
export async function GET(req: Request) {
  const url = new URL(req.url);
  const mode      = url.searchParams.get("hub.mode");
  const token     = url.searchParams.get("hub.verify_token");
  const challenge = url.searchParams.get("hub.challenge");

  if (mode === "subscribe" && token === process.env.META_WEBHOOK_VERIFY_TOKEN) {
    return new Response(challenge, { status: 200 });
  }
  return new Response("Forbidden", { status: 403 });
}
```

### 5.4 Webhook POST Payload Structure

```json
{
  "object": "whatsapp_business_account",
  "entry": [
    {
      "id": "WABA_ID",
      "changes": [
        {
          "value": {
            "messaging_product": "whatsapp",
            "metadata": {
              "display_phone_number": "+39XXXXXXXXXX",
              "phone_number_id": "PHONE_NUMBER_ID"
            },
            "contacts": [...],
            "messages": [...],
            "statuses": [...]
          },
          "field": "messages"
        }
      ]
    }
  ]
}
```

**Always return HTTP 200** for POST webhook requests — even if processing fails. If you return a non-200, Meta will retry with exponential back-off up to 24 hours, potentially delivering duplicate events. Acknowledge immediately; process asynchronously via your outbox queue.

---

## 6. Inbound Webhook Format — All Message Types

### 6.1 Text Message

```json
{
  "id": "wamid.HBgNMzk...",
  "from": "+393XXXXXXXXX",
  "timestamp": "1711234567",
  "type": "text",
  "text": {
    "body": "Ciao, vorrei info sul mio ordine"
  }
}
```

### 6.2 Image Message

```json
{
  "id": "wamid.HBgNMzk...",
  "from": "+393XXXXXXXXX",
  "timestamp": "1711234567",
  "type": "image",
  "image": {
    "id": "MEDIA_ID",
    "mime_type": "image/jpeg",
    "sha256": "abc123...",
    "caption": "Foto del problema"
  }
}
```

### 6.3 Video / Audio / Document

Same structure as image, with type-specific keys (`video`, `audio`, `document`). Documents include a `filename` field.

### 6.4 Sticker

```json
{
  "type": "sticker",
  "sticker": {
    "id": "MEDIA_ID",
    "mime_type": "image/webp",
    "sha256": "abc123...",
    "animated": false
  }
}
```

### 6.5 Location

```json
{
  "type": "location",
  "location": {
    "latitude": 45.4654,
    "longitude": 9.1859,
    "name": "Duomo di Milano",
    "address": "Piazza del Duomo, 20122 Milano"
  }
}
```

### 6.6 Contacts

```json
{
  "type": "contacts",
  "contacts": [
    {
      "name": { "formatted_name": "Mario Rossi" },
      "phones": [{ "phone": "+393XXXXXXXXX", "type": "CELL", "wa_id": "39XXXXXXXXX" }]
    }
  ]
}
```

### 6.7 Interactive Reply (Button)

```json
{
  "type": "interactive",
  "interactive": {
    "type": "button_reply",
    "button_reply": {
      "id": "track_order",
      "title": "Traccia ordine"
    }
  }
}
```

### 6.8 Interactive Reply (List)

```json
{
  "type": "interactive",
  "interactive": {
    "type": "list_reply",
    "list_reply": {
      "id": "return_request",
      "title": "Reso / rimborso",
      "description": "Avvia una pratica di reso"
    }
  }
}
```

### 6.9 Reaction

```json
{
  "type": "reaction",
  "reaction": {
    "message_id": "wamid.original...",
    "emoji": "❤️"
  }
}
```

### 6.10 Order (Commerce)

```json
{
  "type": "order",
  "order": {
    "catalog_id": "CATALOG_ID",
    "text": "Voglio acquistare",
    "product_items": [
      { "product_retailer_id": "SKU-001", "quantity": 2, "item_price": 19.99, "currency": "EUR" }
    ]
  }
}
```

### 6.11 Button (Template Quick Reply)

When a user taps a quick-reply button from a template message:

```json
{
  "type": "button",
  "button": {
    "payload": "STOP_PROMO",
    "text": "Annulla iscrizione"
  }
}
```

### 6.12 System Messages (Referral, Read Receipt Opt-Out)

```json
{
  "type": "system",
  "system": {
    "body": "User changed their phone number",
    "new_wa_id": "393XXXXXXXXX",
    "type": "user_changed_number"
  }
}
```

### 6.13 Full Webhook Envelope Example

```json
{
  "object": "whatsapp_business_account",
  "entry": [
    {
      "id": "123456789012345",
      "changes": [
        {
          "value": {
            "messaging_product": "whatsapp",
            "metadata": {
              "display_phone_number": "+39XXXXXXXXXX",
              "phone_number_id": "987654321098765"
            },
            "contacts": [
              {
                "profile": { "name": "Mario Rossi" },
                "wa_id": "393XXXXXXXXX"
              }
            ],
            "messages": [
              {
                "id": "wamid.HBgNMzk...",
                "from": "393XXXXXXXXX",
                "timestamp": "1711234567",
                "type": "text",
                "text": { "body": "Ciao!" }
              }
            ]
          },
          "field": "messages"
        }
      ]
    }
  ]
}
```

---

## 7. Delivery Status Events

Status updates arrive in the `statuses` array of the webhook payload under `field: "messages"`.

### 7.1 Status Payload

```json
{
  "object": "whatsapp_business_account",
  "entry": [
    {
      "id": "WABA_ID",
      "changes": [
        {
          "value": {
            "messaging_product": "whatsapp",
            "metadata": {
              "display_phone_number": "+39XXXXXXXXXX",
              "phone_number_id": "PHONE_NUMBER_ID"
            },
            "statuses": [
              {
                "id": "wamid.HBgNMzk...",
                "status": "delivered",
                "timestamp": "1711234600",
                "recipient_id": "393XXXXXXXXX",
                "conversation": {
                  "id": "conv_abc123",
                  "origin": {
                    "type": "utility"
                  }
                },
                "pricing": {
                  "billable": true,
                  "pricing_model": "CBP",
                  "category": "utility"
                }
              }
            ]
          },
          "field": "messages"
        }
      ]
    }
  ]
}
```

### 7.2 Status Progression

| Status | Meaning | Triggers billing? |
|---|---|---|
| `sent` | Message accepted by Meta and delivered to the recipient's carrier | Yes (on first delivered) |
| `delivered` | Message delivered to recipient's device | — |
| `read` | Recipient opened the message | — |
| `failed` | Message could not be delivered | No |

For `failed` status, an `errors` array is included:

```json
{
  "status": "failed",
  "errors": [
    {
      "code": 131047,
      "title": "Re-engagement message",
      "message": "More than 24 hours have passed since the customer last replied",
      "error_data": {
        "details": "Message failed to send because more than 24 hours have passed since the customer last replied to this number"
      }
    }
  ]
}
```

### 7.3 Error Codes Table (130000–135000 range)

| Code | Name | Description | Resolution |
|---|---|---|---|
| `130000` | Generic error | Unclassified failure | Check error_data details |
| `130001` | Message undeliverable | Recipient unreachable | Verify number, try later |
| `130002` | Recipient not in allowed list | Sandbox restriction | Add number to test contacts |
| `130003` | Receiver incapable | Device cannot receive WhatsApp | Use SMS fallback |
| `130004` | Receiver opted out | User blocked the number | Respect opt-out, do not retry |
| `130005` | Rate limit hit | Too many messages to this recipient | Implement back-off |
| `130006` | Unknown contact | Number not on WhatsApp | Verify via contacts API |
| `130007` | Spam rate limit | Flagged as spam by Meta | Review message quality |
| `130008` | Blocked by user | Recipient blocked sender | Remove from list |
| `130009` | Invalid phone number | Not a valid WhatsApp number | Sanitize phone data |
| `131000` | Auth failure | Invalid or expired token | Rotate `WHATSAPP_META_ACCESS_TOKEN` |
| `131005` | Permission denied | System user lacks permissions | Check WABA asset assignment |
| `131008` | Missing param | Required field absent | Validate request payload |
| `131009` | Invalid param | Field value invalid | Check field constraints |
| `131016` | Service unavailable | Meta service down | Retry with back-off |
| `131021` | Recipient not found | Contact not on WhatsApp | Skip or use different channel |
| `131026` | Message undeliverable | General send failure | Inspect error_data |
| `131042` | Business not verified | WABA not verified for marketing | Complete Meta business verification |
| `131045` | Invalid phone number ID | Wrong PHONE_NUMBER_ID | Verify channel configuration |
| `131047` | Re-engagement required | 24-hour window expired | Use template message |
| `131048` | Spam rate limit | Content flagged as spam | Review template/message content |
| `131049` | Consent required | Recipient has not opted in | Check consent records |
| `131051` | Unknown message type | Unsupported type sent | Check API version compatibility |
| `131052` | Media download error | Media URL inaccessible | Ensure URL is publicly reachable |
| `131053` | Media upload error | Media upload failed | Check file type and size |
| `132000` | Template not found | Template name/language mismatch | Sync templates from Meta |
| `132001` | Template hydration error | Parameter count mismatch | Match variables exactly |
| `132007` | Template paused | Template quality degraded | Check template content |
| `132008` | Template deleted | Template removed from WABA | Use alternate template |
| `132012` | Template button URL malformed | Dynamic URL segment invalid | Validate URL parameter |
| `132015` | Template buttons limit | >10 buttons in template | Reduce button count |
| `133000` | Incomplete deregistration | Number in partial de-register state | Contact Meta support |
| `133004` | Server temporarily unavailable | Meta infrastructure issue | Retry after 30s |
| `133005` | Two-step PIN required | PIN not set on phone number | Set PIN via API |
| `133006` | Phone number re-verification needed | Re-verify OTP | Trigger re-verification flow |
| `133008` | Account locked | Too many PIN failures | Wait 1 hour, then retry |
| `133009` | Phone number de-registered | Number no longer active | Re-register phone number |
| `135000` | Generic user error | Client-side issue | Review request construction |

---

## 8. Template Management

### 8.1 Template Categories

| Category | Use Case | 24h window required? | Pricing |
|---|---|---|---|
| `MARKETING` | Promotions, offers, newsletters, re-engagement | No | Higher (marketing rate) |
| `UTILITY` | Order confirmations, shipping updates, appointment reminders | No | Lower (utility rate) |
| `AUTHENTICATION` | OTP, login verification, security alerts | No | Authentication rate |

**Important:** Mis-categorizing a template (e.g., using UTILITY for a promo) causes Meta to reject it or reclassify it, which increases costs and risks quality rating penalties.

### 8.2 Create Template via API

```
POST /v23.0/{WABA_ID}/message_templates
Authorization: Bearer {WHATSAPP_META_ACCESS_TOKEN}
Content-Type: application/json
```

**UTILITY Template — Order Shipped (Italian):**

```json
{
  "name": "ordine_spedito_it",
  "language": "it",
  "category": "UTILITY",
  "components": [
    {
      "type": "HEADER",
      "format": "IMAGE",
      "example": {
        "header_handle": ["https://cdn.example.com/shipping-preview.jpg"]
      }
    },
    {
      "type": "BODY",
      "text": "Ciao {{1}}, il tuo ordine {{2}} è stato spedito tramite {{3}}. La consegna stimata è per il {{4}}.",
      "example": {
        "body_text": [["Mario", "#1234", "GLS Express", "15/04/2026"]]
      }
    },
    {
      "type": "FOOTER",
      "text": "Acme Italia — Assistenza: 02 1234 5678"
    },
    {
      "type": "BUTTONS",
      "buttons": [
        {
          "type": "URL",
          "text": "Traccia spedizione",
          "url": "https://track.gls-italy.com/?code={{1}}",
          "example": ["ABC123456IT"]
        },
        {
          "type": "QUICK_REPLY",
          "text": "Annulla iscrizione"
        }
      ]
    }
  ]
}
```

**MARKETING Template — Flash Sale:**

```json
{
  "name": "flash_sale_it",
  "language": "it",
  "category": "MARKETING",
  "components": [
    {
      "type": "HEADER",
      "format": "TEXT",
      "text": "🔥 Offerta Flash — Solo per te!"
    },
    {
      "type": "BODY",
      "text": "Ciao {{1}}! Solo oggi hai il *{{2}}% di sconto* su tutti i prodotti. Usa il codice *{{3}}* al checkout. Offerta valida fino alle {{4}}.",
      "example": {
        "body_text": [["Laura", "20", "FLASH20", "23:59"]]
      }
    },
    {
      "type": "FOOTER",
      "text": "Rispondi STOP per annullare l'iscrizione"
    },
    {
      "type": "BUTTONS",
      "buttons": [
        {
          "type": "URL",
          "text": "Acquista ora",
          "url": "https://shop.example.com/sale?ref={{1}}",
          "example": ["utm_mario"]
        }
      ]
    }
  ]
}
```

**AUTHENTICATION Template — OTP:**

```json
{
  "name": "otp_login_it",
  "language": "it",
  "category": "AUTHENTICATION",
  "components": [
    {
      "type": "BODY",
      "add_security_recommendation": true
    },
    {
      "type": "FOOTER",
      "code_expiration_minutes": 10
    },
    {
      "type": "BUTTONS",
      "buttons": [
        {
          "type": "OTP",
          "otp_type": "COPY_CODE",
          "text": "Copia codice"
        }
      ]
    }
  ]
}
```

### 8.3 Template Component Structure

| Component | Options | Notes |
|---|---|---|
| `HEADER` | `TEXT`, `IMAGE`, `VIDEO`, `DOCUMENT`, `LOCATION` | Only one header per template |
| `BODY` | Text with `{{n}}` variables | Required. Max 1024 chars |
| `FOOTER` | Plain text | No variables allowed in footer |
| `BUTTONS` | `QUICK_REPLY`, `URL`, `PHONE_NUMBER`, `OTP`, `MPM`, `CATALOG`, `FLOW`, `COPY_CODE` | Max 10 buttons total |

**Variable syntax:** `{{1}}`, `{{2}}`, ..., `{{n}}` — sequential, 1-indexed. Always provide `example` values during template submission.

### 8.4 Template Approval

- Typical approval time: minutes to 24 hours.
- Approved status: `APPROVED` → ready to send.
- Rejected: Meta provides a rejection reason. Fix the content and resubmit.
- Paused: template was flagged for poor performance. Review and re-enable.

---

## 9. 24-Hour Conversation Window

### 9.1 The Rule

When a customer sends any inbound message (text, image, reaction, button reply, etc.), a **24-hour service window** opens. During this window:

- You may send **any message type** (freeform text, interactive, media, etc.).
- No template is required.
- Messages are billed at the **service conversation** rate.

When the window closes (24 hours after the last inbound message):

- You can **only send template messages** (UTILITY, MARKETING, or AUTHENTICATION).
- Any freeform message attempt returns error `131047`.
- A new template message re-opens a new **template conversation window** (24 hours).

### 9.2 Window Types

| Conversation Type | Opened by | Billing category |
|---|---|---|
| Service | Customer sends any inbound message | Service rate (lower) |
| Utility | Business sends utility template first | Utility rate |
| Marketing | Business sends marketing template first | Marketing rate (higher) |
| Authentication | Business sends auth template first | Authentication rate |

### 9.3 Platform Behavior

The platform tracks `service_window_state` on each `conversations` row:

| State | Meaning | Allowed actions |
|---|---|---|
| `open` | 24h window is active | Freeform text, interactive, media |
| `template_only` | Window expired or no inbound yet | Templates only |

The `service_window_closes_at` timestamp is set when a new inbound message is received. The worker checks this before allowing freeform sends and shows the countdown in the inbox UI.

### 9.4 Edge Cases

- **Reaction messages** do NOT re-open the service window.
- **Read receipts** are status events, not inbound messages; they do not open a window.
- **System messages** (phone number change) do not open a window.
- The window resets on each inbound message — it does not accumulate.
- **Templates sent proactively** open a new billing conversation but do NOT give you freeform send capability.

---

## 10. Messaging Limits and Tiers

### 10.1 Business-Initiated Conversations per Day

| Tier | Unique conversations per rolling 24 hours |
|---|---|
| Tier 0 (unverified) | 250 (only to numbers added in Meta App test contacts) |
| Tier 1 | 1,000 |
| Tier 2 | 10,000 |
| Tier 3 | 100,000 |
| Tier 4 | Unlimited |

### 10.2 Automatic Tier Upgrades

Tier upgrades happen automatically when:
1. Business verification is complete.
2. You initiate at least **X** business-initiated conversations in a rolling 7-day period.
3. Your phone number quality rating remains **Green** (High).

Tier upgrade thresholds: send 2× the current tier limit within 7 days without quality drops.

### 10.3 Pair-Rate Limit

You can send at most **one message per second to a single recipient** (recipient-pair rate). The worker must enforce this per-contact throttle in the outbox dispatch logic.

---

## 11. Rate Limits

| Limit | Value | Scope |
|---|---|---|
| Messages per second | 80 msg/sec | Per phone number ID |
| Media downloads | 20 concurrent | Per WABA |
| Template creations | 100/day | Per WABA |
| API calls | 200 requests/hour for `messages` endpoint | Per access token |

**The worker implements a token-bucket algorithm** to stay under 80 msg/sec per phone number. Excess messages are held in the `outbox_jobs` queue and dispatched as tokens refill.

When you exceed the rate, Meta returns `HTTP 429` with:

```json
{
  "error": {
    "code": 80007,
    "type": "OAuthException",
    "message": "Application request limit reached"
  }
}
```

The worker respects `Retry-After` headers on 429 responses.

---

## 12. Quality Rating and Tier Demotion

### 12.1 Quality Signals

Meta computes a quality rating for each phone number based on:

- Block rate (users blocking the number).
- Report rate (users reporting as spam).
- Delivery rate.
- Engagement rate (message reads, replies).

### 12.2 Rating Levels

| Rating | Color | Meaning |
|---|---|---|
| High | Green | Good standing |
| Medium | Yellow | Warning — quality degrading |
| Low | Red | At risk of tier demotion or messaging restrictions |

### 12.3 Tier Demotion

If quality rating drops to **Red** for 7 consecutive days:

1. Meta sends a webhook notification (`phone_number_quality_update`).
2. The tier is demoted by one level (e.g., Tier 2 → Tier 1).
3. If already at Tier 1 and rating remains Red, the number may be restricted.

**Recovery:** Improve message quality, reduce opt-out rates, and avoid bulk sending to cold lists. Quality rating can recover to Green within 7 days of sustained good behavior.

### 12.4 Quality Monitoring Webhook

```json
{
  "field": "phone_number_quality_update",
  "value": {
    "display_phone_number": "+39XXXXXXXXXX",
    "event": "FLAGGED",
    "current_limit": "TIER_1K"
  }
}
```

The platform logs this as a `provider.conversation.updated` event and surfaces a warning badge in the channel settings UI.

---

## 13. Media Upload and Size Limits

### 13.1 Size Limits by Type

| Type | Max size | Supported formats |
|---|---|---|
| Image | 5 MB | JPEG, PNG |
| Video | 16 MB | MP4, 3GPP |
| Audio | 16 MB | AAC, MP4, MPEG, AMR, OGG (Opus codec) |
| Document | 100 MB | PDF, DOCX, PPTX, XLSX, and others |
| Sticker (static) | 100 KB | WebP |
| Sticker (animated) | 500 KB | WebP |

### 13.2 Upload via Resumable Upload API

```
# Step 1 — Create upload session
POST /v23.0/{APP_ID}/uploads
Authorization: Bearer {TOKEN}
Content-Type: application/json

{
  "file_length": 204800,
  "file_type": "image/jpeg",
  "file_name": "product-banner.jpg"
}

# Returns: { "id": "upload:UPLOAD_SESSION_ID" }

# Step 2 — Upload file data
POST /v23.0/upload:{UPLOAD_SESSION_ID}
Authorization: Bearer {TOKEN}
Content-Type: image/jpeg
file_offset: 0

<binary file data>

# Returns: { "h": "MEDIA_HANDLE" }

# Step 3 — Use the media handle in your message
{
  "image": { "id": "MEDIA_HANDLE" }
}
```

### 13.3 Retrieve Media URL from Inbound ID

When a customer sends a media message, you receive a `Media ID`. Retrieve the URL:

```
GET /v23.0/{MEDIA_ID}
Authorization: Bearer {TOKEN}

# Returns:
{
  "url": "https://lookaside.fbsbx.com/...",
  "mime_type": "image/jpeg",
  "sha256": "abc123...",
  "file_size": 204800,
  "id": "MEDIA_ID",
  "messaging_product": "whatsapp"
}
```

Then download using the URL with `Authorization: Bearer {TOKEN}` header. URLs expire after a few minutes.

---

## 14. Mark as Read

Mark a received message as read to send a read receipt to the customer:

```
POST /v23.0/{PHONE_NUMBER_ID}/messages
Authorization: Bearer {TOKEN}
Content-Type: application/json

{
  "messaging_product": "whatsapp",
  "status": "read",
  "message_id": "wamid.HBgNMzk..."
}
```

**When to call this:**
- When an operator opens a conversation thread and reads the messages.
- When an automation processes the inbound message.

This updates the conversation's unread count and signals to the customer that their message was seen.

---

## 15. Error Codes Reference

### 15.1 HTTP-Level Errors

| HTTP Status | Meaning |
|---|---|
| `200` | Success |
| `400` | Bad request — malformed payload |
| `401` | Unauthorized — invalid/expired token |
| `403` | Forbidden — insufficient permissions |
| `404` | Resource not found |
| `429` | Rate limit exceeded |
| `500` | Meta server error — retry |
| `503` | Service unavailable — retry with back-off |

### 15.2 OAuth Error Codes

| Code | Meaning |
|---|---|
| `4` | Application request limit |
| `10` | Permission denied |
| `190` | Access token invalid/expired |
| `200–299` | Permission error range |

### 15.3 WhatsApp Cloud API Specific (full 130000–135000 range)

See the complete table in §7.3 above.

### 15.4 Error Response Format

```json
{
  "error": {
    "message": "Invalid OAuth access token.",
    "type": "OAuthException",
    "code": 190,
    "fbtrace_id": "AbCdEfGhIjKlMn"
  }
}
```

Always log the `fbtrace_id` — Meta support requires it for incident investigation.

---

## 16. API Version Pinning

### 16.1 Current Default

This platform resolves API version from runtime env with this precedence:
1. `WHATSAPP_META_API_VERSION` (primary)
2. `WHATSAPP_PROVIDER_API_VERSION` (legacy fallback, deprecated)
3. default constraint (`v23.0` at time of writing)

Example:
```
WHATSAPP_META_API_VERSION=v23.0
```

All API calls use:
```
https://graph.facebook.com/{resolved_api_version}/{endpoint}
```

### 16.2 Version Lifecycle

| Phase | Duration | Behavior |
|---|---|---|
| Current | 2 years | Full support |
| Deprecated | 3–6 months warning | Works but shows deprecation notice |
| Sunset | After deprecation | Returns `400` with migration error |

**Upgrade policy:**
1. Meta announces new versions quarterly.
2. Test new version in `preview` environment first.
3. Update `WHATSAPP_META_API_VERSION` and deploy to staging.
4. Run compatibility test suite (`apps/api/__tests__/compatibility.test.ts`).
5. Deploy to production during low-traffic window.
6. Monitor error rates for 24 hours post-deploy.

### 16.3 Breaking Changes to Watch

Meta occasionally introduces breaking changes between major versions:
- New required fields in message payloads.
- Changed field names in webhook envelopes.
- Deprecated template component types.
- New conversation pricing models.

Subscribe to [Meta for Developers changelog](https://developers.facebook.com/docs/whatsapp/business-platform/changelog) and the developer newsletter.
