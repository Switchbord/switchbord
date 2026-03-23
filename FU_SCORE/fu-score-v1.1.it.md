# F.U. Score v1.1

Il `F.U. Score` misura se un'azienda software vince perché i clienti sono stufi del vecchio modo di fare le cose, oppure se sopravvive solo perché i clienti sono stufi di essere tenuti in ostaggio. È una rubrica di difendibilità, non di crescita, non di qualità della demo e non di hype. In un mercato compresso dall'AI, il codice diventa più economico, le migrazioni possono diventare più facili e il lock-in superficiale si indebolisce. Quello che conta di più è la preferenza volontaria, il controllo del workflow, i vantaggi non basati sul codice che si accumulano e la velocità di apprendimento del team. Un punteggio alto indica che i clienti sceglierebbero comunque l'azienda anche se cambiare fornitore diventasse facile domani.

## Struttura

- 5 categorie
- 4 metriche per categoria
- Ogni metrica è valutata da 0 a 5
- Ogni categoria vale 20 punti
- Punteggio totale: 100

| Categoria | Cosa testa | Max |
| --- | --- | ---: |
| **Dolore** | Il problema è abbastanza grave da forzare un cambiamento? | 20 |
| **Scelta** | I clienti la sceglierebbero liberamente? | 20 |
| **Processo** | Controlla davvero workflow e azioni? | 20 |
| **Potere** | Sta accumulando vantaggi difficili da copiare? | 20 |
| **Ritmo** | Il team riesce ad apprendere più velocemente del mercato? | 20 |

## 1. Dolore

La difendibilità inizia da un problema di cui le persone sono davvero stufe. Se il vecchio modo di fare è solo lievemente fastidioso, i clienti non cambieranno, non combatteranno internamente per introdurre il prodotto e non proteggeranno il budget. Le aziende forti entrano quasi sempre da un dolore frequente, costoso, imbarazzante, rischioso o ormai impossibile da rattoppare.

| Metrica | Definizione breve | 0 | 3 | 5 |
| --- | --- | --- | --- | --- |
| **Costo acuto** | Quanto spesso e quanto dolorosamente il problema si manifesta | Fastidioso ma ignorabile; costo poco misurabile | Dolore ricorrente con perdita visibile di tempo o denaro | Dolore ad alta frequenza o ad alta posta in gioco, con danno operativo, finanziario o di rischio chiaramente visibile |
| **Carico di workaround** | Quanto rattoppo manuale esiste intorno al vecchio modo di lavorare | Pochi workaround rilevanti | Fogli di calcolo, revisioni manuali o passaggi extra ricorrenti | Interi workflow ombra o headcount dedicati a compensare il problema |
| **Trigger di sostituzione** | Se il dolore genera davvero un evento di acquisto o sostituzione | Nessuna urgenza; il cambiamento avviene raramente | Il dolore fa partire valutazioni quando si aggiunge un altro catalizzatore | Il dolore forza regolarmente progetti attivi di sostituzione o automazione |
| **Sblocco di budget** | Se il dolore libera budget e attenzione manageriale | Nice-to-have; nessun vero owner di budget | Il budget appare in alcuni casi o dipartimenti | Il budget viene regolarmente trovato o riallocato perché il problema è troppo costoso da ignorare |

*Nota di valutazione:* Quando possibile, privilegia il dolore leggibile rispetto a quello astratto. Tempo risparmiato, errori ridotti, ricavi recuperati, headcount evitato o rischio eliminato valgono più di vaghe promesse di "produttività".

## 2. Scelta

Nell'era dell'AI, ridurre la frizione di switching aiuta i prodotti forti e danneggia quelli semplicemente tollerati. La domanda chiave non è se i clienti sono bloccati, ma se sceglierebbero comunque il prodotto in un mondo con meno frizione. `Scelta` misura la preferenza reale: vittorie in confronti corretti, advocacy, rinnovo senza termini da ostaggio e cosa succede quando qualcuno prova a rimuovere il prodotto.

| Metrica | Definizione breve | 0 | 3 | 5 |
| --- | --- | --- | --- | --- |
| **Vittorie a scelta libera** | Performance in confronti reali testa a testa | Di solito perde o evita confronti diretti | Vince selettivamente in casi d'uso limitati | Vince con continuità quando gli acquirenti fanno confronti reali |
| **Calore delle referenze** | Forza dell'advocacy dei clienti e disponibilità a raccomandare | I clienti sono riluttanti a fare da referenza | Alcune referenze disponibili se richieste | I clienti referenziano attivamente altri o si offrono spontaneamente come referenze |
| **Rinnovo libero** | Se i clienti restano quando uscire è facile | La retention dipende soprattutto da contratti, lock-in o dolore di migrazione | Situazione mista: un po' di valore reale, un po' di inerzia | I clienti rinnovano o si espandono anche quando uscire è facile e le alternative sono credibili |
| **Resistenza alla rimozione** | Cosa accade quando qualcuno prova a tagliare o sostituire il prodotto | Quasi nessuna protesta; la rimozione passa inosservata | Alcune obiezioni, ma il lavoro continua | Forte resistenza di utenti o operatori perché la performance calerebbe subito |

