# GDPR & Italian Privacy Compliance Guide

> WhatsApp Marketing and Transactional Messaging — Legal Framework for Italian Operations
>
> **Applicable law:** GDPR (EU 2016/679) · D.Lgs. 196/2003 (Codice Privacy) as amended by D.Lgs. 101/2018
> **Regulator:** Garante per la Protezione dei Dati Personali (Garante Privacy)
> **Last updated:** 2026-04

---

## Table of Contents

1. [Legal Bases for WhatsApp Messaging](#1-legal-bases-for-whatsapp-messaging)
2. [Opt-In Logging Requirements](#2-opt-in-logging-requirements)
3. [Privacy Notice Requirements](#3-privacy-notice-requirements)
4. [Data Retention Rules](#4-data-retention-rules)
5. [Opt-Out Handling SLA](#5-opt-out-handling-sla)
6. [Data Subject Rights](#6-data-subject-rights)
7. [Garante Sanctions Reference](#7-garante-sanctions-reference)
8. [Italian Consent Templates](#8-italian-consent-templates)
9. [DPIA Checklist — WhatsApp Channel](#9-dpia-checklist--whatsapp-channel)
10. [Record of Processing Activities](#10-record-of-processing-activities)

---

## 1. Legal Bases for WhatsApp Messaging

### 1.1 Marketing Messages — Explicit Consent (Art. 6(1)(a) GDPR)

**Applies to:** MARKETING templates, promotional offers, newsletters, re-engagement campaigns, flash sales, cross-sell/up-sell messages.

**Requirements:**

| Requirement | Detail |
|---|---|
| Freely given | Not bundled as a condition of purchase or service. The customer must be able to say no without consequence. |
| Specific | Clearly identifies WhatsApp as the communication channel. Cannot be a generic "I consent to marketing." |
| Informed | The customer must know who is sending, what they will receive, and how to opt out. |
| Unambiguous | Must be an affirmative action — a pre-ticked checkbox does NOT constitute valid consent under GDPR. |
| Demonstrable | You must be able to prove consent was given, when, how, and what text the user saw. |
| Revocable | Withdrawal must be as easy as giving consent. An opt-out keyword on WhatsApp satisfies this. |

**What "explicit consent" looks like:**

```
✅ Unchecked checkbox: "I want to receive WhatsApp marketing from Acme"
✅ Double opt-in flow: web form → WhatsApp confirmation message → user replies YES
✅ Inbound keyword: user messages "ISCRIVIMI" to the business number

❌ Pre-ticked checkbox
❌ Consent buried in Terms of Service
❌ "Continuing to use the service implies consent"
❌ Single checkbox covering email AND WhatsApp
```

### 1.2 Transactional Messages — Contract (Art. 6(1)(b) GDPR)

**Applies to:** Order confirmations, shipping updates, delivery notifications, appointment reminders, booking confirmations, invoice delivery, payment receipts.

**Requirements:**

- The message must be directly related to a contract between the business and the customer.
- The customer provided their phone number as part of that contract (e.g., during checkout).
- The content must be limited to information necessary for the contract performance.
- **Does not allow:** cross-sell, promotional upsell, or discounts embedded in transactional messages (this re-categorizes them as marketing).

**Borderline cases:**

| Message type | Legal basis | Notes |
|---|---|---|
| "Your order is confirmed" | Contract Art. 6(1)(b) | OK — pure transactional |
| "Your order shipped — also check our sale!" | **Consent required** | Mixed content → consent needed for the marketing portion |
| "Your appointment is tomorrow" | Contract Art. 6(1)(b) | OK |
| "Your appointment is tomorrow — rate us!" | **Legitimate interest** | Requires balancing test; safer to get consent |
| "Your cart was abandoned — complete your order" | **Consent required** | Retargeting = marketing |

### 1.3 Authentication Messages — Contract or Legitimate Interest (Art. 6(1)(b)/(f))

**Applies to:** OTP codes, login verification codes, security alerts, two-factor authentication.

- Basis: Contract (Art. 6(1)(b)) — the customer requested the service.
- No separate consent is needed.
- These messages must not contain any marketing content.

---

## 2. Opt-In Logging Requirements

Every opt-in event must be persisted in a tamper-resistant, queryable record. This is your legal audit trail.

### 2.1 Required Fields per Opt-In Record

| Field | Type | Required | Example |
|---|---|---|---|
| `contact_id` | UUID | ✅ | References `contacts.id` |
| `workspace_id` | UUID | ✅ | Tenant scoping |
| `opted_in_at` | `timestamptz` UTC | ✅ | `2026-04-15T14:32:00.000Z` |
| `ip_address` | `inet` | ✅ | `151.42.100.200` |
| `collection_method` | `text` | ✅ | `website_checkout`, `landing_page`, `qr_code`, `inbound_keyword`, `double_opt_in_confirmed`, `import_with_proof` |
| `source_url` | `text` | ✅ for web | `https://acme.it/checkout/step-3` |
| `consent_text_snapshot` | `text` | ✅ | Full text of the consent statement shown to the user |
| `consent_text_hash` | `text` | ✅ | SHA-256 of consent_text_snapshot (detect tampering) |
| `double_opt_in_status` | `text` | ✅ | `pending`, `confirmed`, `expired`, `declined` |
| `double_opt_in_confirmed_at` | `timestamptz` | If applicable | `2026-04-15T14:45:00.000Z` |
| `double_opt_in_message_id` | `text` | If applicable | WhatsApp message ID of the confirmation message |
| `user_agent` | `text` | ✅ for web | Browser user agent string |
| `phone_number_hash` | `text` | ✅ | SHA-256 of the E.164 phone number (for de-identified retention) |
| `channel` | `text` | ✅ | `whatsapp` |
| `purpose` | `text` | ✅ | `marketing`, `transactional`, `authentication` |
| `opted_out_at` | `timestamptz` | When applicable | `2026-05-01T09:00:00.000Z` |
| `opt_out_method` | `text` | When applicable | `keyword_stop`, `api_request`, `operator_action`, `gdpr_erasure` |
| `created_at` | `timestamptz` | ✅ | Auto-set by DB |

### 2.2 Consent Proof Chain

The chain of evidence for a single marketing opt-in:

```
1. consent_logs record (IP, timestamp, consent text snapshot + hash)
   ↓
2. contacts.subscriber_status = 'subscribed'
   ↓
3. double opt-in message sent (message_id logged in consent_logs)
   ↓
4. inbound confirmation "SI" received (webhook_events.id logged)
   ↓
5. consent_logs.double_opt_in_status = 'confirmed'
   contacts.subscriber_status confirmed as 'subscribed'
```

This chain must be reproducible in full for any contact, on demand, within hours of a regulator or data subject request.

### 2.3 Consent Text Versioning

Whenever you update the text of your consent checkbox, create a new version:

```sql
INSERT INTO consent_text_versions (
  workspace_id,
  channel,
  purpose,
  version,
  body_it,
  body_en,
  effective_from,
  created_by
) VALUES (
  'workspace-uuid',
  'whatsapp',
  'marketing',
  3,
  'Acconsento a ricevere comunicazioni commerciali da Acme S.r.l. via WhatsApp...',
  'I consent to receive commercial communications from Acme S.r.l. via WhatsApp...',
  '2026-04-01T00:00:00Z',
  'user-uuid'
);
```

Link each consent_logs record to the `consent_text_version_id` so you can prove exactly what text was shown.

### 2.4 Consent Ledger Implementation

The consent ledger is implemented as the `consent_events` table — an immutable, append-only log of every consent state transition. This replaces reliance on a single `consent_status` column with a full audit trail.

#### Schema

```sql
CREATE TABLE consent_events (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  UUID NOT NULL REFERENCES workspaces(id),
  contact_id    UUID NOT NULL REFERENCES contacts(id),
  event_type    TEXT NOT NULL,  -- 'opt_in', 'opt_out', 're_consent', 'erasure'
  channel       TEXT NOT NULL DEFAULT 'whatsapp',
  source        TEXT NOT NULL,  -- 'keyword_stop', 'keyword_start', 'web_form',
                                -- 'operator_action', 'api_request', 'gdpr_erasure'
  keyword       TEXT,           -- the detected keyword, e.g. 'STOP', 'INIZIO'
  consent_text_version_id UUID REFERENCES consent_text_versions(id),
  metadata      JSONB DEFAULT '{}',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Immutable: no UPDATE or DELETE allowed
REVOKE UPDATE, DELETE ON consent_events FROM PUBLIC;
```

#### Denormalization via AFTER INSERT trigger

The `contacts.consent_state` column is kept in sync via a trigger so that queries against the contacts table remain fast:

```sql
CREATE OR REPLACE FUNCTION sync_contact_consent_state()
RETURNS TRIGGER AS $$
BEGIN
  UPDATE contacts
  SET consent_state = NEW.event_type,
      consent_updated_at = NEW.created_at
  WHERE id = NEW.contact_id;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

CREATE TRIGGER consent_events_after_insert
  AFTER INSERT ON consent_events
  FOR EACH ROW
  EXECUTE FUNCTION sync_contact_consent_state();
```

This ensures `contacts.consent_state` always reflects the latest `consent_events` entry, while the full history is preserved in the ledger.

#### STOP/START keyword detection

Inbound WhatsApp messages are scanned for opt-out and opt-in keywords in `packages/whatsapp`:

| Action | English | Italian | Portuguese | Spanish |
|--------|---------|---------|------------|---------|
| Opt-out | `STOP` | `FERMA` | `PARAR` | `DETENER` |
| Opt-in | `START` | `INIZIO` | `INICIAR` | `EMPEZAR` |

When a keyword is detected, the worker inserts a `consent_events` row with the appropriate `event_type` and `source='keyword_stop'` or `source='keyword_start'`. The trigger then updates `contacts.consent_state` immediately.

#### Campaign dispatch opt-out gate

The campaign dispatcher checks `contacts.consent_state` before enqueuing a send. If the contact is in `opted_out` state, the dispatch is skipped and logged:

```sql
INSERT INTO campaign_dispatch_errors (
  campaign_id, contact_id, error_code, created_at
) VALUES (
  $1, $2, 'skipped_opt_out', NOW()
);
```

This ensures no marketing message is ever sent to a contact who has opted out, even if the campaign audience snapshot was taken before the opt-out.

#### Consent API endpoints

```
GET  /api/v1/contacts/:id/consent
  → Returns the full consent_events history for the contact,
    ordered by created_at descending.

POST /api/v1/contacts/:id/consent
  → Records a new consent event. Required body:
    {
      "event_type": "opt_in" | "opt_out" | "re_consent" | "erasure",
      "source": "web_form" | "operator_action" | "api_request" | "gdpr_erasure",
      "channel": "whatsapp",
      "consent_text_version_id": "uuid (optional)",
      "metadata": {}
    }
```

Both endpoints require workspace-scoped authentication (session or `swb_` API key).

---

## 3. Privacy Notice Requirements

### 3.1 What Must Be in the Privacy Notice (Art. 13 GDPR)

Before or at the point of collecting the phone number, the data subject must be informed of:

| Information | Detail |
|---|---|
| **Data controller identity** | Full legal name, address, VAT number of the company |
| **DPO contact** (if applicable) | Name and email of the Data Protection Officer |
| **Purpose of processing** | Specifically: "sending commercial/marketing messages via WhatsApp" |
| **Legal basis** | Explicit consent (Art. 6(1)(a)) for marketing; contract for transactional |
| **Retention period** | How long the data is kept and the criteria used |
| **Recipients** | Meta Platforms Ireland Ltd as data processor; any other processors |
| **International transfers** | Meta processes data in the USA; safeguards in place (Standard Contractual Clauses) |
| **Data subject rights** | Access, rectification, erasure, restriction, portability, objection, withdrawal of consent |
| **Right to lodge a complaint** | Reference to the Garante Privacy: [www.garanteprivacy.it](https://www.garanteprivacy.it) |
| **Automated decisions** | Whether profiling is used for marketing segmentation |

### 3.2 Template Privacy Notice Excerpt (Italian)

```
INFORMATIVA AI SENSI DELL'ART. 13 GDPR
Titolare del trattamento: Acme S.r.l., Via della Repubblica 12,
00186 Roma (RM) — P.IVA 12345678901 — privacy@acme.it

FINALITÀ E BASE GIURIDICA
I Suoi dati (numero di telefono, nome, storico ordini) sono trattati per:
a) Invio di comunicazioni commerciali e promozionali via WhatsApp
   — Base: consenso esplicito (Art. 6(1)(a) GDPR)
b) Gestione degli ordini e comunicazioni transazionali via WhatsApp
   — Base: esecuzione del contratto (Art. 6(1)(b) GDPR)

CONSERVAZIONE
I dati per finalità di marketing sono conservati fino alla revoca del
consenso e comunque non oltre 10 anni. I messaggi sono conservati per
3 anni, poi anonimizzati.

DESTINATARI
I dati sono trattati da Meta Platforms Ireland Ltd (Merrion Road,
Dublin 4, D04 X2K5, Irlanda) in qualità di responsabile del
trattamento per la gestione del servizio WhatsApp Business API.
Meta trasferisce dati negli USA sulla base di Clausole Contrattuali
Standard approvate dalla Commissione Europea.

DIRITTI DELL'INTERESSATO
Lei ha diritto di: accedere ai Suoi dati (Art. 15), rettificarli
(Art. 16), cancellarli (Art. 17), limitarne il trattamento (Art. 18),
riceverne una copia portabile (Art. 20), opporsi al trattamento
(Art. 21), revocare il consenso in qualsiasi momento (Art. 7).

Per esercitare i Suoi diritti: privacy@acme.it
Per sporgere reclamo: Garante Privacy — www.garanteprivacy.it
```

---

## 4. Data Retention Rules

### 4.1 Retention Schedule

| Data category | Retention period | Basis | Action after expiry |
|---|---|---|---|
| **Consent records (marketing)** | **10 years** | Legal defense / audit trail | Anonymize: remove name, IP, keep hashed phone + consent fact |
| **Message content (inbound/outbound)** | **3 years** | Operational + legal | Delete raw content, keep metadata (timestamp, direction, template_name) |
| **Delivery status events** | **3 years** | Operational | Delete |
| **Opt-out records** | **10 years** | Legal defense (prove you honoured the opt-out) | Anonymize after 10 years |
| **Contact PII (name, email, phone)** | Until erasure request + opt-out, or 5 years inactivity | Legitimate interest for transactional | Delete PII, keep anonymized analytics |
| **Webhook raw payloads** | **90 days** | Operational / replay | Delete raw body; keep hashed metadata |
| **Audit logs** | **5 years** | Compliance, legal | Archive to cold storage |
| **Transaction records (invoices, orders)** | **10 years** | Italian fiscal law (D.P.R. 633/72) | Cannot be deleted; anonymize personal data linked to them if possible |

### 4.2 Automated Retention Enforcement

The platform's worker runs a nightly `retention_sweep` job that:

1. Identifies `messages` rows where `created_at < NOW() - INTERVAL '3 years'`
2. Nullifies `body` and `payload` fields (soft anonymization)
3. Marks the row with `anonymized_at = NOW()`
4. Logs the sweep in `audit_logs`

Consent records are never auto-deleted; they are anonymized after 10 years by removing direct identifiers.

---

## 5. Opt-Out Handling SLA

### 5.1 Required Response Times

| Scenario | SLA | Method |
|---|---|---|
| User sends opt-out keyword (STOP, FINE, etc.) | **Immediate** — processed in the same webhook handler | Automated |
| User requests opt-out via email to privacy@ | **≤ 1 business hour** during working hours | Manual operator action |
| User requests opt-out via other WhatsApp message ("non voglio più ricevere messaggi") | **≤ 1 business hour** | Operator action or NLP detection |
| GDPR erasure request including opt-out | **≤ 30 calendar days** | Manual with audit trail |

### 5.2 Opt-Out Processing Flow

```
Opt-out signal received (keyword OR email OR operator action)
  ↓
contacts.subscriber_status = 'unsubscribed'
  ↓
All pending outbox_jobs for this contact (type=send_message) → CANCELLED
  ↓
Confirmation message sent to user (WhatsApp or email):
  "Hai cancellato l'iscrizione alle comunicazioni WhatsApp di Acme."
  ↓
consent_logs record updated:
  opted_out_at = NOW()
  opt_out_method = 'keyword_stop' (or appropriate value)
  ↓
audit_logs entry created:
  action = 'contact.opt_out'
  entity_type = 'contact'
  entity_id = contact.id
```

### 5.3 What NOT to Do After Opt-Out

- **Do NOT** send another marketing message "to confirm the unsubscription."
- **Do NOT** wait for a batch job to run — opt-out must be immediate.
- **Do NOT** re-subscribe the contact without a new, fresh, explicit opt-in.
- **Do NOT** share the opted-out contact with third parties for marketing.
- **Do** continue sending UTILITY (transactional) messages if there is an active order, unless the customer explicitly requests all-channel cessation.

---

## 6. Data Subject Rights

### 6.1 Rights Overview

| Right | Article | Deadline | How to handle |
|---|---|---|---|
| Access (SAR) | Art. 15 | 30 days (extendable to 90) | Export all data for contact from DB |
| Rectification | Art. 16 | 30 days | Update contact record, log in audit |
| Erasure ("right to be forgotten") | Art. 17 | 30 days | Anonymize/delete PII, keep consent skeleton |
| Restriction | Art. 18 | 30 days | Set flag on contact, pause all sends |
| Portability | Art. 20 | 30 days | Export as JSON/CSV |
| Objection to processing | Art. 21 | Immediate for marketing | Same as opt-out |
| No automated decisions | Art. 22 | N/A | Document any profiling used in segmentation |
| Withdraw consent | Art. 7 | Immediate | Same as opt-out |

### 6.2 Subject Access Request (SAR) — Export Content

When a data subject requests access to their data, export:

```json
{
  "subject_access_report": {
    "generated_at": "2026-04-15T10:00:00Z",
    "data_controller": "Acme S.r.l.",
    "data_subject": {
      "name": "Mario Rossi",
      "phone_e164": "+393XXXXXXXXX",
      "email": "mario@example.com"
    },
    "consent_records": [
      {
        "opted_in_at": "2026-01-15T09:30:00Z",
        "collection_method": "website_checkout",
        "source_url": "https://acme.it/checkout/step-3",
        "purpose": "marketing",
        "double_opt_in_confirmed": true,
        "opted_out_at": null
      }
    ],
    "messages": [
      {
        "direction": "outbound",
        "sent_at": "2026-01-16T14:00:00Z",
        "template_name": "ordine_confermato_it",
        "status": "read"
      }
    ],
    "profile": { ... }
  }
}
```

### 6.3 Right to Erasure — What Can and Cannot Be Deleted

**Can be deleted (anonymized):**
- Name, email, phone number (replace with hash)
- Message body content
- IP addresses
- Device/browser information

**Cannot be deleted (legal obligation):**
- Consent fact record (anonymized — keep: opted_in_at, opted_out_at, method, text_hash)
- Transaction/invoice records (Italian fiscal law requires 10-year retention)
- Audit log entries (legal obligation)

---

## 7. Garante Sanctions Reference

### 7.1 Sanction Tiers

| Violation | Maximum sanction |
|---|---|
| Minor procedural violations (e.g., incomplete privacy notice) | Up to €10 million or 2% of global annual turnover |
| Serious violations (e.g., no legal basis for processing, no consent) | Up to €20 million or 4% of global annual turnover |

**The greater of the two amounts applies.**

For a company with €5M annual turnover:
- Minor violation max: €10M (the flat cap applies, not 2% = €100k)
- Serious violation max: €20M

### 7.2 Notable Garante Decisions Relevant to WhatsApp Marketing

| Year | Case | Sanction | Lesson |
|---|---|---|---|
| 2022 | Telemarketing company sending SMS/WhatsApp without consent | €4.9 million | Verify consent before every campaign |
| 2023 | Financial services firm using bought contact lists | €3.2 million | Never use lists without documented consent |
| 2024 | E-commerce company delaying opt-out processing | €780,000 | Implement immediate opt-out |
| 2024 | Company re-using old consent without renewal | €1.1 million | Time-limit consent records; re-confirm annually for inactive contacts |

> **Practical rule:** If your message would be unwanted by the recipient, it is probably non-compliant. When in doubt, do not send.

### 7.3 Regulatory Reporting Obligations

**Data breach involving WhatsApp data:**
1. If breach likely to result in risk to rights of individuals: notify Garante within **72 hours**.
2. If breach likely to result in high risk: also notify affected data subjects **without undue delay**.

**File at:** [www.garanteprivacy.it/notifica-violazione-dati](https://www.garanteprivacy.it/notifica-violazione-dati)

---

## 8. Italian Consent Templates

### 8.1 Website Checkbox — Marketing (Short Form)

```html
<div class="consent-block">
  <label class="consent-label">
    <input 
      type="checkbox" 
      name="whatsapp_marketing_consent" 
      value="yes"
      data-consent-version="3"
      data-consent-purpose="whatsapp_marketing"
    >
    <span>
      Acconsento a ricevere comunicazioni commerciali e promozionali da 
      <strong>Acme S.r.l.</strong> via WhatsApp al numero da me indicato. 
      Posso revocare il consenso in qualsiasi momento rispondendo 
      <strong>STOP</strong> su WhatsApp o scrivendo a 
      <a href="mailto:privacy@acme.it">privacy@acme.it</a>.
      <a href="/privacy" target="_blank">Informativa Privacy</a>.
    </span>
  </label>
</div>
```

### 8.2 Website Checkbox — Full Form (Recommended)

```html
<div class="consent-block" id="whatsapp-consent">
  <h4>Comunicazioni WhatsApp (facoltativo)</h4>
  <label class="consent-label">
    <input 
      type="checkbox" 
      name="whatsapp_marketing_consent" 
      value="yes"
    >
    <span>
      <strong>Consenso al marketing via WhatsApp.</strong> Acconsento 
      liberamente che Acme S.r.l. (P.IVA 12345678901) tratti il mio 
      numero di telefono per l'invio di offerte, promozioni, novità sui 
      prodotti e comunicazioni commerciali tramite WhatsApp Business API.
      
      So che:<br>
      • Il consenso è facoltativo e non condiziona l'acquisto<br>
      • Posso revocare in qualsiasi momento rispondendo STOP su WhatsApp<br>
      • I dati sono trattati come da <a href="/privacy">Informativa Privacy</a><br>
      • Il messaggio sarà inviato tramite Meta Platforms (WhatsApp)<br>
    </span>
  </label>
</div>
```

### 8.3 First Message After Opt-In (Confirmation of Terms)

Send this as the very first outbound message after a new opt-in:

```
Ciao [Nome]! 👋

Sei ora iscritto alle comunicazioni WhatsApp di *Acme Italia*.

Riceverai: offerte esclusive, novità prodotti, aggiornamenti ordini.

Per annullare l'iscrizione in qualsiasi momento: rispondi *STOP*.

— Il team Acme Italia
```

### 8.4 Re-Consent Request (For Contacts with Stale Consent > 2 Years)

```
Ciao [Nome], siamo Acme Italia 👋

Abbiamo bisogno di confermare il tuo consenso per continuare 
a inviarti aggiornamenti via WhatsApp.

Vuoi continuare a ricevere le nostre comunicazioni?
```

With QUICK_REPLY buttons: `✅ Sì, confermo` and `❌ No, cancellami`.

---

## 9. DPIA Checklist — WhatsApp Channel

A Data Protection Impact Assessment (DPIA) is required under Art. 35 GDPR when processing is "likely to result in a high risk." WhatsApp marketing with behavioral profiling and segmentation typically triggers this obligation.

### 9.1 Is a DPIA Required?

Answer YES to 2 or more of the following → DPIA required:

| Criteria | Your situation |
|---|---|
| Systematic profiling with legal or significant effects | ☐ Yes / ☐ No |
| Processing of sensitive data at scale (health, financial, etc.) | ☐ Yes / ☐ No |
| Systematic monitoring of publicly accessible area | ☐ Not applicable |
| Processing of data of vulnerable persons (minors, etc.) | ☐ Yes / ☐ No |
| New technology use (AI, behavioral tracking) | ☐ Yes / ☐ No |
| Large-scale processing (>10,000 contacts) | ☐ Yes / ☐ No |
| Matching or combining datasets from multiple sources | ☐ Yes / ☐ No |

### 9.2 DPIA Content Checklist

- [ ] **Description of processing:** What data, for what purpose, via which systems
- [ ] **Necessity and proportionality assessment:** Is WhatsApp the right channel? Is every data field necessary?
- [ ] **Risk identification:** Enumerate risks to data subjects
  - Unwanted messages / spam
  - Data breach exposing phone numbers
  - Automated profiling without sufficient transparency
  - Cross-border transfers to Meta (USA)
  - Unauthorized access to conversation history
- [ ] **Risk mitigation measures:**
  - [ ] Explicit consent with double opt-in
  - [ ] Immediate opt-out processing
  - [ ] HMAC signature validation on all webhooks
  - [ ] Encryption at rest (Supabase + RLS)
  - [ ] Access control (RBAC per workspace)
  - [ ] Audit logging of all operator actions
  - [ ] Retention limits and automated anonymization
  - [ ] Standard Contractual Clauses with Meta
  - [ ] Data Processing Agreement with all processors
- [ ] **Residual risk assessment:** After mitigations, is residual risk acceptable?
- [ ] **DPO consultation** (if appointed): DPO reviewed and signed off
- [ ] **Garante consultation** (if residual risk remains high): Pre-authorization from Garante

### 9.3 Data Processing Agreement with Meta

Meta acts as a **Data Processor** under Art. 28 GDPR for the WhatsApp API. The DPA is embedded in Meta's WhatsApp Business API Terms of Service. Ensure you have accepted these terms and can demonstrate this.

Key obligations under the Meta DPA:
- Meta processes messages only to deliver them and for platform safety.
- International transfer safeguard: Standard Contractual Clauses (EU Commission Decision 2021/914).
- Meta provides the GDPR Data Processing Terms at: [www.facebook.com/legal/terms/dataprocessing](https://www.facebook.com/legal/terms/dataprocessing)

---

## 10. Record of Processing Activities

Under Art. 30 GDPR, you must maintain a Record of Processing Activities (RoPA). Here is a sample entry for the WhatsApp channel.

### 10.1 RoPA Entry — WhatsApp Marketing

```
REGISTRO DELLE ATTIVITÀ DI TRATTAMENTO
Ai sensi dell'Art. 30 GDPR

─────────────────────────────────────────────────────────────────
ATTIVITÀ: Invio comunicazioni di marketing tramite WhatsApp
─────────────────────────────────────────────────────────────────
Titolare del trattamento:
  Acme S.r.l.
  Via della Repubblica 12, 00186 Roma
  P.IVA: 12345678901
  Contatto DPO: dpo@acme.it (se nominato)

Finalità del trattamento:
  Invio di comunicazioni commerciali, promozionali e di marketing
  via WhatsApp Business API a clienti e potenziali clienti che
  hanno espresso consenso esplicito.

Categorie di interessati:
  Clienti e potenziali clienti persone fisiche che hanno fornito
  consenso esplicito alla comunicazione WhatsApp.

Categorie di dati personali:
  - Numero di telefono (E.164)
  - Nome e cognome
  - Indirizzo email (opzionale)
  - Storico messaggi WhatsApp
  - Dati comportamentali (lettura messaggi, click sui link)
  - Preferenze di comunicazione

Categorie speciali di dati (Art. 9):
  Nessuna

Destinatari / responsabili del trattamento:
  - Meta Platforms Ireland Ltd (WhatsApp Business API) — DPA firmato
  - Supabase Inc. (database, EU region) — DPA firmato
  - Vercel Inc. (hosting frontend) — DPA firmato
  - Railway Corp. (hosting API/worker) — DPA firmato

Trasferimenti internazionali:
  - Meta Platforms Ireland → USA (SCC, Decisione CE 2021/914)
  - Vercel → USA (SCC)
  - Railway → USA (SCC)

Termine di conservazione:
  - Dati di consenso: 10 anni
  - Contenuto messaggi: 3 anni, poi anonimizzazione
  - Log di accesso: 12 mesi

Misure di sicurezza:
  - Cifratura dei dati a riposo (AES-256, Supabase)
  - Cifratura in transito (TLS 1.3)
  - Controllo accessi RBAC
  - Autenticazione a due fattori per operatori
  - Audit log di ogni azione operatore
  - Firma HMAC di tutti i webhook
  - Validazione firma prima di qualsiasi persistenza

DPIA effettuata:
  Sì / In corso / No (indicare data se effettuata)

Data ultimo aggiornamento: 2026-04-15
```

### 10.2 RoPA Entry — WhatsApp Transactional

```
─────────────────────────────────────────────────────────────────
ATTIVITÀ: Invio comunicazioni transazionali tramite WhatsApp
─────────────────────────────────────────────────────────────────
Finalità:
  Invio di conferme ordine, aggiornamenti spedizione, fatture,
  promemoria appuntamento tramite WhatsApp Business API nell'ambito
  dell'esecuzione del contratto di vendita/servizio.

Base giuridica:
  Art. 6(1)(b) GDPR — Esecuzione del contratto

Termine di conservazione:
  - Ordini/fatture: 10 anni (obbligo fiscale italiano)
  - Contenuto messaggi: 3 anni, poi anonimizzazione

Note:
  I messaggi transazionali non richiedono consenso separato ma
  devono contenere esclusivamente informazioni pertinenti al
  contratto. Qualsiasi contenuto promozionale richiede consenso.
```
