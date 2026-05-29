# Stima interna — Classificatore agentico di urgenza per chat inbound

**Data:** 25 maggio 2026  
**Contesto:** Switchbord / Inbox WhatsApp  
**Obiettivo:** identificare automaticamente le conversazioni inbound che richiedono priorità operativa, evidenziarle nella inbox e ridurre il rischio che messaggi urgenti restino non visti.

---

## 1. Sintesi esecutiva

Il bisogno operativo è chiaro: alcuni messaggi inbound non sono semplicemente “nuovi messaggi”, ma segnali di priorità.

Esempi:

- “Nessuno mi ha risposto”
- “Nessuno aveva visto il messaggio”
- “È urgente”
- “Parto domani”
- “Mi state ignorando”
- “Ho già scritto”
- “Voglio parlare con qualcuno”
- “Non riesco a pagare”
- “Devo cancellare”
- reclami, escalation, tono arrabbiato o ansioso

Queste conversazioni dovrebbero essere fissate, evidenziate o identificate subito: colore diverso, icona, badge o tag. L’obiettivo non è rispondere automaticamente al cliente, ma aiutare gli operatori a vedere prima ciò che è davvero prioritario.

**Raccomandazione:** realizzare una V1 piccola ma robusta in circa **12–15 giorni uomo**, con classificazione ibrida regole + LLM, persistenza auditabile, worker asincrono e UI nella inbox.

---

## 2. Cosa dovrebbe fare il sistema

Per ogni nuovo messaggio inbound, Switchbord dovrebbe calcolare una priorità operativa della conversazione.

Output atteso:

- livello di urgenza: `critical`, `high`, `normal`, `low`
- punteggio numerico: 0–100
- motivo sintetico leggibile dall’operatore
- segnali rilevati, per esempio:
  - `explicit_urgency`
  - `unread_complaint`
  - `angry_customer`
  - `travel_soon`
  - `payment_issue`
  - `cancellation_risk`
  - `repeat_unanswered_message`
- eventuali tag/label applicabili alla conversazione

Esempio:

```json
{
  "level": "critical",
  "score": 92,
  "reason": "Il cliente segnala che nessuno ha letto/risposto e chiede priorità.",
  "signals": ["unread_complaint", "explicit_priority"],
  "confidence": 0.88
}
```

---

## 3. Comportamento in inbox

La UI dovrebbe rendere immediatamente visibile la priorità senza creare rumore.

Proposta:

### Critical

- bordo o rail laterale rosso/ambra
- icona tipo `Siren` o `AlertTriangle`
- badge “Urgente”
- filtro “Urgenti”
- opzionalmente ordinamento prioritario sopra le normali unread

### High

- rail laterale ambra/tangerine
- icona piccola
- badge “Da vedere”

### Normal / Low

- nessun trattamento forte
- al massimo label interna

Regola importante: l’unread resta il segnale primario di “non letto”. L’urgenza è uno strato aggiuntivo.

Esempio:

- unread normale: pallino verde/emerald
- urgent unread: pallino verde + rail ambra/rosso + icona
- urgent già letto: rail ambra/rosso, ma niente pallino unread

---

## 4. Classi di messaggi da identificare

### Urgenza esplicita

- “è urgente”
- “mi serve subito”
- “potete rispondere subito?”
- “ho bisogno ora”

### Messaggio non visto / non letto / cliente ignorato

- “nessuno mi ha risposto”
- “nessuno aveva visto il messaggio”
- “sto aspettando”
- “ci siete?”
- “ho già scritto”
- “mi state ignorando”

### Partenza o scadenza imminente

- “parto domani”
- “sono in aeroporto”
- “ho il volo tra poco”
- “devo confermare oggi”

### Problemi economici o operativi

- “non riesco a pagare”
- “pagamento non va”
- “prezzo sbagliato”
- “devo cancellare”
- “voglio modificare subito”

### Reclami / escalation

