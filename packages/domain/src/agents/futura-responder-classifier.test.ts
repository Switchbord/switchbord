import { describe, expect, it } from "vitest";
import {
	classifyFuturaReply,
	type FuturaClassifierInput,
} from "./futura-responder-classifier";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function classify(input: FuturaClassifierInput) {
	return classifyFuturaReply(input);
}

function text(replyText: string) {
	return classify({ replyText });
}

function btn(buttonPayload: string, replyText = "") {
	return classify({ replyText, buttonPayload });
}

// ---------------------------------------------------------------------------
// Rule 1 — Opt-out
// ---------------------------------------------------------------------------

describe("Rule 1: opt-out", () => {
	it("isOptedOut=true → already_opted_out (resolved, opt_out)", () => {
		const result = classify({ replyText: "ciao", isOptedOut: true });
		expect(result.resolved).toBe(true);
		expect(result.route).toBe("opt_out");
		expect(result.intent).toBe("already_opted_out");
		expect(result.confidence).toBe(1.0);
	});

	it("isOptedOut=true even when text is empty", () => {
		const result = classify({ replyText: "", isOptedOut: true });
		expect(result.resolved).toBe(true);
		expect(result.route).toBe("opt_out");
		expect(result.intent).toBe("already_opted_out");
	});

	it('"STOP" → opt_out_stop', () => {
		const result = text("STOP");
		expect(result.resolved).toBe(true);
		expect(result.route).toBe("opt_out");
		expect(result.intent).toBe("opt_out_stop");
		expect(result.confidence).toBe(1.0);
	});

	it('"stop" (lowercase) → opt_out_stop', () => {
		expect(text("stop").intent).toBe("opt_out_stop");
	});

	it('"Stop" (mixed case) → opt_out_stop', () => {
		expect(text("Stop").intent).toBe("opt_out_stop");
	});

	it('"BLOCCA" alone does NOT trigger opt-out (booking verb — false positive risk)', () => {
		// "blocca" by itself means "hold/book" in Italian travel context — must not opt-out
		expect(text("BLOCCA").route).not.toBe("opt_out");
	});

	it('"NON CONTATTARE" → opt_out_stop', () => {
		expect(text("NON CONTATTARE").intent).toBe("opt_out_stop");
	});

	it('"Non contattarmi" → opt_out_stop', () => {
		const result = text("Non contattarmi");
		expect(result.resolved).toBe(true);
		expect(result.route).toBe("opt_out");
		expect(result.intent).toBe("opt_out_stop");
	});

	it('"CANCELLAMI" → opt_out_stop', () => {
		expect(text("CANCELLAMI").intent).toBe("opt_out_stop");
	});

	it('"RIMUOVIMI" → opt_out_stop', () => {
		expect(text("RIMUOVIMI").intent).toBe("opt_out_stop");
	});

	it('"FERMATI" alone does NOT trigger opt-out (conversational pause — false positive risk)', () => {
		// "fermati" means "hold on / wait" in Italian — must not opt-out casual speech
		expect(text("FERMATI").route).not.toBe("opt_out");
	});

	it("phrase containing STOP word → opt_out_stop", () => {
		expect(text("per favore STOP").intent).toBe("opt_out_stop");
	});

	it('buttonPayload="btn_stop" → opt_out_button', () => {
		const result = btn("btn_stop");
		expect(result.resolved).toBe(true);
		expect(result.route).toBe("opt_out");
		expect(result.intent).toBe("opt_out_button");
		expect(result.confidence).toBe(1.0);
	});

	it('buttonPayload is exactly "opt_out" → opt_out_button', () => {
		const result = btn("opt_out");
		expect(result.intent).toBe("opt_out_button");
	});

	it('buttonPayload is exactly "unsubscribe" → opt_out_button', () => {
		const result = btn("unsubscribe");
		expect(result.intent).toBe("opt_out_button");
	});

	it("buttonPayload substring containing opt_out does NOT trigger opt-out (false positive guard)", () => {
		// "no_opt_out_needed" contains "opt_out" but is not an exact match
		const result = btn("no_opt_out_needed");
		expect(result.route).not.toBe("opt_out");
	});

	it("buttonPayload substring containing unsubscribe does NOT trigger opt-out (false positive guard)", () => {
		const result = btn("newsletter_unsubscribe_promo");
		expect(result.route).not.toBe("opt_out");
	});

	it('"blocca quella data" is NOT an opt-out (blocca = booking verb)', () => {
		// "blocca" means "hold/book" in travel context — must not silence a lead
		const result = text("blocca quella data per me");
		expect(result.route).not.toBe("opt_out");
	});

	it('"fermati un attimo" is NOT an opt-out (fermati = conversational pause)', () => {
		// "fermati" used mid-conversation means "hold on a sec" not unsubscribe
		const result = text("fermati un attimo, ci penso");
		expect(result.route).not.toBe("opt_out");
	});

	it("isOptedOut takes priority over text content", () => {
		// Even if text says something harmless, isOptedOut=true always wins
		const result = classify({
			replyText: "Sì, idee",
			isOptedOut: true,
		});
		expect(result.intent).toBe("already_opted_out");
	});
});

