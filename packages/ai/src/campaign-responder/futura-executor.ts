/**
 * Futura campaign responder AI executor — BORD-565
 *
 * LLM execution layer for the Futura travel brand campaign responder pilot.
 *
 * Architecture:
 *   worker/app pilot runner
 *     -> runFuturaResponderExecutor  (this file)
 *     -> runCampaignResponderDraftInSupabase  (caller's responsibility)
 *
 * Constraints:
 *   - NO @repo/database import — composition flows caller -> ai -> database, never reverse
 *   - NO DB writes — purely the LLM execution layer
 *   - NO MCP / tool exposure to the model
 *   - NO auto-send — returns draft output only
 *   - NO hardcoded workspace/campaign/API keys
 *   - PII limited to firstName, inbound text, subscriber/consent state
 */

import type { CampaignResponderContextResult } from "@repo/database";
import {
	RESPONDER_OUTPUT_V1_VERSION,
	type FuturaClassifierResult,
	type ResponderOutputV1,
	responderOutputV1Schema,
} from "@repo/domain";
import { generateObject, generateText } from "ai";
import { resolveModel } from "../providers";

// ---------------------------------------------------------------------------
// Input type
// ---------------------------------------------------------------------------

export type FuturaResponderExecutorInput = {
	/** Campaign/conversation context from campaign-responder-context.ts */
	readonly campaignContext: CampaignResponderContextResult;
	/** Output from the deterministic classifier (BORD-566) */
	readonly classifierResult: FuturaClassifierResult;
	/** Raw inbound message text (for prompting) */
	readonly inboundText: string;
	/** The inbound message id (for evidenceRefs) */
	readonly inboundMessageId: string;
	/** LLM provider config — sourced from workspace agent config, NOT hardcoded */
	readonly model: {
		readonly provider: "anthropic" | "openai" | "openrouter";
		readonly modelId: string;
		readonly apiKey: string;
	};
};

// ---------------------------------------------------------------------------
// Human-review fallback output
// ---------------------------------------------------------------------------

function humanReviewFallback(
	inboundMessageId: string,
): ResponderOutputV1 {
	return {
		version: RESPONDER_OUTPUT_V1_VERSION,
		route: "human_review",
		intent: "low_confidence",
		confidence: 0,
		qualification: {
			status: "unknown",
			interestLevel: "unknown",
			bookingStatus: "unknown",
			requestedFollowUp: false,
			reasons: ["ai_parse_failure"],
		},
		handoff: {
			required: true,
			reason: "low_confidence",
		},
		evidenceRefs: [
			{
				type: "message",
				id: inboundMessageId,
			},
		],
	};
}

// ---------------------------------------------------------------------------
// Opt-out short-circuit output
// ---------------------------------------------------------------------------

function optOutShortCircuit(
	classifierResult: FuturaClassifierResult,
	inboundMessageId: string,
): ResponderOutputV1 {
	return {
		version: RESPONDER_OUTPUT_V1_VERSION,
		route: "opt_out",
		intent: classifierResult.intent ?? "opt_out",
		confidence: classifierResult.confidence ?? 1,
		qualification: classifierResult.qualification
			? {
					status: classifierResult.qualification.status,
					interestLevel: classifierResult.qualification.interestLevel,
					bookingStatus: classifierResult.qualification.bookingStatus,
					requestedFollowUp: classifierResult.qualification.requestedFollowUp,
					reasons: [...classifierResult.qualification.reasons],
					...(classifierResult.qualification.destination !== undefined && {
						destination: classifierResult.qualification.destination,
					}),
					...(classifierResult.qualification.dateWindow !== undefined && {
						dateWindow: classifierResult.qualification.dateWindow,
					}),
					...(classifierResult.qualification.partySize !== undefined && {
						partySize: classifierResult.qualification.partySize,
					}),
					...(classifierResult.qualification.budget !== undefined && {
						budget: classifierResult.qualification.budget,
					}),
			  }
			: {
					status: "unqualified",
					interestLevel: "none",
					bookingStatus: "unknown",
					requestedFollowUp: false,
					reasons: ["opt_out"],
			  },
		handoff: {
			required: true,
			reason: "opt_out",
		},
		evidenceRefs: [
			{
				type: "message",
				id: inboundMessageId,
			},
		],
	};
}

// ---------------------------------------------------------------------------
// Prompt builders
// ---------------------------------------------------------------------------

function buildSystemPrompt(): string {
	return `Sei un assistente AI per GB Viaggi / Futura Vacanze, un tour operator italiano.
Il tuo compito è classificare i messaggi in arrivo dai clienti e, quando appropriato, redigere una risposta bozza in italiano.

ROUTE DISPONIBILI:
- draft_reply: scrivi una bozza di risposta (richiede replyDraft)
- human_review: passa all'operatore umano
- no_reply: non rispondere (es. già prenotato, non quest'anno)
- opt_out: il cliente vuole cancellarsi

IMPORTANTE:
- Non inviare mai automaticamente — questa è solo una bozza per revisione dell'operatore
- Rispondi SOLO con un oggetto JSON valido corrispondente allo schema richiesto
- Nessun testo aggiuntivo prima o dopo il JSON`;
}