- “reclamo”
- “non è possibile”
- “voglio parlare con un responsabile”
- “avvocato”
- “denuncia”
- tono arrabbiato o molto frustrato

### Hot commerciali

Non sono necessariamente “critical”, ma meritano priorità commerciale:

- “voglio confermare”
- “posso prenotare?”
- “mandami il link per pagare”
- “mi interessa, chiamami”

---

## 5. Architettura consigliata

Non consiglierei un sistema solo LLM. La strada migliore è un approccio ibrido:

1. **Regole deterministiche** per casi ovvi e frequenti.
2. **LLM leggero** solo per messaggi ambigui o tono complesso.
3. **Worker asincrono** per non rallentare il webhook inbound.
4. **Persistenza DB** per motivazione, punteggio, override umano e audit.
5. **Realtime/UI update** per aggiornare la inbox appena la classificazione è disponibile.

Pipeline proposta:

1. Arriva messaggio inbound WhatsApp.
2. Webhook salva messaggio e conversazione.
3. Viene accodato un job `conversation.urgency.classify`.
4. Il worker legge:
   - ultimo messaggio inbound;
   - breve contesto conversazione;
   - stato letto/non letto;
   - eventuale origine campagna;
   - eventuali dati sicuri come partenza imminente, se disponibili.
5. Il classificatore produce JSON strutturato.
6. Switchbord aggiorna conversazione e label/tag.
7. La inbox riceve update realtime.
8. L’operatore vede colore/icona/badge/filtro.

---

## 6. Modello dati

### Opzione MVP

Scrivere la classificazione in `conversations.metadata`:

```json
{
  "urgency": {
    "level": "critical",
    "score": 92,
    "reason": "Il cliente segnala che nessuno ha letto/risposto.",
    "signals": ["unread_complaint", "explicit_priority"],
    "classifiedAt": "2026-05-25T...",
    "source": "inbound_urgency_classifier_v1",
    "confidence": 0.88
  }
}
```

Vantaggio: veloce.  
Svantaggio: meno auditabile e meno adatto a storico/analytics.

### Opzione production consigliata

Aggiungere tabella eventi + campi denormalizzati su `conversations`.

Campi possibili su `conversations`:

- `urgency_level`
- `urgency_score`
- `urgency_reason`
- `urgency_classified_at`
- `urgency_source`
- `urgency_overridden_by`
- `urgency_overridden_at`

Tabella opzionale:

- `conversation_urgency_events`
  - `workspace_id`
  - `conversation_id`
  - `message_id`
  - `level`
  - `score`
  - `signals`
  - `reason`
  - `confidence`
  - `model/provider/version`
  - `created_at`

Questa versione è più robusta per audit, tuning e reportistica.

---

## 7. Stime di tempo e risorse

Le stime sotto sono approssimative e assumono un team già operativo sul codice Switchbord.

| Scenario | Durata | Quando sceglierlo |
|---|---:|---|
| MVP utile | 5–8 giorni uomo | Per validare rapidamente se il segnale è utile in produzione |
| V1 production consigliata | 12–18 giorni uomo | Per usare il sistema davvero nella inbox operativa |
| V2 con feedback loop | 20–30 giorni uomo | Per trasformarlo in capability stabile di operations intelligence |

### Stima economica indicativa

A seconda del costo giornaliero medio:

| Scenario | 600 €/giorno | 800 €/giorno | 1.000 €/giorno |
|---|---:|---:|---:|
| MVP, 5–8 gg | 3.000–4.800 € | 4.000–6.400 € | 5.000–8.000 € |
| V1, 12–18 gg | 7.200–10.800 € | 9.600–14.400 € | 12.000–18.000 € |
| V2, 20–30 gg | 12.000–18.000 € | 16.000–24.000 € | 20.000–30.000 € |

**Raccomandazione:** budgettare **12–15 giorni uomo** per una V1 solida.

---

## 8. Costi LLM stimati

