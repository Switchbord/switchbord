import { describe, expect, it } from "vitest";
import { matchKnownPhone, validKnownPhoneInput } from "./known-phone.mjs";

const target = {
	wabaId: "11",
	phoneId: "22",
	expectedNumber: "+39 0123 456789",
};
const row = { id: "22", displayPhoneNumber: "390123456789" };
const result = (phones: unknown, wabaId = "11") =>
	matchKnownPhone(target, { wabaId, phones });

describe("known phone identity", () => {
	it("requires all three values, numeric IDs and an international number", () => {
		expect(validKnownPhoneInput(target)).toBe(true);
		for (const field of ["wabaId", "phoneId", "expectedNumber"])
			expect(validKnownPhoneInput({ ...target, [field]: "" })).toBe(false);
		for (const value of [
			"abc+39 0123456789",
			"39 0123456789",
			"+0123456789",
			"+39+0123456789",
			"+390123456789 ext 1",
		])
			expect(validKnownPhoneInput({ ...target, expectedNumber: value })).toBe(
				false,
			);
		expect(validKnownPhoneInput({ ...target, wabaId: "11/phones" })).toBe(
			false,
		);
		expect(matchKnownPhone({}, null)).toBe("invalid_input");
	});
	it("matches the ID and full international digits; an Italian leading zero is significant", () => {
		expect(result([row])).toBe("match");
		expect(
			result([{ ...row, displayPhoneNumber: "\u200e+39 (0123) 456-789" }]),
		).toBe("match");
		expect(result([{ ...row, displayPhoneNumber: "+39 123 456789" }])).toBe(
			"number_mismatch",
		);
		expect(result([{ ...row, displayPhoneNumber: "+49 0123 456789" }])).toBe(
			"number_mismatch",
		);
		expect(result([{ ...row, id: "33" }])).toBe("not_listed");
		expect(result([row], "12")).toBe("wrong_waba");
	});
	it("rejects invalid and contradictory evidence", () => {
		expect(result([])).toBe("not_listed");
		expect(result([row, row])).toBe("match");
		for (const phones of [
			null,
			[null],
			[row, {}],
			[{ id: "22" }],
			[row, { ...row, displayPhoneNumber: "+39123456789" }],
		])
			expect(result(phones)).toBe("incomplete");
		expect(matchKnownPhone(target, { phones: [row] })).toBe("incomplete");
	});
});