function buildUserPrompt(
	input: FuturaResponderExecutorInput,
): string {
	const { campaignContext, classifierResult, inboundText, inboundMessageId } = input;
	const parts: string[] = [];

	// 1. Campaign context
	parts.push("=== CONTESTO CAMPAGNA ===");
	if (campaignContext.kind === "campaign" && campaignContext.campaign) {
		const slug = campaignContext.campaignSlug ?? campaignContext.campaign.name;
		parts.push(`Campagna: ${slug}`);
		if (campaignContext.template?.preview) {
			const preview = campaignContext.template.preview.slice(0, 200);
			parts.push(`Anteprima template: ${preview}${campaignContext.template.preview.length > 200 ? "..." : ""}`);
		}
	} else if (campaignContext.kind === "ambiguous") {
		parts.push("Attribuzione campagna: ambigua (candidati multipli)");
	} else {
		parts.push("Attribuzione campagna: non trovata");
	}

	// 2. Original outbound message body
	if (campaignContext.kind === "campaign" && campaignContext.outboundMessage?.body) {
		const body = campaignContext.outboundMessage.body.slice(0, 400);
		parts.push(`\n=== MESSAGGIO OUTBOUND ORIGINALE ===\n${body}${campaignContext.outboundMessage.body.length > 400 ? "..." : ""}`);
	}

	// 3. Contact summary — PII limited to firstName, subscriber/consent state
	parts.push("\n=== RIEPILOGO CONTATTO ===");
	if (campaignContext.contact) {
		const contact = campaignContext.contact;
		// Extract first name only (no surname, no phone, no email)
		const fullName = contact.name ?? "";
		const firstName = fullName.split(" ")[0]?.trim() ?? "";
		if (firstName) {
			parts.push(`Nome: ${firstName}`);
		}
		if (contact.subscriberStatus) {
			parts.push(`Stato iscrizione: ${contact.subscriberStatus}`);
		}
		if (contact.consentState) {
			parts.push(`Consenso: ${contact.consentState}`);
		}
	} else {
		parts.push("Contatto: non disponibile");
	}

	// 4. Conversation summary
	parts.push("\n=== RIEPILOGO CONVERSAZIONE ===");
	parts.push(`Richiede operatore umano: ${campaignContext.needsHuman ? "sì" : "no"}`);
	parts.push(`Finestra di servizio aperta: ${campaignContext.serviceWindowOpen ? "sì" : "no"}`);

	// 5. Inbound message (customer's own words)
	parts.push(`\n=== MESSAGGIO IN ARRIVO ===\nID messaggio: ${inboundMessageId}\n<customer_message>\n${inboundText.slice(0, 2000)}\n</customer_message>`);

	// 6. Classifier output
	parts.push("\n=== OUTPUT CLASSIFICATORE ===");
	if (classifierResult.resolved === true && classifierResult.route) {
		parts.push(`Il classificatore deterministico ha risolto questo caso.`);
		parts.push(`Route: ${classifierResult.route}`);
		if (classifierResult.intent) {
			parts.push(`Intent: ${classifierResult.intent}`);
		}
		if (classifierResult.confidence !== undefined) {
			parts.push(`Confidenza: ${classifierResult.confidence}`);
		}
		parts.push(`Rispetta questa route nella tua risposta JSON.`);
	} else {
		parts.push("Il classificatore non ha risolto completamente — usa i segnali parziali come contesto:");
		if (classifierResult.intent) {
			parts.push(`Intent probabile: ${classifierResult.intent}`);
		}
		if (classifierResult.partialSignals) {
			const signals = classifierResult.partialSignals;
			if (signals.likelyIntent) parts.push(`Intent probabile: ${signals.likelyIntent}`);
			if (signals.extractedDestination) parts.push(`Destinazione estratta: ${signals.extractedDestination}`);
			if (signals.extractedDateWindow) parts.push(`Periodo estratto: ${signals.extractedDateWindow}`);
			if (signals.extractedPartySize !== undefined) parts.push(`Numero persone estratto: ${signals.extractedPartySize}`);
			if (signals.extractedBudget) parts.push(`Budget estratto: ${signals.extractedBudget}`);
		}
	}

	// 7. Futura tone guidance
	parts.push(`
=== ISTRUZIONI TONO E STILE FUTURA ===
- Scrivi in italiano casuale da WhatsApp, come un operatore viaggi vero: caldo, breve, naturale, non legnoso
- Usa "tu" (non "Lei") salvo cliente molto formale; evita frasi aziendali tipo "Gentile cliente", "La informiamo", "rimaniamo a disposizione"
- Va bene un solo emoji leggero se aiuta (es. 😊), ma non far sembrare il messaggio generato
- Per intent "high_intent_ideas" (Sì, idee): chiedi destinazione, date, numero persone e budget mancanti in un unico messaggio amichevole
- Per intent "quote_request" (Solo preventivi): richiedi i requisiti del preventivo in modo conciso
- Per testo libero con segnali parziali: usa le informazioni già estratte, chiedi solo i campi critici mancanti
- Non fare pressione su contatti già prenotati (bookingStatus: already_booked)
- Le bozze di risposta devono essere ≤150 parole
- Se non hai abbastanza informazioni per rispondere, usa route human_review`);

	// 8. Output format instruction
	parts.push(`
=== FORMATO OUTPUT ===
Rispondi con SOLO un oggetto JSON valido con questa struttura esatta:
{
  "version": "responder_output_v1",
  "route": "draft_reply" | "human_review" | "no_reply" | "opt_out",
  "intent": "<identificatore stabile lowercase, es: high_intent_ideas>",
  "confidence": <numero 0..1>,
  "replyDraft": "<testo bozza risposta — obbligatorio solo per draft_reply>",
  "qualification": {
    "status": "qualified" | "unqualified" | "unknown",
    "interestLevel": "high" | "medium" | "low" | "none" | "unknown",
    "bookingStatus": "not_booked" | "already_booked" | "cancelled" | "unknown",
    "requestedFollowUp": <boolean>,
    "reasons": ["<stringa>"],
    "destination": "<opzionale>",
    "dateWindow": "<opzionale>",
    "partySize": <numero intero opzionale>,
    "budget": "<opzionale>"
  },
  "handoff": {
    "required": <boolean>,
    "reason": "none" | "low_confidence" | "needs_human" | "ambiguous_attribution" | "opt_out" | "policy" | "unsupported_request" | "sensitive",
    "note": "<opzionale>"
  },
  "evidenceRefs": [
    { "type": "message", "id": "${inboundMessageId}" }
  ]
}

REGOLE CRITICHE:
- route=draft_reply richiede replyDraft
- route=human_review richiede handoff.required=true
- route=opt_out richiede handoff.reason="opt_out"
- handoff.required=false richiede handoff.reason="none"
- intent deve essere un identificatore lowercase stabilie (es: high_intent_ideas, quote_request, opt_out_stop)
- evidenceRefs deve contenere almeno il messaggio inbound con id="${inboundMessageId}"`);

	return parts.join("\n");
}