Prima di valutare `Scelta`, chiediti: **lo amano gli utenti, o solo chi firma l'assegno?** Un prodotto imposto top-down con utenti passivi o infastiditi dovrebbe raramente ottenere punteggi alti su `Rinnovo libero` o `Resistenza alla rimozione`, anche se i contratti sono forti.

*Nota di valutazione:* Privilegia il valore dimostrabile rispetto alla soddisfazione vaga. Se i clienti non riescono a indicare in modo concreto tempo, denaro, rischio o throughput migliorati, limita il punteggio.

## 3. Processo

Man mano che i modelli migliorano, la parte difficile smette di essere la sola generazione e diventa l'orchestrazione dentro il lavoro reale. Lo strato difendibile è quello in cui vivono contesto, permessi, regole, passaggi di consegna e accountability. `Processo` misura se il prodotto è solo visibile sullo schermo o se è davvero incorporato in un workflow importante, con l'autorità di svolgere lavoro utile.

| Metrica | Definizione breve | 0 | 3 | 5 |
| --- | --- | --- | --- | --- |
| **Profondità d'azione** | Quanto lavoro reale il prodotto esegue | Per lo più dashboard, copilot o report | Supporta decisioni e attiva alcuni passaggi a valle | Esegue o orchestra parti materiali del workflow |
| **Percorso critico** | Quanto è centrale nel lavoro ricorrente e rilevante | Periferico o occasionale | Importante in momenti delimitati | Integrato in un percorso critico ricorrente in cui errori o ritardi contano rapidamente |
| **Profondità del contesto** | Quanto contesto organizzativo reale richiede e usa | Funziona con prompt generici o input superficiali | Usa varie integrazioni, regole o storici | Dipende da un contesto ricco e specifico dell'azienda che migliora materialmente l'output ed è difficile da ricreare altrove |
| **Autorità delegata** | Quanta responsabilità gli utenti affidano al sistema | Solo advisory | Esecuzione con revisione umana su task limitati | Autorizzato ad agire entro limiti significativi in produzione |

## 4. Potere

Il codice è più copiabile che mai. Il vantaggio durevole viene da ciò che si accumula fuori dal codebase: loop proprietari di apprendimento, densità dell'ecosistema, fiducia istituzionale e strutture che gli incumbent non possono imitare senza danneggiarsi. `Potere` misura se l'azienda sta accumulando forza asimmetrica o se sta solo distribuendo feature in un campo che tende alla commodity.

| Metrica | Definizione breve | 0 | 3 | 5 |
| --- | --- | --- | --- | --- |
| **Loop di apprendimento** | Se l'uso genera miglioramenti proprietari | Pochi dati o feedback unici; i competitor possono eguagliare facilmente | Alcuni segnali proprietari migliorano task importanti | L'uso crea un forte vantaggio auto-rinforzante di dati o feedback che si allarga nel tempo |
| **Gravità dell'ecosistema** | Se altri rendono il prodotto più prezioso costruendoci intorno | Tool standalone; poche dipendenze significative attorno | Buone integrazioni; alcuni workflow esterni dipendono dal prodotto | Partner, sviluppatori o partecipanti costruiscono attivamente intorno al prodotto; il valore cresce con la densità dell'ecosistema |
| **Fiducia istituzionale** | Credibilità per usi ad alta posta | Accettabile solo per esperimenti a basso rischio | Affidabile per uso dipartimentale o produzione limitata | Affidabile per lavoro ad alta posta, visibile o regolato, dove il fallimento costa caro |
| **Controposizionamento** | Se pricing, distribuzione, modello operativo o design organizzativo sono strutturalmente difficili da copiare per gli incumbent | Pricing, canale e modello operativo appaiono facili da copiare | Esiste una certa asimmetria, ma gli incumbent potrebbero allinearsi con sforzo | Copiare richiederebbe di cannibalizzare economia, sales motion, design organizzativo o base clienti esistente |

## 5. Ritmo

Nei mercati veloci, la difendibilità non è statica: va ricostruita continuamente. La qualità del founder conta solo quando si traduce in contatto con la realtà, velocità di shipping, capacità interna e onestà nel correggere la rotta. `Ritmo` misura se l'azienda possiede un motore di apprendimento abbastanza forte da allargare il gap mentre il mercato e il layer dei modelli continuano a evolvere.

