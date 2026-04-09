# Guida Completa all'Onboarding in Italia

> Questa guida è scritta per operatori e sviluppatori che partono da zero in Italia.
> Le sezioni tecniche sono in inglese; le sezioni operative e legali sono in italiano.
>
> **Versione API:** v23.0 | **Mercato:** Italia (+39) | **Piattaforma:** Next.js + Supabase

---

## Indice

1. [Pre-requisiti Legali](#1-pre-requisiti-legali)
2. [Step 1 — Creazione Meta Business Account](#2-step-1--creazione-meta-business-account)
3. [Step 2 — Verifica Aziendale Meta](#3-step-2--verifica-aziendale-meta)
4. [Step 3 — Creazione WABA](#4-step-3--creazione-waba)
5. [Step 4 — Registrazione Numero di Telefono](#5-step-4--registrazione-numero-di-telefono)
6. [Step 5 — Configurazione Webhook](#6-step-5--configurazione-webhook)
7. [Step 6 — Primo Template](#7-step-6--primo-template)
8. [Step 7 — Test di Invio](#8-step-7--test-di-invio)
9. [Step 8 — Configurazione Workspace sulla Piattaforma](#9-step-8--configurazione-workspace-sulla-piattaforma)
10. [GDPR e Privacy](#10-gdpr-e-privacy)
11. [Garante Privacy — Obblighi Specifici Italiani](#11-garante-privacy--obblighi-specifici-italiani)
12. [Modello di Consenso WhatsApp](#12-modello-di-consenso-whatsapp)
13. [Double Opt-In Flow](#13-double-opt-in-flow)
14. [Parole Chiave Opt-Out](#14-parole-chiave-opt-out)
15. [FAQ — Problemi Comuni](#15-faq--problemi-comuni)

---

## 1. Pre-requisiti Legali

Prima di iniziare qualsiasi operazione tecnica, verifica di avere i seguenti documenti e requisiti.

### 1.1 Requisiti Aziendali

| Requisito | Dettaglio |
|---|---|
| **Partita IVA attiva** | Il numero deve essere attivo e verificabile su [www.agenziaentrate.gov.it](https://telematici.agenziaentrate.gov.it/VerificaPIVA/Scegli.do) |
| **Iscrizione CCIAA** | Iscrizione al Registro delle Imprese presso la Camera di Commercio locale |
| **Visura camerale recente** | Estratto del registro imprese, datato non oltre 6 mesi |
| **Codice Fiscale dell'azienda** | Necessario per la registrazione fiscale |
| **Legale rappresentante** | Documento d'identità in corso di validità del legale rappresentante |
| **Sede legale** | Indirizzo italiano verificabile (non una casella postale) |

### 1.2 Come Ottenere la Visura Camerale

**Opzione 1 — Online (gratuita per autocertificazione):**
1. Vai su [impresainungiorno.gov.it](https://www.impresainungiorno.gov.it)
2. Sezione "Ricerca Imprese" → inserisci Partita IVA o Codice Fiscale
3. Scarica la visura ordinaria (versione con timbro digitale)

**Opzione 2 — Telemaco (a pagamento, con firma digitale — raccomandata per Meta):**
1. Vai su [telemaco.infocamere.it](https://telemaco.infocamere.it)
2. Registra un account (necessaria firma digitale o SPID)
3. Ordina la visura camerale ordinaria (costo ~6€)
4. La visura viene emessa con firma digitale qualificata

> **Importante:** Meta in alcuni casi richiede la versione con firma digitale o notarile. Prepara entrambe per sicurezza.

### 1.3 Requisiti per Messaggi WhatsApp Marketing

Prima di inviare messaggi di marketing via WhatsApp:
- Devi avere il **consenso esplicito** di ogni destinatario (vedi §10)
- Devi tenere un **registro dei consensi** (timestamp, metodo, fonte)
- Devi offrire un **meccanismo di opt-out** facile e immediato
- Devi avere una **Privacy Policy** italiana aggiornata che menzioni WhatsApp come canale di comunicazione

---

## 2. Step 1 — Creazione Meta Business Account

### 2.1 Cosa è il Meta Business Account (MBA)

Il Meta Business Account è il contenitore principale per tutti i tuoi asset Meta (pagine Facebook, account Instagram, account WhatsApp Business). È l'entità "aziendale" che Meta riconosce.

**Non confonderlo con:**
- **Account Facebook personale:** non va usato per la gestione aziendale
- **WhatsApp Business App:** l'app per PMI, non la Cloud API

### 2.2 Creazione

1. Vai su [business.facebook.com](https://business.facebook.com)
2. Clicca su **Crea Account**
3. Compila:
   - **Nome dell'azienda:** esattamente come appare sulla visura camerale (es. `Acme S.r.l.`)
   - **Il tuo nome e cognome:** del legale rappresentante o del responsabile tecnico
   - **Email aziendale:** non usare Gmail personale; usa un indirizzo `@tuodominio.it`
4. Clicca su **Avanti** e segui il wizard di configurazione
5. Abilita **l'autenticazione a due fattori** immediatamente (Impostazioni → Sicurezza)

### 2.3 Aggiungi Utenti

Vai su **Impostazioni Aziendali → Persone** e aggiungi:
- Il tuo sviluppatore principale (ruolo: **Amministratore**)
- Il responsabile marketing (ruolo: **Dipendente** o **Amministratore** in base alle esigenze)

### 2.4 Requisiti per l'Italia

L'email aziendale deve appartenere al dominio della tua azienda. Meta verifica la coerenza tra:
- Il nome del MBA
- Il nome nella visura camerale
- Il dominio email

---

## 3. Step 2 — Verifica Aziendale Meta

La verifica aziendale è necessaria per:
- Superare il limite di 250 conversazioni/giorno (sandbox)
- Usare template di tipo MARKETING
- Aumentare i limiti di invio nel tempo

### 3.1 Avvia la Verifica

1. In Business Manager → **Impostazioni Aziendali** → **Informazioni sull'azienda**
2. Clicca su **Avvia Verifica**
3. Seleziona **Italia** come paese

### 3.2 Documenti da Caricare (Italia)

Carica nel seguente ordine:

**Documento Principale (scegli uno):**
- Visura camerale (preferita, con firma digitale se disponibile)
- Atto costitutivo notarile
- Estratto dello Statuto

**Documento d'identità del legale rappresentante:**
- Carta d'identità italiana in corso di validità (fronte e retro)
- Oppure: Passaporto (pagina dati)
- Oppure: Patente di guida (non sempre accettata — preferisci CI o passaporto)

**Documento fiscale (se richiesto):**
- Certificato di attribuzione Partita IVA (dall'Agenzia delle Entrate)

### 3.3 Informazioni da Inserire nel Form

| Campo | Valore da inserire |
|---|---|
| Legal name | Esattamente come da visura (es. `ACME SRL` o `Acme S.r.l.`) |
| Tax ID (Partita IVA) | Solo i 11 numeri, senza `IT` davanti |
| Business address | Sede legale dalla visura |
| Website | Sito web con Privacy Policy italiana aggiornata |
| Phone number | Numero aziendale fisso (non il numero WhatsApp da registrare) |

### 3.4 Tempi e Seguimento

- Verifica standard: **1–5 giorni lavorativi**
- Se rifiutata: leggi il motivo nel pannello, correggi e invia di nuovo (puoi riprovare più volte)
- Se in stallo per oltre 7 giorni: contatta il supporto Meta tramite il **Business Help Center**

> **Errore comune:** Caricare una visura camerate con dati difformi dal nome del Business Account. Assicurati che il nome coincida esattamente o aggiungi un documento che spieghi la variazione (es. atto di cambio nome).

---

## 4. Step 3 — Creazione WABA

Il WhatsApp Business Account (WABA) è il sotto-account che contiene i numeri di telefono, i template e le conversazioni WhatsApp.

### 4.1 Creazione dal Business Manager

1. In Business Manager → **Account WhatsApp** → **Aggiungi**
2. Accetta i **WhatsApp Business API Terms of Service**
3. Dai un nome al WABA: es. `Acme Italia - WhatsApp`
4. Seleziona il fuso orario: **Europe/Rome** (UTC+1/UTC+2 con ora legale)
5. Seleziona la valuta: **EUR**
6. Clicca su **Crea**

### 4.2 Annota il WABA ID

Vai su **Account WhatsApp** → clicca sul WABA appena creato → copia il **WABA ID** (un numero di 15 cifre circa). Ti servirà per:
- La configurazione webhook
- La creazione di template via API
- Il campo `waba_id` nel record `channels` del database

### 4.3 Collega al Meta App

1. In Meta for Developers → la tua App → **WhatsApp → API Setup**
2. Seleziona il WABA appena creato dal menu a tendina
3. Verrà generato un **temporary access token** (valido 24h) — utile solo per i test iniziali
4. Per la produzione, usa il **System User token** (vedi [META_WHATSAPP_CLOUD_API.md §1.4](./META_WHATSAPP_CLOUD_API.md))

---

## 5. Step 4 — Registrazione Numero di Telefono

### 5.1 Tipi di Numeri Ammessi per l'Italia

| Tipo | Formato | Consigliato? | Note |
|---|---|---|---|
| Mobile SIM aziendale | `+393XXXXXXXXX` | ✅ Sì | Migliore affidabilità OTP |
| VoIP business (Twilio, Vonage) | `+39XXXXXXXXX` | ✅ Sì | Automatizzabile |
| Fisso con SMS | `+390XXXXXXXXX` | ⚠️ Condizionale | Verifica supporto SMS |
| Numero già su WhatsApp consumer | Qualsiasi | ❌ No | Va prima cancellato |
| Numero toll-free (`+39800...`) | `+39800...` | ❌ No | Non supportato |

### 5.2 Prerequisiti per il Numero

- Il numero **non deve essere in uso** su WhatsApp (consumer o Business App)
- Se il numero era su WhatsApp: accedi all'app WhatsApp → Impostazioni → Account → Elimina il mio account → poi aspetta 30 giorni (o contatta Meta per accelerare il processo)
- Il numero deve poter ricevere **SMS** o **chiamate vocali** al momento della registrazione

### 5.3 Aggiunta del Numero via Dashboard

1. In **WhatsApp Manager** → seleziona il tuo WABA → **Numeri di telefono** → **Aggiungi numero di telefono**
2. Inserisci:
   - **Prefisso paese:** 39 (Italia)
   - **Numero:** senza il prefisso internazionale (es. `3401234567`)
   - **Nome visualizzato:** il nome commerciale che apparirà ai clienti su WhatsApp (es. `Acme Italia`)
3. Scegli il metodo di verifica OTP: **SMS** (consigliato) o **Chiamata vocale**
4. Inserisci il codice OTP ricevuto

### 5.4 Dopo la Registrazione

Una volta registrato, annota:
- **Phone Number ID** (da API Setup o Dashboard — formato numerico, es. `987654321098765`)
- **Display phone number** (formato E.164: `+393401234567`)

Questi valori vanno nel record `channels` della piattaforma:
```sql
INSERT INTO channels (workspace_id, waba_id, phone_number_id, phone_number_e164, display_name)
VALUES ('workspace-uuid', '123456789012345', '987654321098765', '+393401234567', 'Acme Italia');
```

### 5.5 Imposta il PIN Two-Step Verification

```bash
curl -X POST "https://graph.facebook.com/v23.0/{PHONE_NUMBER_ID}" \
  -H "Authorization: Bearer {TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{ "pin": "123456" }'
```

Conserva questo PIN in un vault sicuro (es. 1Password, HashiCorp Vault). È richiesto per la migrazione del numero o per operazioni di supporto Meta.

---

## 6. Step 5 — Configurazione Webhook

### 6.1 Prerequisiti

- La tua istanza di `apps/api` deve essere deployata su Railway e raggiungibile pubblicamente via HTTPS
- Il dominio deve avere un certificato SSL valido (Railway lo gestisce automaticamente)
- Il tuo `META_WEBHOOK_VERIFY_TOKEN` deve essere generato e salvato nelle env vars

### 6.2 Genera un Verify Token Sicuro

```bash
# Genera un token casuale sicuro (32 byte hex)
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Salva il valore generato come `META_WEBHOOK_VERIFY_TOKEN` nelle env vars di Railway.

### 6.3 Configura il Webhook nel Dashboard Meta

1. Vai su [Meta for Developers](https://developers.facebook.com) → la tua App → **Webhooks**
2. Seleziona **WhatsApp Business Account** come oggetto
3. Clicca su **Iscriviti a questo oggetto**
4. Inserisci:
   - **URL di callback:** `https://your-api.up.railway.app/webhooks/meta`
   - **Token di verifica:** il valore di `META_WEBHOOK_VERIFY_TOKEN`
5. Clicca su **Verifica e salva** — Meta invierà un GET challenge al tuo endpoint
6. Dopo la verifica, iscriviti al campo **messages**

### 6.4 Sottoscrizioni Raccomandate

| Campo | Descrizione | Necessario? |
|---|---|---|
| `messages` | Messaggi in entrata e status di delivery | ✅ Obbligatorio |
| `message_template_status_update` | Aggiornamenti di stato dei template | ✅ Raccomandato |
| `phone_number_quality_update` | Cambiamenti di qualità del numero | ✅ Raccomandato |
| `account_update` | Aggiornamenti WABA (es. disabilitazione) | ✅ Raccomandato |

### 6.5 Verifica che il Webhook Funzioni

```bash
# Test con payload simulato
curl -X POST "https://your-api.up.railway.app/webhooks/meta" \
  -H "Content-Type: application/json" \
  -H "X-Hub-Signature-256: sha256=test" \
  -d '{"object":"whatsapp_business_account","entry":[]}'
```

Controlla i log di Railway per confermare che il webhook sia stato ricevuto.

---

## 7. Step 6 — Primo Template

### 7.1 Scegli la Categoria Giusta

Per il primo template, usa **UTILITY**:
- Processo di approvazione più rapido
- Costi di invio inferiori rispetto a MARKETING
- Non richiede opt-in esplicito per WhatsApp (ma è comunque buona prassi averlo)
- Esempi: conferma ordine, aggiornamento spedizione, promemoria appuntamento

### 7.2 Struttura Template Utility Italiana

```bash
curl -X POST "https://graph.facebook.com/v23.0/{WABA_ID}/message_templates" \
  -H "Authorization: Bearer {WHATSAPP_META_ACCESS_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "conferma_ordine_it",
    "language": "it",
    "category": "UTILITY",
    "components": [
      {
        "type": "HEADER",
        "format": "TEXT",
        "text": "✅ Ordine confermato"
      },
      {
        "type": "BODY",
        "text": "Ciao {{1}}, il tuo ordine {{2}} è stato confermato!\n\nRiepilogo:\n📦 Prodotti: {{3}}\n💰 Totale: {{4}}\n🚚 Consegna stimata: {{5}}\n\nTi aggiorneremo sulla spedizione.",
        "example": {
          "body_text": [
            ["Mario Rossi", "#12345", "2 articoli", "€59,90", "15-17 aprile 2026"]
          ]
        }
      },
      {
        "type": "FOOTER",
        "text": "Acme Italia — support@acme.it | 02 1234 5678"
      },
      {
        "type": "BUTTONS",
        "buttons": [
          {
            "type": "URL",
            "text": "Traccia ordine",
            "url": "https://acme.it/ordini/{{1}}",
            "example": ["12345"]
          },
          {
            "type": "QUICK_REPLY",
            "text": "Contatta supporto"
          }
        ]
      }
    ]
  }'
```

### 7.3 Processo di Approvazione

Il template passa attraverso questi stati:

| Stato | Significato | Azione richiesta |
|---|---|---|
| `PENDING` | In attesa di revisione Meta | Attendi (solitamente pochi minuti/ore) |
| `APPROVED` | Approvato — pronto all'uso | Nessuna |
| `REJECTED` | Rifiutato | Leggi il motivo, correggi e ri-invia |
| `PAUSED` | Prestazioni degradate | Rivedi il contenuto, richiedi riattivazione |
| `DISABLED` | Disabilitato da Meta | Contatta Meta support |

### 7.4 Motivi Comuni di Rifiuto (Italia)

| Motivo | Soluzione |
|---|---|
| Contenuto promozionale in template UTILITY | Sposta in categoria MARKETING |
| Mancanza di variabili di esempio (`example`) | Aggiungi campo `example` a tutti i componenti con variabili |
| URL non verificabile | Usa URL con dominio verificato nel Meta App |
| Testo ambiguo o fuorviante | Sii specifico e chiaro nel testo |
| Emoji eccessive | Riduci gli emoji, mantieni comunicazione professionale |

### 7.5 Sincronizza i Template nella Piattaforma

Dopo l'approvazione, sincronizza i template nel database della piattaforma:

```bash
# Via API interna
curl -X POST "https://your-api.up.railway.app/internal/templates/sync" \
  -H "Authorization: Bearer {INTERNAL_API_KEY}" \
  -H "Content-Type: application/json" \
  -d '{ "wabaId": "WABA_ID" }'
```

---

## 8. Step 7 — Test di Invio

### 8.1 Numeri di Test (Sandbox Mode)

Nella fase di verifica (Tier 0), puoi inviare solo a numeri aggiunti come **numeri di test**:

1. Vai su **WhatsApp Manager → API Setup**
2. Nella sezione "To" del widget di test, clicca su **Gestisci elenco numeri di telefono**
3. Aggiungi fino a 5 numeri di telefono (tuoi o del team)
4. Ogni numero riceverà un OTP per confermare l'aggiunta

### 8.2 Invia il Primo Messaggio di Test

```bash
curl -X POST "https://graph.facebook.com/v23.0/{PHONE_NUMBER_ID}/messages" \
  -H "Authorization: Bearer {WHATSAPP_META_ACCESS_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{
    "messaging_product": "whatsapp",
    "to": "+393XXXXXXXXX",
    "type": "template",
    "template": {
      "name": "conferma_ordine_it",
      "language": { "code": "it" },
      "components": [
        {
          "type": "body",
          "parameters": [
            { "type": "text", "text": "Mario Rossi" },
            { "type": "text", "text": "#12345" },
            { "type": "text", "text": "2 articoli" },
            { "type": "text", "text": "€59,90" },
            { "type": "text", "text": "15-17 aprile 2026" }
          ]
        },
        {
          "type": "button",
          "sub_type": "url",
          "index": "0",
          "parameters": [
            { "type": "text", "text": "12345" }
          ]
        }
      ]
    }
  }'
```

### 8.3 Verifica il Flusso Completo

Controlla che il sistema gestisca correttamente:

- [ ] Il messaggio viene ricevuto su WhatsApp
- [ ] Il webhook di `sent` viene ricevuto dall'API
- [ ] Il webhook di `delivered` viene ricevuto e processato
- [ ] Il record nel database (`messages.status`) si aggiorna a `delivered`
- [ ] Se rispondi al messaggio, il webhook inbound viene ricevuto
- [ ] La conversazione appare nell'inbox dell'operatore
- [ ] Il `service_window_state` diventa `open` dopo la risposta inbound

### 8.4 Strumenti di Debug

```bash
# Controlla webhook events nel database
curl "https://your-api.up.railway.app/internal/webhook-events?limit=10" \
  -H "Authorization: Bearer {INTERNAL_API_KEY}"

# Controlla outbox jobs
curl "https://your-api.up.railway.app/internal/outbox-jobs?status=failed" \
  -H "Authorization: Bearer {INTERNAL_API_KEY}"

# Controlla runtime status
curl "https://your-api.up.railway.app/internal/runtime" \
  -H "Authorization: Bearer {INTERNAL_API_KEY}"
```

---

## 9. Step 8 — Configurazione Workspace sulla Piattaforma

### 9.1 Environment Variables Richieste

Configura queste variabili in **Railway** (per `apps/api` e `apps/worker`) e **Vercel** (per `apps/app`):

| Variabile | Dove | Descrizione |
|---|---|---|
| `WHATSAPP_META_ACCESS_TOKEN` | Railway | _(opzionale — preferire gestione workspace via Vault)_ System User token generato in §1.4 di [META_WHATSAPP_CLOUD_API.md](./META_WHATSAPP_CLOUD_API.md) |
| `WHATSAPP_META_API_VERSION` | Railway | `v23.0` |
| `WHATSAPP_PLATFORM_DATA_MODE` | Railway | `supabase` (non `mock`) |
| `META_WEBHOOK_VERIFY_TOKEN` | Railway | _(opzionale — preferire gestione workspace via Vault)_ Token generato in Step 5 |
| `WEBHOOK_SIGNATURE_SECRET` | Railway | _(opzionale — preferire gestione workspace via Vault)_ Secret per validare firme HMAC dei webhook Meta |
| `SUPABASE_DB_URL` | Railway | URL diretto al database Supabase (dalla dashboard Supabase) |
| `SUPABASE_SECRET_KEY` | Railway | Supabase service role key |
| `INTERNAL_API_KEY` | Railway | Token per chiamate interne tra `apps/api` e `apps/worker` |
| `NEXT_PUBLIC_SUPABASE_URL` | Vercel | URL pubblico Supabase |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Vercel | Supabase anon key |

> **Sicurezza:** Non inserire MAI questi valori nel codice sorgente. Usa sempre le env vars del provider di deploy.

### 9.2 Configura il Canale nella Piattaforma

Dopo il deploy, usa il **Setup Wizard** disponibile su `apps/app`:

1. Accedi all'app (`https://your-app.vercel.app`)
2. Vai su **Impostazioni → Canali → Aggiungi canale**
3. Inserisci:
   - WABA ID
   - Phone Number ID
   - Numero E.164 (`+39XXXXXXXXX`)
   - Nome visualizzato

Oppure inseriscilo direttamente via SQL:

```sql
INSERT INTO public.channels (
  workspace_id,
  provider,
  waba_id,
  phone_number_id,
  phone_number_e164,
  display_name,
  is_active
) VALUES (
  (SELECT id FROM workspaces WHERE slug = 'default'),
  'meta_whatsapp_cloud',
  '123456789012345',         -- il tuo WABA ID
  '987654321098765',         -- il tuo Phone Number ID
  '+393401234567',           -- numero E.164
  'Acme Italia',
  true
);
```

### 9.3 Verifica l'Onboarding Status

La piattaforma espone uno status di onboarding. Verifica che tutti i passi siano completati:

```bash
curl "https://your-api.up.railway.app/internal/runtime" \
  -H "Authorization: Bearer {INTERNAL_API_KEY}"
```

Risposta attesa quando tutto è configurato:

```json
{
  "buildVersion": "1.0.0",
  "environment": "production",
  "providerApiVersion": "v23.0",
  "webhookMode": "supabase",
  "queueBacklog": 0,
  "failedWebhookCount": 0,
  "activeCampaigns": 0
}
```

---

## 10. GDPR e Privacy

### 10.1 Base Giuridica per il Trattamento

**Messaggi di marketing (MARKETING templates, newsletter, promozioni):**
- Base: **Consenso esplicito** (Art. 6(1)(a) GDPR)
- Deve essere specifico per il canale WhatsApp
- Deve essere granulare (separato da email marketing se necessario)
- L'interessato deve poter revocare il consenso in qualsiasi momento

**Messaggi transazionali (UTILITY templates: conferma ordine, spedizione):**
- Base: **Esecuzione del contratto** (Art. 6(1)(b) GDPR)
- Non richiede consenso specifico se il numero è stato fornito nell'ambito dell'ordine
- Deve essere pertinente alla transazione

**Messaggi di autenticazione (AUTHENTICATION templates):**
- Base: **Legittimo interesse** (Art. 6(1)(f) GDPR) o **Contratto** (Art. 6(1)(b) GDPR)

### 10.2 Cosa Registrare per Ogni Opt-In

Per ogni consenso raccolto, il sistema deve registrare (vedi anche [GDPR_CONSENT_GUIDE.md](./GDPR_CONSENT_GUIDE.md)):

| Campo | Esempio |
|---|---|
| Timestamp UTC | `2026-04-15T14:32:00Z` |
| Indirizzo IP | `151.42.100.200` |
| Metodo di raccolta | `website_checkout`, `landing_page`, `qr_code`, `inbound_keyword` |
| URL fonte | `https://acme.it/checkout/step-3` |
| Testo del consenso mostrato | (snapshot del testo checkbox) |
| Double opt-in completato | `true` / `false` |
| Numero di telefono (hash) | SHA-256 del numero E.164 |

### 10.3 Diritto all'Opt-Out

L'utente deve poter revocare il consenso in qualsiasi momento. Il sistema deve:

1. Processare il comando di opt-out **immediatamente** (entro 1 ora al massimo)
2. Aggiornare `contacts.subscriber_status` a `unsubscribed`
3. Smettere di inviare messaggi MARKETING entro 1 ora dall'opt-out
4. **Non** inviare ulteriori messaggi MARKETING dopo l'opt-out
5. I messaggi UTILITY (transazionali) possono continuare se basati su contratto

---

## 11. Garante Privacy — Obblighi Specifici Italiani

### 11.1 Adempimenti Obbligatori in Italia

Il **Garante per la Protezione dei Dati Personali** (Garante Privacy) applica il GDPR con specifiche interpretazioni italiane.

**Obblighi principali per il canale WhatsApp:**

| Obbligo | Dettaglio | Riferimento |
|---|---|---|
| **Informativa privacy** | Prima della raccolta del numero, l'utente deve ricevere l'informativa ex Art. 13 GDPR | Art. 13 GDPR |
| **Registro dei consensi** | Documento dimostrabile di ogni consenso acquisito, con prova del testo mostrato | Art. 7 GDPR |
| **Diritto all'oblio** | Cancellazione entro 30 giorni dalla richiesta (eccetto obblighi legali) | Art. 17 GDPR |
| **Data breach notification** | Notifica al Garante entro 72 ore da una violazione | Art. 33 GDPR |
| **DPO** (se necessario) | Designazione del Data Protection Officer se trattamento su larga scala | Art. 37 GDPR |
| **DPIA** | Valutazione d'impatto se trattamento ad alto rischio (es. profilazione per marketing) | Art. 35 GDPR |

### 11.2 Il Garante e i Messaggi WhatsApp

Il Garante ha emesso provvedimenti specifici su messaggi promozionali non richiesti. Sanzioni recenti in Italia:
- Fino al **4% del fatturato annuo globale** o **20 milioni di euro** (il più elevato)
- Sanzioni amministrative per invio di messaggi senza consenso: **da €10.000 a €150.000**

**Regola pratica:** Se hai dubbi sul consenso di un destinatario, non inviare.

### 11.3 Conservazione dei Dati

| Tipo di dato | Periodo di conservazione |
|---|---|
| Consensi di marketing | 10 anni (per prova in caso di contestazione) |
| Messaggi inviati/ricevuti | 3 anni (poi anonimizzare o cancellare) |
| Log di accesso | 12 mesi |
| Dati ordini (per UTILITY) | 10 anni (obbligo fiscale italiano) |

---

## 12. Modello di Consenso WhatsApp

### 12.1 Testo Standard per Checkbox su Sito Web (Italiano)

```html
<!-- Checkbox separata da quella della privacy policy generale -->
<label>
  <input type="checkbox" name="whatsapp_consent" value="true" required>
  
  Acconsento a ricevere comunicazioni commerciali e promozionali da 
  <strong>Acme S.r.l.</strong> tramite WhatsApp al numero di telefono 
  da me fornito. Sono consapevole che posso revocare il mio consenso 
  in qualsiasi momento rispondendo <strong>STOP</strong> al numero 
  WhatsApp o scrivendo a <a href="mailto:privacy@acme.it">privacy@acme.it</a>.
  Prendo atto dell'
  <a href="https://acme.it/privacy" target="_blank">Informativa Privacy</a>.
</label>
```

### 12.2 Testo Standard per Form di Iscrizione

```
□ Sì, voglio ricevere offerte, novità e aggiornamenti da Acme S.r.l. 
  tramite WhatsApp. Posso cancellare l'iscrizione in qualsiasi momento 
  rispondendo STOP.

  Il tuo numero sarà trattato come da Informativa Privacy [link].
  Il consenso è facoltativo e non condiziona l'acquisto/iscrizione.
```

> **Nota legale:** Il consenso per WhatsApp deve essere **separato e distinto** dal consenso per email marketing. Non puoi usare un'unica casella per entrambi.

---

## 13. Double Opt-In Flow

Il double opt-in (doppia conferma) è **fortemente raccomandato** dal Garante per il marketing diretto.

### 13.1 Flow Consigliato

```
1. Utente inserisce il numero su sito web e spunta la checkbox
   ↓
2. Sistema registra consenso_pending (IP, timestamp, URL, testo checkbox)
   ↓
3. Invio messaggio WhatsApp di conferma (template UTILITY):
   "Ciao [Nome]! Per confermare l'iscrizione alle comunicazioni 
   Acme su WhatsApp, rispondi SI. Per annullare, rispondi NO."
   ↓
4a. Utente risponde "SI" → consent diventa active
    Sistema aggiorna subscriber_status = 'subscribed'
    Registra: metodo='double_opt_in', double_opt_in_confirmed=true
    ↓
    Invia messaggio di benvenuto
   
4b. Utente risponde "NO" o non risponde entro 48h →
    consent rimane pending / scade
    subscriber_status rimane 'pending'
    Nessun messaggio MARKETING viene inviato
```

### 13.2 Template per Double Opt-In Conferma

```json
{
  "name": "double_optin_conferma_it",
  "language": "it",
  "category": "UTILITY",
  "components": [
    {
      "type": "BODY",
      "text": "Ciao {{1}}! 👋\n\nHai richiesto di ricevere comunicazioni da *Acme Italia* su WhatsApp.\n\nPer confermare, rispondi *SI*.\nPer annullare, rispondi *NO*.\n\nIl consenso è valido fino a revoca.",
      "example": {
        "body_text": [["Mario"]]
      }
    },
    {
      "type": "BUTTONS",
      "buttons": [
        { "type": "QUICK_REPLY", "text": "✅ SI, confermo" },
        { "type": "QUICK_REPLY", "text": "❌ NO, annulla" }
      ]
    }
  ]
}
```

---

## 14. Parole Chiave Opt-Out

Il sistema deve gestire automaticamente le parole chiave di opt-out in italiano e inglese. Quando ricevuto, aggiorna immediatamente `subscriber_status = 'unsubscribed'`.

### 14.1 Lista Parole Chiave da Gestire

| Parola chiave | Lingua | Azione |
|---|---|---|
| `STOP` | Inglese/Universale | Unsubscribe completo |
| `FINE` | Italiano | Unsubscribe completo |
| `CANCELLA` | Italiano | Unsubscribe completo |
| `ANNULLA` | Italiano | Unsubscribe completo |
| `DISISCRIVITI` | Italiano | Unsubscribe completo |
| `NO` | Universale | Unsubscribe se in double opt-in flow |
| `BASTA` | Italiano | Unsubscribe completo |
| `NON VOGLIO` | Italiano | Unsubscribe completo |
| `RIMUOVIMI` | Italiano | Unsubscribe completo |
| `UNSUBSCRIBE` | Inglese | Unsubscribe completo |
| `OPT OUT` | Inglese | Unsubscribe completo |
| `OPT-OUT` | Inglese | Unsubscribe completo |

### 14.2 Implementazione nel Sistema

La logica di opt-out è implementata nel worker. Quando arriva un messaggio inbound:

1. Il testo viene normalizzato (trim, uppercase)
2. Se corrisponde a una keyword della lista, viene eseguito l'opt-out
3. Viene inviata una conferma automatica:

```
Abbiamo cancellato la tua iscrizione alle comunicazioni WhatsApp 
di Acme Italia. Non riceverai più messaggi promozionali.
Per riscriverti: acme.it/whatsapp-optin
```

4. Il record viene aggiornato con `subscriber_status = 'unsubscribed'` e timestamp
5. Un audit log viene creato

---

## 15. FAQ — Problemi Comuni

### Q: La verifica aziendale Meta viene rifiutata. Cosa faccio?

**A:** Controlla il motivo nel pannello. I motivi più comuni in Italia:
- **"Business name doesn't match"**: verifica che il nome nel Business Manager sia identico a quello sulla visura camerale (inclusa la forma giuridica: S.r.l., S.p.A., ecc.)
- **"Document not accepted"**: usa la visura camerale con firma digitale da Telemaco
- **"Website doesn't show business information"**: aggiungi la Partita IVA e la sede legale in modo visibile nel footer del sito

### Q: Il numero OTP non arriva. Cosa faccio?

**A:**
1. Verifica che il numero non sia già registrato su WhatsApp (consumer o Business App)
2. Prova con la modalità "Chiamata vocale" invece di SMS
3. Se usi VoIP, verifica con il provider che supporti SMS in arrivo dall'estero
4. Aspetta 5 minuti e riprova (il codice ha una scadenza)
5. Se il problema persiste, contatta il supporto Meta

### Q: Il webhook non viene verificato da Meta. Cosa faccio?

**A:**
1. Verifica che l'URL sia raggiungibile pubblicamente (testa con `curl` dall'esterno)
2. Controlla che il certificato SSL sia valido e non scaduto
3. Verifica che il `META_WEBHOOK_VERIFY_TOKEN` nelle env var corrisponda a quello inserito nel dashboard
4. Controlla i log di Railway — cerca la richiesta GET con `hub.mode=subscribe`
5. Assicurati che il route handler risponda con `200` e il valore di `hub.challenge`

### Q: I template vengono rifiutati continuamente. Cosa faccio?

**A:**
- **"Too many variables in example"**: ogni variabile `{{n}}` deve avere un esempio nel campo `example`
- **"URL not allowed"**: il dominio nell'URL dei bottoni deve essere verificato come tuo nel Meta App
- **"Content quality"**: evita toni troppo promozionali in template UTILITY. Se vendi qualcosa, usa MARKETING
- **"Missing phone number for PHONE_NUMBER button"**: aggiungi il numero nel campo `phone_number`

### Q: Errore 131047 quando provo a inviare un messaggio freeform. Cosa significa?

**A:** La finestra di servizio di 24 ore è scaduta. Il cliente non ha inviato messaggi nelle ultime 24 ore. Devi usare un template (UTILITY, MARKETING o AUTHENTICATION). Controlla `service_window_state` nella conversazione.

### Q: Come faccio a testare senza esaurire il budget di messaggi Meta?

**A:**
1. Usa la modalità sandbox (`WHATSAPP_PLATFORM_DATA_MODE=mock`) per sviluppo locale — non invia messaggi reali
2. Testa solo con i numeri nel "test phone numbers" di Meta
3. Usa il template di test gratuito fornito da Meta (`hello_world`)
4. Tieni d'occhio il contatore di conversazioni nella Meta Business Suite

### Q: Il worker non processa i messaggi. Come diagnostico?

**A:**
```bash
# 1. Controlla lo stato del worker
curl "https://your-api.up.railway.app/internal/runtime"

# 2. Cerca outbox jobs falliti
curl "https://your-api.up.railway.app/internal/outbox-jobs?status=failed&limit=5"

# 3. Controlla webhook rejections
curl "https://your-api.up.railway.app/internal/webhook-rejections?limit=10"

# 4. Controlla i log di Railway per errori
railway logs --service worker --tail 100
```

### Q: Come gestisco un cliente che ha bloccato il numero WhatsApp?

**A:** Riceverai l'errore `130008` nei webhook di status. La piattaforma aggiorna automaticamente `subscriber_status = 'blocked'`. Non tentare di contattare nuovamente il cliente su WhatsApp. Se necessario, usa un altro canale (email, SMS).

### Q: Posso inviare messaggi in italiano e inglese dallo stesso numero?

**A:** Sì. Ogni template ha una lingua specifica. Crea lo stesso template in più lingue (es. `conferma_ordine_it` e `conferma_ordine_en`) e scegli la lingua del template in base al campo `locale` del contatto.

### Q: Meta ha bloccato la mia WABA. Cosa faccio?

**A:** Contatta il supporto Meta tramite il Business Help Center. Cause comuni:
- Invio massivo senza opt-in → l'unica soluzione è il supporto Meta + documentare i consensi
- Violazione delle policy WhatsApp → rivedi le policy, correggi il comportamento, fai appello
- Account compromesso → cambia credenziali immediatamente, poi contatta Meta
