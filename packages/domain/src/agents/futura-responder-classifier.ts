/**
 * Deterministic Futura reply classifier.
 *
 * Pure, stateless, side-effect-free function.
 * No DB calls, no LLM calls, no external services.
 *
 * Used by the AI executor (BORD-565) to classify obvious cases
 * before (and in some cases instead of) calling an LLM.
 */

// ---------------------------------------------------------------------------
// Input / Result types
// ---------------------------------------------------------------------------

export type FuturaClassifierInput = {
	/** The raw inbound text from the customer (trimmed, may be empty for button-only replies). */
	readonly replyText: string;
	/** Button payload if the customer tapped a quick-reply button. */
	readonly buttonPayload?: string | null;
	/** Whether the contact is already marked as opted-out in the DB. */
	readonly isOptedOut?: boolean;
};

export type FuturaClassifierResult = {
	/**
	 * true  = classifier resolved this case fully; AI executor should use this
	 *         result directly.
	 * false = classifier found partial signals but needs LLM to complete.
	 */
	readonly resolved: boolean;
	/** When resolved=true, maps directly to ResponderOutputV1.route. */
	readonly route?: "draft_reply" | "human_review" | "no_reply" | "opt_out";
	/** Stable lowercase identifier, e.g. "opt_out_stop", "high_intent_ideas". */
	readonly intent?: string;
	/** 0..1 */
	readonly confidence?: number;
	/** When resolved=true, maps to ResponderOutputV1.qualification. */
	readonly qualification?: {
		readonly status: "qualified" | "unqualified" | "unknown";
		readonly interestLevel: "high" | "medium" | "low" | "none" | "unknown";
		readonly bookingStatus:
			| "not_booked"
			| "already_booked"
			| "cancelled"
			| "unknown";
		readonly requestedFollowUp: boolean;
		readonly reasons: readonly string[];
		readonly destination?: string;
		readonly dateWindow?: string;
		readonly partySize?: number;
		readonly budget?: string;
	};
	/** When resolved=false, partial signals passed to the LLM as context. */
	readonly partialSignals?: {
		readonly likelyIntent?: string;
		readonly extractedDestination?: string;
		readonly extractedDateWindow?: string;
		readonly extractedPartySize?: number;
		readonly extractedBudget?: string;
	};
};

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** Converts first char to uppercase, rest to lowercase. */
function toTitleCase(str: string): string {
	if (!str) return str;
	return str.charAt(0).toUpperCase() + str.slice(1).toLowerCase();
}

// ---------------------------------------------------------------------------
// Rule 1 — Opt-out patterns
// ---------------------------------------------------------------------------

/**
 * Italian and English opt-out keywords.
 * Multi-word phrases listed before single-word alternatives so that the
 * alternation tries them first.
 */
const OPT_OUT_TEXT_RE =
	/\b(non\s+contattarmi|non\s+contattare|cancellami|rimuovimi|fermati|blocca|stop)\b/i;

// ---------------------------------------------------------------------------
// Rule 2 — "Sì, idee" (high intent ideas)
// ---------------------------------------------------------------------------

/** Text is exactly (case-insensitive) "Sì, idee" or "Si, idee". */
const SI_IDEE_TEXT_RE = /^s[iì],?\s*idee$/i;

// ---------------------------------------------------------------------------
// Rule 3 — "Solo preventivi" (quote request)
// ---------------------------------------------------------------------------

const SOLO_PREVENTIVI_TEXT_RE = /^solo\s+preventivi$/i;

// ---------------------------------------------------------------------------
// Rule 4 — "Quest'anno no" (not this year / nurture)
// ---------------------------------------------------------------------------

/**
 * Matches:
 *   quest'anno no | quest anno no | questanno no
 *   no quest'anno | no quest anno | no questanno
 */
const NOT_THIS_YEAR_TEXT_RE =
	/\bquest['\u2019\s]?anno\s+no\b|\bno\s+quest['\u2019\s]?anno\b/i;

