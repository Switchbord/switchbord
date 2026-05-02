# Transactional receipt template options

This note supports BORD-541 and the BORD-535 transactional API epic.

## Why these templates exist

Switchbord should recover WhatsApp quality by moving expected customer events away from broad marketing campaigns and toward utility-first, event-triggered messages. Payment receipts, instalment confirmations, and booking documents are expected messages and should use approved UTILITY templates.

## Option A: receipt link via URL button

Use this when the external system already hosts the PDF or a secure receipt page and wants WhatsApp to deliver a button rather than attach the PDF.

Starter templates:

- `payment_receipt_link` (`it`, `en`)
- `instalment_receipt_link` (`it`, `en`)

Runtime API variable shape:

```json
{
  "templateName": "payment_receipt_link",
  "templateLocale": "it",
  "recipient": {
    "phoneE164": "+393331234567",
    "name": "Maria Rossi",
    "externalId": "travio-customer-123"
  },
  "variables": {
    "body": ["Maria", "la seconda rata del viaggio"],
    "buttons": {
      "url": [{ "index": 0, "suffix": "receipt/abc123" }]
    }
  },
  "idempotencyKey": "receipt:abc123"
}
```

Notes:

- BODY variables and URL button variables are separate namespaces in Meta's API.
- Button `index` is zero-based.
- The API sends the dynamic URL suffix/text as a button component parameter.
- Do not put full sensitive tokens into the template body.

## Option B: PDF receipt via DOCUMENT header

Use this when the business wants the PDF attached directly in WhatsApp.

Starter templates:

- `payment_receipt_document` (`it`, `en`)
- `instalment_receipt_document` (`it`, `en`)

Runtime API variable shape:

```json
{
  "templateName": "payment_receipt_document",
  "templateLocale": "it",
  "recipient": {
    "phoneE164": "+393331234567",
    "name": "Maria Rossi",
    "externalId": "travio-customer-123"
  },
  "variables": {
    "header": {
      "document": {
        "link": "https://cdn.example.com/receipts/abc123.pdf",
        "filename": "ricevuta-abc123.pdf"
      }
    },
    "body": ["Maria", "il saldo del viaggio"]
  },
  "idempotencyKey": "receipt-document:abc123"
}
```

Notes:

- The template definition uses `HEADER` format `DOCUMENT` with an approval-time sample handle.
- Runtime sends must provide a `document` header component with `link` and optional `filename`.
- The public API should require HTTPS links and audit the source metadata.
- Long-term, prefer workspace-hosted assets or a signed/allowlisted document host rather than arbitrary external URLs.

## Operational guardrails

- These are UTILITY templates only.
- They should be available to transactional API/webhook configs, not campaign blast workflows by default.
- Idempotency keys are mandatory in production integrations to avoid duplicate customer receipts.
- Do not use these templates to smuggle marketing copy into utility sends.
