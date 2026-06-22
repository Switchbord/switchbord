import { describe, expect, it } from "vitest";

import { redactMessageText } from "./gb-agent-connector-payload";

describe("redactMessageText", () => {
	it("redacts email addresses", () => {
		const result = redactMessageText("Scrivi a maria@example.com per info");
		expect(result).toContain("[redacted-email]");
		expect(result).not.toContain("maria@example.com");
	});

	it("redacts phone numbers in prose", () => {
		const result = redactMessageText("Chiamami al 340 646 2671 oppure +39 06 8115 0355");
		expect(result).toContain("[redacted-phone]");
		expect(result).not.toContain("340 646 2671");
		expect(result).not.toContain("06 8115 0355");
	});

	it("redacts bare 10-digit phone numbers", () => {
		const result = redactMessageText("Il mio numero è 3406462671");
		expect(result).toContain("[redacted-phone]");
		expect(result).not.toContain("3406462671");
	});

	it("redacts token assignments", () => {
		const result = redactMessageText("api_key=sk-12345abcde");
		expect(result).toContain("[redacted-token]");
		expect(result).not.toContain("sk-12345abcde");
	});

	// ── Regression: /book URL slugs must NOT be mangled ───────────────────
	// The slug "baia-santa-barbara-16-23-8-26-3ad-2604" contains digit-hyphen
	// sequences that match the old phone pattern \+?\d[\d\s().-]{7,}\d.
	// This destroyed checkout links in operator replies → activeInquiryUnsafe
	// false-positive → every Draft-with-me on a thread with sent /book links
	// failed with unsafe_active_inquiry_context.
	it("preserves gbviaggi.it/book/<slug> URLs with digit-hyphen sequences", () => {
		const body =
			"Ecco il preventivo:\nhttps://www.gbviaggi.it/book/baia-santa-barbara-16-23-8-26-3ad-2604\n\nE anche:\nhttps://www.gbviaggi.it/book/porto-rhoca-16-23-8-26-3ad-970";
		const result = redactMessageText(body);
		expect(result).toContain(
			"https://www.gbviaggi.it/book/baia-santa-barbara-16-23-8-26-3ad-2604",
		);
		expect(result).toContain(
			"https://www.gbviaggi.it/book/porto-rhoca-16-23-8-26-3ad-970",
		);
		expect(result).not.toContain("[redacted-phone]");
	});

	it("preserves /book URLs AND redacts phones in the same message", () => {
		const body =
			"Preventivo: https://www.gbviaggi.it/book/baia-santa-barbara-16-23-8-26-3ad-2604\nPer info chiama 340 646 2671";
		const result = redactMessageText(body);
		expect(result).toContain(
			"https://www.gbviaggi.it/book/baia-santa-barbara-16-23-8-26-3ad-2604",
		);
		expect(result).toContain("[redacted-phone]");
		expect(result).not.toContain("340 646 2671");
	});

	it("preserves /book URLs with child-age suffixes", () => {
		const body =
			"https://www.gbviaggi.it/book/porto-rhoca-9-16-8-26-2ad-2chd-7-11-970";
		const result = redactMessageText(body);
		expect(result).toContain(
			"https://www.gbviaggi.it/book/porto-rhoca-9-16-8-26-2ad-2chd-7-11-970",
		);
		expect(result).not.toContain("[redacted-phone]");
	});

	it("preserves ISO timestamps (not redacted as phones)", () => {
		const body = "Message at 2026-06-22T10:40:38+00:00";
		const result = redactMessageText(body);
		expect(result).toContain("2026-06-22T10:40:38+00:00");
		expect(result).not.toContain("[redacted-phone]");
	});
});