// ---------------------------------------------------------------------------
// Rule 5 — Already booked
// ---------------------------------------------------------------------------

/**
 * Whole-word "prenotato" and common phrases; also handles "già" with/without accent.
 */
const ALREADY_BOOKED_TEXT_RE =
	/ho\s+gi[aà]\s+prenotato|ho\s+prenotato|gi[aà]\s+prenotato|already\s+booked|\bprenotato\b/i;

// ---------------------------------------------------------------------------
// Rule 6 — Destination extraction
// ---------------------------------------------------------------------------

const DESTINATIONS = [
	"Egitto",
	"Sharm",
	"Grecia",
	"Turchia",
	"Maldive",
	"Canarie",
	"Cuba",
	"Messico",
	"Bali",
	"Sardegna",
	"Sicilia",
	"Puglia",
	"Costiera",
	"Amalfitana",
	"Kenya",
	"Tanzania",
	"Zanzibar",
	"Dubai",
	"Tenerife",
	"Caraibi",
	"Croazia",
	"Montenegro",
	"Spagna",
	"Portogallo",
	"Marocco",
	"Tunisia",
	"Giordania",
	"Oman",
	"Florida",
	"Thailandia",
	"Vietnam",
	"Costarica",
] as const;

const DESTINATION_RE = new RegExp(`\\b(${DESTINATIONS.join("|")})\\b`, "i");

// ---------------------------------------------------------------------------
// Rule 7 — Party size extraction
// ---------------------------------------------------------------------------

/** Ordered from most-specific to least-specific to avoid false positives. */
const PARTY_SIZE_PATTERNS: ReadonlyArray<RegExp> = [
	/\b(\d+)\s+persone\b/i,
	/\b(\d+)\s+adulti\b/i,
	/\bfamiglia\s+di\s+(\d+)\b/i,
	/\bsiamo\s+in\s+(\d+)\b/i,
	/\b(\d+)\s+pax\b/i,
	/\bper\s+(\d+)\b/i,
	/\bin\s+(\d+)\b/i,
];

// ---------------------------------------------------------------------------
// Rule 8 — Date window extraction
// ---------------------------------------------------------------------------

/**
 * Ranges listed before individual months so they are preferred when both
 * could match (e.g. "luglio-agosto" before "luglio").
 */
const DATE_WINDOW_RE = new RegExp(
	[
		"luglio-agosto",
		"agosto-settembre",
		"gennaio",
		"febbraio",
		"marzo",
		"aprile",
		"maggio",
		"giugno",
		"luglio",
		"agosto",
		"settembre",
		"ottobre",
		"novembre",
		"dicembre",
		"estate",
		"autunno",
		"inverno",
		"primavera",
		"natale",
		"capodanno",
		"pasqua",
	]
		.map((t) => `\\b${t}\\b`)
		.join("|"),
	"i",
);

// ---------------------------------------------------------------------------
// Classifier
// ---------------------------------------------------------------------------

/**
 * Deterministic, pure classifier for Futura campaign reply messages.
 *
 * @param input - Customer reply data (text + optional button payload + opt-out flag)
 * @returns Classification result with resolved flag, route, intent, confidence,
 *          qualification, and/or partialSignals.
 */
