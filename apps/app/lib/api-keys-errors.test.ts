import { describe, expect, it } from "vitest";
import { isApiKeysTableMissingError } from "./api-keys-errors";

describe("isApiKeysTableMissingError", () => {
	it("detects the supabase schema-cache missing-table error", () => {
		expect(
			isApiKeysTableMissingError(
				new Error("Could not find table public.api_keys in schema cache"),
			),
		).toBe(true);
	});

	it("does not match unrelated failures", () => {
		expect(isApiKeysTableMissingError(new Error("network timeout"))).toBe(
			false,
		);
		expect(
			isApiKeysTableMissingError(
				new Error("relation public.contacts does not exist"),
			),
		).toBe(false);
		expect(
			isApiKeysTableMissingError("Could not find table public.api_keys"),
		).toBe(false);
	});
});
