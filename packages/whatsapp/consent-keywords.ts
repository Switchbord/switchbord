// BORD-193: STOP/START keyword detection for inbound consent management.
//
// Pure function — no side effects, no I/O. The caller is responsible for
// persisting the corresponding consent_event row.
//
// Keyword lists are intentionally conservative: exact word match after
// trim()+toUpperCase(). Multi-word phrases like "NO PIU" are also supported.
// A `locale` hint may be passed but is currently informational only — every
// keyword is recognised regardless of locale so we stay forgiving for users
// who reply in a language other than their profile language.

const STOP_KEYWORDS: ReadonlySet<string> = new Set([
	// English (Meta-mandated)
	"STOP",
	"STOPALL",
	"UNSUBSCRIBE",
	"CANCEL",
	"END",
	"QUIT",
	"NO",
	// Italian
	"PARE",
	"BASTA",
	"FERMATI",
	"CANCELLA",
	"ANNULLA",
	"DISISCRIVITI",
	"FINE",
	"NO PIU",
	// Portuguese
	"SAIR",
	"CANCELAR",
	// Spanish
	"ALTO",
	"PARAR",
]);

const START_KEYWORDS: ReadonlySet<string> = new Set([
	// English
	"START",
	"UNSTOP",
	"SUBSCRIBE",
	"YES",
	// Italian
	"INIZIA",
	"ISCRIVIMI",
	// Portuguese
	"ENTRAR",
	"COMECAR",
	// Spanish
	"EMPEZAR",
	"SI",
]);

export type ConsentKeyword = "stop" | "start";

/**
 * Detect a consent keyword in an inbound message body.
 *
 * Matching rules:
 *   - trim() whitespace at both ends.
 *   - toUpperCase() to normalise casing.
 *   - Exact match against the keyword list (single-word or multi-word).
 *   - Returns null if the body contains anything else (e.g. "STOP please").
 *
 * @param body   Raw inbound message body.
 * @param locale Optional BCP-47 locale hint; currently unused (reserved).
 */
export const detectConsentKeyword = (
	body: string,
	// biome-ignore lint/correctness/noUnusedFunctionParameters: reserved for future locale-specific tuning
	locale?: string,
): ConsentKeyword | null => {
	if (typeof body !== "string") return null;
	const normalized = body.trim().toUpperCase();
	if (normalized.length === 0) return null;
	if (STOP_KEYWORDS.has(normalized)) return "stop";
	if (START_KEYWORDS.has(normalized)) return "start";
	return null;
};

/** Exposed for tests / diagnostics. */
export const consentKeywordLists = {
	stop: STOP_KEYWORDS,
	start: START_KEYWORDS,
} as const;