| Metrica | Definizione breve | 0 | 3 | 5 |
| --- | --- | --- | --- | --- |
| **Prossimità agli utenti** | Quanto direttamente i founder restano in contatto con utenti e buyer | I founder imparano soprattutto da report di seconda mano | Contatto diretto regolare, ma non continuo | I founder sono in contatto costante e le decisioni chiave sono chiaramente tracciabili alla realtà osservata presso gli utenti |
| **Dall'evidenza al rilascio** | Velocità dal fatto appreso al cambiamento di prodotto rilasciato | Problemi evidenti restano irrisolti per mesi | I cambiamenti importanti arrivano in settimane | I cambiamenti importanti arrivano in giorni o poche settimane con loop di feedback stretti |
| **Capacità core interna** | Se la capacità cruciale risiede internamente nel team fondatore o nel team iniziale | Il progresso del core dipende molto da esterni o da capability mancanti | La maggior parte della capacità core è interna, con alcuni gap | Le capability di prodotto, tecniche e di dominio necessarie per migliorare il core sono saldamente in-house |
| **Adattamento onesto** | Disponibilità a cambiare in base alle evidenze invece che all'ego | Si continua a ripetere una mossa perdente nonostante le prove | Alcuni aggiustamenti basati sui dati, ma saltuari | Chiara storia di rifocalizzazione, repricing, ri-architettura o riposizionamento rapido quando la realtà lo impone |

## Interpretazione delle Fasce di Punteggio

| Punteggio totale | Interpretazione | Cosa significa di solito |
| --- | --- | --- |
| **0-20** | **Prigioniera o cosmetica** | Dolore debole, scelta debole, processo superficiale. L'azienda probabilmente sopravvive grazie a novità, contratti o inerzia, non a vera difendibilità. |
| **21-40** | **Utile ma esposta** | C'è un po' di valore, ma switching più facile o una migliore esecuzione altrove potrebbero rompere il business rapidamente. |
| **41-60** | **Reale ma sostituibile** | Il prodotto conta, ma il moat è incompleto. Spesso è un buon prodotto con asset compounding deboli o controllo sottile del workflow. |
| **61-80** | **Scelta e in consolidamento** | Forte preferenza volontaria, vera profondità nel workflow e almeno un'asimmetria che si accumula. Qui la difendibilità inizia a sembrare durevole. |
| **81-100** | **Eccezionalmente difendibile** | I clienti la sceglierebbero in un mercato a bassa frizione, il prodotto è profondo nel lavoro reale e i suoi vantaggi si accumulano più rapidamente di quanto i rivali possano copiare. Raro. |

## Come Usare Questa Rubrica

1. **Valuta partendo dalle prove, non dalla narrativa.** Usa call con clienti, note win-loss, comportamento di rinnovo, log di utilizzo, dati di implementazione, ticket di supporto, reference check e cronologia reale dei rilasci.
2. **Penalizza l'assenza di prove.** Se non riesci a difendere un punteggio alto con qualcosa di osservabile, non assegnarlo.
3. **Per le startup, usa realtà a piccolo campione, non vanity metric.** Continuazione dei pilot, referenze reali, persistenza d'uso e velocità di apprendimento dei founder contano. Waitlist, buzz social e feature AI generiche non contano.
4. **Per gli incumbent, sii spietato con l'economia da ostaggio.** Il fatturato non prova `Scelta`. Se la retention dipende da contratti, dati intrappolati, procurement doloroso o miseria di migrazione, il punteggio deve scendere.
5. **Fai il controllo utenti-vs-buyer.** Chiediti: **se il buyer economico rimuovesse questo prodotto domani, gli utenti finali combatterebbero per tenerlo?** Se no, non sovrastimare `Scelta`.
6. **Leggi il profilo, non solo il totale.**

| Pattern | Lettura |
| --- | --- |
| **Alto Dolore, bassa Scelta** | Problema reale, soluzione debole |
| **Alta Scelta, basso Processo** | Tool amato, ma moat sottile |
| **Alto Processo, basso Potere** | Prodotto ben integrato, ma moat ancora in formazione |
| **Alto Processo, bassa Scelta** | **Integrato ma risentito**; spesso è un segnale di ostaggio, non di forza |
| **Alto Potere, basso Ritmo** | Forte base installata, ma vulnerabile a un apprendimento più lento |

7. **Esegui il test acido dell'AI.** Chiediti: **se lo switching diventasse quasi gratuito il prossimo anno, o se i modelli diventassero 10x migliori, questa azienda guadagnerebbe forza o la perderebbe?** Le aziende forti di solito guadagnano. Quelle deboli si espongono.

## Test in una Riga

> **Se ogni cliente potesse andarsene gratis domani, questa azienda crescerebbe o si restringerebbe?**

Questo è ciò che il `F.U. Score` cerca di misurare.
