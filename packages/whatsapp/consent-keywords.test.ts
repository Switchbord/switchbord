import { describe, expect, it } from "vitest";
import { consentKeywordLists, detectConsentKeyword } from "./consent-keywords";

describe("detectConsentKeyword", () => {
	it("recognises English STOP", () => {
		expect(detectConsentKeyword("STOP")).toBe("stop");
	});

	it("recognises lowercase stop after normalisation", () => {
		expect(detectConsentKeyword("stop")).toBe("stop");
	});

	it("trims surrounding whitespace", () => {
		expect(detectConsentKeyword("  Stop  ")).toBe("stop");
	});

	it("recognises STOPALL", () => {
		expect(detectConsentKeyword("STOPALL")).toBe("stop");
	});

	it("recognises UNSUBSCRIBE", () => {
		expect(detectConsentKeyword("Unsubscribe")).toBe("stop");
	});

	it("recognises Italian PARE", () => {
		expect(detectConsentKeyword("pare")).toBe("stop");
	});

	it("recognises Italian BASTA", () => {
		expect(detectConsentKeyword("BASTA")).toBe("stop");
	});

	it("recognises Portuguese SAIR", () => {
		expect(detectConsentKeyword("sair")).toBe("stop");
	});

	it("recognises plain NO as stop", () => {
		expect(detectConsentKeyword("No")).toBe("stop");
	});

	it("recognises multi-word NO PIU", () => {
		expect(detectConsentKeyword("no piu")).toBe("stop");
	});

	it("recognises START", () => {
		expect(detectConsentKeyword("START")).toBe("start");
	});

	it("recognises UNSTOP", () => {
		expect(detectConsentKeyword("unstop")).toBe("start");
	});

	it("recognises SUBSCRIBE", () => {
		expect(detectConsentKeyword("Subscribe")).toBe("start");
	});

	it("recognises Italian INIZIA", () => {
		expect(detectConsentKeyword("inizia")).toBe("start");
	});

	it("recognises Portuguese ENTRAR", () => {
		expect(detectConsentKeyword("ENTRAR")).toBe("start");
	});

	it("returns null for mixed content containing STOP", () => {
		expect(detectConsentKeyword("STOP please")).toBeNull();
	});

	it("returns null for empty string", () => {
		expect(detectConsentKeyword("")).toBeNull();
	});

	it("returns null for whitespace only", () => {
		expect(detectConsentKeyword("   \n\t ")).toBeNull();
	});

	it("returns null for an arbitrary message", () => {
		expect(detectConsentKeyword("Hello, I'd like to order")).toBeNull();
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
		expect(consentKeywordLists.start.has("START")).toBe(true);
	});
});