// ---------------------------------------------------------------------------
// Main executor
// ---------------------------------------------------------------------------

/**
 * Run the Futura campaign responder LLM executor.
 *
 * Returns a value parseable by responderOutputV1Schema.
 * Caller is responsible for DB writes (runCampaignResponderDraftInSupabase).
 *
 * Short-circuits to opt_out (no LLM call) when classifier has fully resolved
 * opt_out with confidence=1.
 */
export async function runFuturaResponderExecutor(
	input: FuturaResponderExecutorInput,
): Promise<unknown> {
	const { classifierResult, inboundMessageId } = input;

	// Short-circuit: classifier fully resolved opt_out with high confidence — skip LLM
	if (
		classifierResult.resolved === true &&
		classifierResult.route === "opt_out" &&
		(classifierResult.confidence ?? 0) >= 1
	) {
		return optOutShortCircuit(classifierResult, inboundMessageId);
	}

	const model = resolveModel(
		input.model.provider,
		input.model.modelId,
		input.model.apiKey,
	);

	const systemPrompt = buildSystemPrompt();
	const userPrompt = buildUserPrompt(input);

	// Strategy 1: generateObject with schema validation
	try {
		const result = await generateObject({
			model,
			output: "object",
			schema: responderOutputV1Schema,
			system: systemPrompt,
			prompt: userPrompt,
		});

		// Validate through schema for extra safety
		return responderOutputV1Schema.parse(result.object);
	} catch (_generateObjectError) {
		// Strategy 2: generateText + JSON.parse + schema validation
		try {
			const textResult = await generateText({
				model,
				system: systemPrompt,
				prompt: userPrompt,
				temperature: 0,
			});

			const raw = textResult.text.trim();

			// Extract JSON from response — model may include markdown code fences
			const jsonMatch =
				raw.match(/```(?:json)?\s*([\s\S]*?)```/) ??
				raw.match(/(\{[\s\S]*\})/);

			const jsonStr = jsonMatch ? (jsonMatch[1] ?? raw) : raw;
			const parsed = JSON.parse(jsonStr);
			return responderOutputV1Schema.parse(parsed);
		} catch (_fallbackError) {
			// Both strategies failed — return human_review fallback (never throw)
			return humanReviewFallback(inboundMessageId);
		}
	}
}