// ---------------------------------------------------------------------------
// Rule 2 — "Sì, idee" (high intent ideas)
// ---------------------------------------------------------------------------

describe('Rule 2: "Sì, idee" button / text', () => {
	it('"Sì, idee" exact text → high_intent_ideas (resolved=false, route=draft_reply)', () => {
		const result = text("Sì, idee");
		expect(result.resolved).toBe(false);
		expect(result.route).toBe("draft_reply");
		expect(result.intent).toBe("high_intent_ideas");
		expect(result.confidence).toBe(0.9);
		expect(result.qualification?.status).toBe("qualified");
		expect(result.qualification?.interestLevel).toBe("high");
		expect(result.qualification?.requestedFollowUp).toBe(true);
	});

	it('"Si, idee" (no accent) → high_intent_ideas', () => {
		expect(text("Si, idee").intent).toBe("high_intent_ideas");
	});

	it('"SI, IDEE" (uppercase) → high_intent_ideas', () => {
		expect(text("SI, IDEE").intent).toBe("high_intent_ideas");
	});

	it('"sì idee" (no comma) → high_intent_ideas', () => {
		expect(text("sì idee").intent).toBe("high_intent_ideas");
	});

	it('buttonPayload="btn_si_idee" → high_intent_ideas (resolved=false)', () => {
		const result = btn("btn_si_idee");
		expect(result.resolved).toBe(false);
		expect(result.intent).toBe("high_intent_ideas");
	});

	it('buttonPayload contains "si_idea" → high_intent_ideas', () => {
		expect(btn("si_idea_vacanza").intent).toBe("high_intent_ideas");
	});

	it("resolved=false means AI executor should call LLM for draft", () => {
		const result = btn("btn_si_idee");
		expect(result.resolved).toBe(false);
	});
});

// ---------------------------------------------------------------------------
// Rule 3 — "Solo preventivi" (quote request)
// ---------------------------------------------------------------------------

describe('Rule 3: "Solo preventivi" button / text', () => {
	it('"Solo preventivi" exact text → quote_request (resolved=false, route=draft_reply)', () => {
		const result = text("Solo preventivi");
		expect(result.resolved).toBe(false);
		expect(result.route).toBe("draft_reply");
		expect(result.intent).toBe("quote_request");
		expect(result.confidence).toBe(0.85);
		expect(result.qualification?.status).toBe("qualified");
		expect(result.qualification?.interestLevel).toBe("high");
	});

	it('"SOLO PREVENTIVI" (uppercase) → quote_request', () => {
		expect(text("SOLO PREVENTIVI").intent).toBe("quote_request");
	});

	it('"solo preventivi" (lowercase) → quote_request', () => {
		expect(text("solo preventivi").intent).toBe("quote_request");
	});

	it('buttonPayload contains "solo_preventivi" → quote_request', () => {
		expect(btn("btn_solo_preventivi").intent).toBe("quote_request");
	});

	it('buttonPayload contains "preventivi" → quote_request', () => {
		expect(btn("preventivi_futura").intent).toBe("quote_request");
	});
});

// ---------------------------------------------------------------------------
// Rule 4 — "Quest'anno no" / nurture
// ---------------------------------------------------------------------------

describe('Rule 4: "Quest\'anno no" / nurture', () => {
	it('"Quest\'anno no" → not_this_year (resolved=true, route=no_reply)', () => {
		const result = text("Quest'anno no");
		expect(result.resolved).toBe(true);
		expect(result.route).toBe("no_reply");
		expect(result.intent).toBe("not_this_year");
		expect(result.confidence).toBe(0.95);
		expect(result.qualification?.status).toBe("unqualified");
		expect(result.qualification?.interestLevel).toBe("low");
	});

	it('"quest anno no" (no apostrophe) → not_this_year', () => {
		expect(text("quest anno no").intent).toBe("not_this_year");
	});

	it('"Quest\u2019anno no" (right single quote) → not_this_year', () => {
		// U+2019 RIGHT SINGLE QUOTATION MARK
		expect(text("Quest\u2019anno no").intent).toBe("not_this_year");
	});

	it('"no quest\'anno" (reversed) → not_this_year', () => {
		expect(text("no quest'anno").intent).toBe("not_this_year");
	});

	it('"QUEST\'ANNO NO" (uppercase) → not_this_year', () => {
		expect(text("QUEST'ANNO NO").intent).toBe("not_this_year");
	});

	it('buttonPayload contains "questanno_no" → not_this_year', () => {
		expect(btn("questanno_no").intent).toBe("not_this_year");
	});

	it('buttonPayload contains "no_quest" → not_this_year', () => {
		expect(btn("no_quest_anno").intent).toBe("not_this_year");
	});
});

