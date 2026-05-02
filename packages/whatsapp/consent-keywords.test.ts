import { describe, expect, it } from "vitest";
import { consentKeywordLists, detectConsentKeyword } from "./consent-keywords";

describe("detectConsentKeyword", () => {
	// ── STOP keywords ────────────────────────────────────────────────────

	it("recognises English STOP", () => {
		expect(detectConsentKeyword("STOP")).toBe("stop");
	});

	it("recognises lowercase stop after normalisation", () => {
		expect(detectConsentKeyword("stop")).toBe("stop");
	});

	it("trims surrounding whitespace", () => {
		expect(detectConsentKeyword("  Stop  ")).toBe("stop");
	});

	it("recognises Italian NON CONTATTARMI", () => {
		expect(detectConsentKeyword("non contattarmi")).toBe("stop");
	});

	it("recognises NON CONTATTARMI with mixed case", () => {
		expect(detectConsentKeyword("Non Contattarmi")).toBe("stop");
	});

	// ── Removed keywords — must no longer trigger opt-out ────────────────

	it("does NOT treat plain NO as stop (false positive fix)", () => {
		expect(detectConsentKeyword("No")).toBeNull();
	});

	it("does NOT treat NO PIU as stop", () => {
		expect(detectConsentKeyword("no piu")).toBeNull();
	});

	it("does NOT treat STOPALL as stop (too aggressive)", () => {
		expect(detectConsentKeyword("STOPALL")).toBeNull();
	});

	it("does NOT treat UNSUBSCRIBE as stop", () => {
		expect(detectConsentKeyword("Unsubscribe")).toBeNull();
	});

	it("does NOT treat CANCEL as stop", () => {
		expect(detectConsentKeyword("CANCEL")).toBeNull();
	});

	it("does NOT treat BASTA as stop", () => {
		expect(detectConsentKeyword("BASTA")).toBeNull();
	});

	it("does NOT treat PARE as stop", () => {
		expect(detectConsentKeyword("pare")).toBeNull();
	});

	it("does NOT treat FINE as stop", () => {
		expect(detectConsentKeyword("fine")).toBeNull();
	});

	it("does NOT treat SAIR as stop", () => {
		expect(detectConsentKeyword("sair")).toBeNull();
	});

	it("does NOT treat SI as stop (it is a START keyword, not stop)", () => {
		expect(detectConsentKeyword("SI")).toBe("start");
	});

	// ── START keywords ────────────────────────────────────────────────────

	it("recognises START", () => {
		expect(detectConsentKeyword("START")).toBe("start");
	});

	it("recognises UNSTOP", () => {
		expect(detectConsentKeyword("unstop")).toBe("start");
	});

	it("recognises SUBSCRIBE", () => {
		expect(detectConsentKeyword("Subscribe")).toBe("start");
	});

	it("recognises YES", () => {
		expect(detectConsentKeyword("YES")).toBe("start");
	});

	it("recognises Italian INIZIA", () => {
		expect(detectConsentKeyword("inizia")).toBe("start");
	});

	it("recognises Portuguese ENTRAR", () => {
		expect(detectConsentKeyword("ENTRAR")).toBe("start");
	});

	// ── Edge cases ────────────────────────────────────────────────────────

	it("returns null for STOP with trailing text (not exact match)", () => {
		expect(detectConsentKeyword("STOP please")).toBeNull();
	});

	it("returns null for empty string", () => {
		expect(detectConsentKeyword("")).toBeNull();
	});

	it("returns null for whitespace only", () => {
		expect(detectConsentKeyword("   \n\t ")).toBeNull();
	});

	it("returns null for an arbitrary conversational message", () => {
		expect(detectConsentKeyword("Hello, I'd like to order")).toBeNull();
	});

	it("returns null for a typical Italian conversation reply", () => {
		expect(
			detectConsentKeyword(
				"Comunque offerte mare seconda settimana di giugno",
			),
		).toBeNull();
	});

	it("accepts a locale hint without changing behaviour", () => {
		expect(detectConsentKeyword("STOP", "it-IT")).toBe("stop");
		expect(detectConsentKeyword("START", "pt-BR")).toBe("start");
	});

	it("ignores non-string inputs", () => {
		// biome-ignore lint/suspicious/noExplicitAny: deliberately invalid input
		expect(detectConsentKeyword(undefined as any)).toBeNull();
		// biome-ignore lint/suspicious/noExplicitAny: deliberately invalid input
		expect(detectConsentKeyword(null as any)).toBeNull();
		// biome-ignore lint/suspicious/noExplicitAny: deliberately invalid input
		expect(detectConsentKeyword(123 as any)).toBeNull();
	});

	it("exposes the underlying keyword lists", () => {
		expect(consentKeywordLists.stop.has("STOP")).toBe(true);
		expect(consentKeywordLists.stop.has("NON CONTATTARMI")).toBe(true);
		expect(consentKeywordLists.stop.has("NO")).toBe(false);
		expect(consentKeywordLists.start.has("START")).toBe(true);
	});
});
