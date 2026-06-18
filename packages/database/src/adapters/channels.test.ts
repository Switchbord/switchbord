import { describe, expect, it } from "vitest";
import { normalizeChannelE164 } from "./channels";

// The DB CHECK constraint channels_phone_number_e164_format requires
// ^\+[1-9]\d{1,14}$ (migration 20260523000000). Meta returns numbers in a
// human display format via display_phone_number, so normalization must strip
// spaces/dashes/parens before any channel write.
const E164 = /^\+[1-9]\d{1,14}$/;

describe("normalizeChannelE164", () => {
	it("normalizes the Meta display format that broke onboarding step 2", () => {
		// Regression: a Meta test number arriving as display format violated
		// channels_phone_number_e164_format on channel creation.
		const out = normalizeChannelE164("+1 555-654-7867");
		expect(out).toBe("+15556547867");
		expect(out && E164.test(out)).toBe(true);
	});

	it("strips spaces, dashes, parentheses and dots", () => {
		expect(normalizeChannelE164("+39 (068) 115-0355")).toBe("+390681150355");
		expect(normalizeChannelE164("+1.555.654.7867")).toBe("+15556547867");
	});

	it("adds a leading + when the input has none", () => {
		expect(normalizeChannelE164("390681150355")).toBe("+390681150355");
	});

	it("returns a valid E.164 string for already-canonical input", () => {
		expect(normalizeChannelE164("+390681150355")).toBe("+390681150355");
	});

	it("returns undefined for empty / nullish / non-numeric input", () => {
		expect(normalizeChannelE164(undefined)).toBeUndefined();
		expect(normalizeChannelE164(null)).toBeUndefined();
		expect(normalizeChannelE164("")).toBeUndefined();
		expect(normalizeChannelE164("   ")).toBeUndefined();
		expect(normalizeChannelE164("abc")).toBeUndefined();
	});

	it("rejects numbers that cannot be coerced into valid E.164", () => {
		// A number whose digits start with 0 (no country code) is invalid.
		expect(normalizeChannelE164("0681150355")).toBeUndefined();
		// Too long (>15 digits total).
		expect(normalizeChannelE164("+1234567890123456")).toBeUndefined();
	});

	it("never emits a non-digit character in the result", () => {
		const out = normalizeChannelE164("+1 (555) 654-7867 ext. 9");
		// All separators/letters stripped; ext digit folded in (best-effort).
		expect(out).toBe("+155565478679");
		expect(/[^+\d]/.test(out ?? "")).toBe(false);
	});
});