// ---------------------------------------------------------------------------
// Rule 5 — Already booked
// ---------------------------------------------------------------------------

describe("Rule 5: already booked", () => {
	it('"Ho già prenotato" → already_booked (resolved=true, route=no_reply)', () => {
		const result = text("Ho già prenotato");
		expect(result.resolved).toBe(true);
		expect(result.route).toBe("no_reply");
		expect(result.intent).toBe("already_booked");
		expect(result.confidence).toBe(0.9);
		expect(result.qualification?.bookingStatus).toBe("already_booked");
		expect(result.qualification?.interestLevel).toBe("none");
	});

	it('"ho gia prenotato" (no accent on già) → already_booked', () => {
		expect(text("ho gia prenotato").intent).toBe("already_booked");
	});

	it('"Ho prenotato" → already_booked', () => {
		expect(text("Ho prenotato").intent).toBe("already_booked");
	});

	it('"già prenotato" → already_booked', () => {
		expect(text("già prenotato").intent).toBe("already_booked");
	});

	it('"already booked" (English) → already_booked', () => {
		expect(text("already booked").intent).toBe("already_booked");
	});

	it('"prenotato" as whole word → already_booked', () => {
		expect(text("prenotato").intent).toBe("already_booked");
	});
});

// ---------------------------------------------------------------------------
// Rule 6 — Destination extraction
// ---------------------------------------------------------------------------

describe("Rule 6: destination extraction", () => {
	it("detects Sharm", () => {
		const result = text("Vorrei andare a Sharm");
		expect(result.partialSignals?.extractedDestination).toBe("Sharm");
	});

	it("detects Egitto", () => {
		expect(
			text("mi piacerebbe l'Egitto").partialSignals?.extractedDestination,
		).toBe("Egitto");
	});

	it("detects Grecia", () => {
		expect(
			text("Grecia per l'estate").partialSignals?.extractedDestination,
		).toBe("Grecia");
	});

	it("detects Maldive", () => {
		expect(
			text("Maldive sarebbe il sogno").partialSignals?.extractedDestination,
		).toBe("Maldive");
	});

	it("detects Zanzibar", () => {
		expect(
			text("Zanzibar o Tanzania").partialSignals?.extractedDestination,
		).toBe("Zanzibar");
	});

	it("normalises case to title-case", () => {
		expect(text("GRECIA").partialSignals?.extractedDestination).toBe("Grecia");
	});
});

// ---------------------------------------------------------------------------
// Rule 7 — Party size extraction
// ---------------------------------------------------------------------------

describe("Rule 7: party size extraction", () => {
	it("2 persone", () => {
		expect(text("siamo 2 persone").partialSignals?.extractedPartySize).toBe(2);
	});

	it("3 adulti", () => {
		expect(text("veniamo in 3 adulti").partialSignals?.extractedPartySize).toBe(
			3,
		);
	});

	it("famiglia di 4", () => {
		expect(text("famiglia di 4").partialSignals?.extractedPartySize).toBe(4);
	});

	it("in 5", () => {
		expect(text("saremo in 5").partialSignals?.extractedPartySize).toBe(5);
	});

	it("per 2", () => {
		expect(
			text("vorrei un preventivo per 2").partialSignals?.extractedPartySize,
		).toBe(2);
	});

	it("siamo in 3", () => {
		expect(text("siamo in 3").partialSignals?.extractedPartySize).toBe(3);
	});

	it("4 pax", () => {
		expect(text("siamo 4 pax").partialSignals?.extractedPartySize).toBe(4);
	});
});

// ---------------------------------------------------------------------------
// Rule 8 — Date window extraction
// ---------------------------------------------------------------------------