Se si classificano solo i nuovi inbound, il costo operativo mensile dovrebbe essere contenuto.

Stima molto approssimativa usando modelli economici:

| Volume inbound/mese | Costo LLM mensile stimato |
|---:|---:|
| 10.000 messaggi | 10–100 $ |
| 50.000 messaggi | 50–500 $ |
| 100.000 messaggi | 100–1.000 $ |

Con regole deterministiche per i casi ovvi, il costo può stare nella parte bassa.

Esempio:

- “URGENTE”, “nessuno risponde”, “mi state ignorando”, “parto domani” → regola immediata, niente LLM.
- Messaggio lungo o ambiguo → LLM.

---

## 9. Piano di implementazione a PR

### PR 1 — Fondazione dati + classificatore

- Schema domain per `ConversationUrgency`.
- Classificatore deterministico base.
- Contratto JSON per classificatore LLM.
- Test con esempi italiani reali/anonimizzati.
- Nessuna UI invasiva.

### PR 2 — Worker integration

- Nuovo job `conversation.urgency.classify`.
- Enqueue su nuovo inbound.
- Idempotenza per messaggio/conversazione.
- Retry sicuri.
- Worker build marker bump.

### PR 3 — Inbox UI

- Rail colore / icona / badge nella lista conversazioni.
- Tooltip o popover “Perché è urgente”.
- Filtro `Urgenti`.
- Eventuale sort secondario per urgenza.
- Preservare comportamento unread esistente.

### PR 4 — Evals + tuning

- Corpus iniziale 100–300 esempi.
- Soglie per `critical`, `high`, `normal`, `low`.
- Test regressione false positive / false negative.
- Documentazione operativa.

### PR 5 opzionale — Notifiche/SLA

- Avviso interno se `critical` resta unread oltre X minuti.
- Dashboard o metriche base.
- Possibile Slack/internal notification se richiesto.

---

## 10. Cosa evitare nella prima versione

Non conviene partire con:

- auto-risposte al cliente basate sull’urgenza;
- escalation autonoma fuori da Switchbord;
- modifiche aggressive al sorting senza filtro o controllo operatore;
- LLM che decide side-effect importanti;
- classificatore opaco senza motivazione visibile.

La prima versione deve classificare, evidenziare e spiegare. Non deve ancora agire autonomamente sul cliente.

---

## 11. Valore operativo atteso

Il valore non è solo “AI feature”. È riduzione del rischio operativo.

Benefici attesi:

- meno messaggi urgenti persi tra chat normali;
- migliore tempo di risposta sui casi critici;
- più visibilità su clienti arrabbiati o bloccati;
- triage più semplice per operatori nuovi;
- base dati per misurare SLA e qualità del supporto;
- possibilità futura di routing automatico o alert interni.

Esempio pratico:

Un cliente scrive: “Ho già scritto due volte, nessuno mi ha risposto e parto domani.”

Oggi può restare una unread come le altre.

Con il classificatore:

- livello: `critical`
- motivo: “cliente segnala mancata risposta e partenza imminente”
- UI: icona + colore + badge urgente
- filtro: appare in `Urgenti`
- eventuale SLA: alert se non aperta entro X minuti

---

## 12. Raccomandazione finale

Procederei con una **V1 production leggera** in **12–15 giorni uomo**.

La V1 dovrebbe includere:

- classificazione ibrida regole + LLM;
- worker asincrono;
- persistenza auditabile;
- icona/colore/badge nella inbox;
- filtro urgenza;
- motivazione visibile;
- test ed eval iniziali.

Questo è abbastanza piccolo da essere consegnabile in uno sprint, ma abbastanza robusto da non diventare una demo rumorosa o fragile.

Il punto centrale: non vogliamo “AI per il gusto di AI”. Vogliamo che un messaggio come “nessuno aveva visto e letto il messaggio” venga fissato come priorità operativa prima che diventi un problema cliente.