export function classifyFuturaReply(
	input: FuturaClassifierInput,
): FuturaClassifierResult {
	const { isOptedOut, buttonPayload } = input;
	const text = input.replyText.trim();
	const payload = buttonPayload ?? "";

	// ----- Rule 1: Opt-out -----------------------------------------------

	if (isOptedOut === true) {
		return {
			resolved: true,
			route: "opt_out",
			intent: "already_opted_out",
			confidence: 1.0,
		};
	}

	if (OPT_OUT_TEXT_RE.test(text)) {
		return {
			resolved: true,
			route: "opt_out",
			intent: "opt_out_stop",
			confidence: 1.0,
		};
	}

	if (payload === "btn_stop" || /opt_out|unsubscribe/.test(payload)) {
		return {
			resolved: true,
			route: "opt_out",
			intent: "opt_out_button",
			confidence: 1.0,
		};
	}

	// ----- Rule 2: "Sì, idee" --------------------------------------------

	if (/si_idee|si_idea/.test(payload) || SI_IDEE_TEXT_RE.test(text)) {
		return {
			resolved: false,
			route: "draft_reply",
			intent: "high_intent_ideas",
			confidence: 0.9,
			qualification: {
				status: "qualified",
				interestLevel: "high",
				bookingStatus: "unknown",
				requestedFollowUp: true,
				reasons: [],
			},
		};
	}

	// ----- Rule 3: "Solo preventivi" -------------------------------------

	if (
		/solo_preventivi|preventivi/.test(payload) ||
		SOLO_PREVENTIVI_TEXT_RE.test(text)
	) {
		return {
			resolved: false,
			route: "draft_reply",
			intent: "quote_request",
			confidence: 0.85,
			qualification: {
				status: "qualified",
				interestLevel: "high",
				bookingStatus: "unknown",
				requestedFollowUp: false,
				reasons: [],
			},
		};
	}

	// ----- Rule 4: "Quest'anno no" / nurture -----------------------------

	if (
		/questanno_no|no_quest/.test(payload) ||
		NOT_THIS_YEAR_TEXT_RE.test(text)
	) {
		return {
			resolved: true,
			route: "no_reply",
			intent: "not_this_year",
			confidence: 0.95,
			qualification: {
				status: "unqualified",
				interestLevel: "low",
				bookingStatus: "unknown",
				requestedFollowUp: false,
				reasons: [],
			},
		};
	}

	// ----- Rule 5: Already booked ----------------------------------------

	if (ALREADY_BOOKED_TEXT_RE.test(text)) {
		return {
			resolved: true,
			route: "no_reply",
			intent: "already_booked",
			confidence: 0.9,
			qualification: {
				status: "unqualified",
				interestLevel: "none",
				bookingStatus: "already_booked",
				requestedFollowUp: false,
				reasons: [],
			},
		};
	}

	// ----- Rules 6–8: partial signal extraction (text only) --------------

	if (!text) {
		// Rule 10: empty input with no useful payload
		return { resolved: false, intent: "unknown" };
	}

	// Rule 6: destination
	const destMatch = DESTINATION_RE.exec(text);
	const extractedDestination = destMatch
		? toTitleCase(destMatch[1])
		: undefined;

	// Rule 7: party size
	let extractedPartySize: number | undefined;
	for (const pattern of PARTY_SIZE_PATTERNS) {
		const m = pattern.exec(text);
		if (m) {
			// The capturing group may be index 1 or index 2 depending on pattern order
			const raw = m[1] ?? m[2];
			if (raw !== undefined) {
				const n = parseInt(raw, 10);
				if (!Number.isNaN(n) && n > 0) {
					extractedPartySize = n;
					break;
				}
			}
		}
	}

	// Rule 8: date window
	const dateMatch = DATE_WINDOW_RE.exec(text);
	const extractedDateWindow = dateMatch ? toTitleCase(dateMatch[0]) : undefined;

	// Rule 9: free-text with or without signals
	const hasSignals =
		extractedDestination !== undefined ||
		extractedPartySize !== undefined ||
		extractedDateWindow !== undefined;

	if (hasSignals) {
		const partialSignals: FuturaClassifierResult["partialSignals"] = {
			...(extractedDestination !== undefined && { extractedDestination }),
			...(extractedDateWindow !== undefined && { extractedDateWindow }),
			...(extractedPartySize !== undefined && { extractedPartySize }),
		};
		return {
			resolved: false,
			intent: "free_text_inquiry",
			partialSignals,
		};
	}

	return { resolved: false, intent: "unknown" };
}