describe("Rule 8: date window extraction", () => {
	it("luglio", () => {
		const result = text("a luglio sarebbe perfetto");
		expect(result.partialSignals?.extractedDateWindow).toBe("Luglio");
	});

	it("agosto", () => {
		expect(text("in agosto").partialSignals?.extractedDateWindow).toBe(
			"Agosto",
		);
	});

	it("estate", () => {
		expect(text("per l'estate").partialSignals?.extractedDateWindow).toBe(
			"Estate",
		);
	});

	it("Natale", () => {
		expect(text("sotto Natale").partialSignals?.extractedDateWindow).toBe(
			"Natale",
		);
	});

	it("Capodanno", () => {
		expect(text("per Capodanno").partialSignals?.extractedDateWindow).toBe(
			"Capodanno",
		);
	});

	it("Pasqua", () => {
		expect(text("a Pasqua").partialSignals?.extractedDateWindow).toBe("Pasqua");
	});

	it("luglio-agosto range", () => {
		// The range form should be preferred over the single-month match
		const result = text("luglio-agosto");
		expect(result.partialSignals?.extractedDateWindow).toBe("Luglio-agosto");
	});
});

// ---------------------------------------------------------------------------
// Rule 9 — Free-text with signals / no signals
// ---------------------------------------------------------------------------

describe("Rule 9: free-text inquiry", () => {
	it("full golden case: Sharm + luglio + 2 persone → free_text_inquiry with all signals", () => {
		const result = text("Vorrei andare a Sharm a luglio per 2 persone");
		expect(result.resolved).toBe(false);
		expect(result.intent).toBe("free_text_inquiry");
		expect(result.partialSignals?.extractedDestination).toBe("Sharm");
		expect(result.partialSignals?.extractedDateWindow).toBe("Luglio");
		expect(result.partialSignals?.extractedPartySize).toBe(2);
	});

	it("free text with only destination → free_text_inquiry", () => {
		const result = text("Mi interessa la Grecia");
		expect(result.resolved).toBe(false);
		expect(result.intent).toBe("free_text_inquiry");
		expect(result.partialSignals?.extractedDestination).toBe("Grecia");
		expect(result.partialSignals?.extractedPartySize).toBeUndefined();
		expect(result.partialSignals?.extractedDateWindow).toBeUndefined();
	});

	it("free text with no signals → unknown", () => {
		const result = text("Ciao, grazie!");
		expect(result.resolved).toBe(false);
		expect(result.intent).toBe("unknown");
		expect(result.partialSignals).toBeUndefined();
	});
});

// ---------------------------------------------------------------------------
// Rule 10 — Empty input
// ---------------------------------------------------------------------------

describe("Rule 10: empty input", () => {
	it("empty replyText + no button → unknown, resolved=false", () => {
		const result = text("");
		expect(result.resolved).toBe(false);
		expect(result.intent).toBe("unknown");
	});

	it("whitespace-only replyText + no button → unknown", () => {
		const result = classify({ replyText: "   " });
		expect(result.resolved).toBe(false);
		expect(result.intent).toBe("unknown");
	});
});

// ---------------------------------------------------------------------------
// Structural / type checks
// ---------------------------------------------------------------------------

describe("structural invariants", () => {
	it("resolved=true results never have partialSignals", () => {
		const cases: FuturaClassifierInput[] = [
			{ replyText: "STOP" },
			{ replyText: "Quest'anno no" },
			{ replyText: "Ho già prenotato" },
			{ replyText: "", isOptedOut: true },
		];
		for (const c of cases) {
			const r = classify(c);
			expect(r.resolved, `failed for: ${JSON.stringify(c)}`).toBe(true);
			expect(r.partialSignals).toBeUndefined();
		}
	});

	it("opt-out results always have route=opt_out and confidence=1.0", () => {
		const cases: FuturaClassifierInput[] = [
			{ replyText: "STOP" },
			{ replyText: "NON CONTATTARMI" },
			{ replyText: "", buttonPayload: "btn_stop" },
			{ replyText: "ciao", isOptedOut: true },
		];
		for (const c of cases) {
			const r = classify(c);
			expect(r.route, `failed for: ${JSON.stringify(c)}`).toBe("opt_out");
			expect(r.confidence, `failed for: ${JSON.stringify(c)}`).toBe(1.0);
		}
	});

	it("null buttonPayload is treated as absent", () => {
		const result = classify({ replyText: "Ciao", buttonPayload: null });
		expect(result.intent).toBe("unknown");
	});

	it("function is pure — same input always produces same output", () => {
		const input: FuturaClassifierInput = {
			replyText: "Vorrei andare a Sharm a luglio per 2 persone",
		};
		const r1 = classify(input);
		const r2 = classify(input);
		expect(r1).toEqual(r2);
	});
});
