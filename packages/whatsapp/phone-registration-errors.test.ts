import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
	MetaPhoneNumberApiError,
	registerPhoneNumberForCloudApi,
} from "./phone-numbers";
import {
	extractMetaErrorDetails,
	isMetaPhoneNumberApiErrorLike,
	mapPhoneRegistrationError,
	PHONE_REGISTRATION_ERROR_TABLE,
} from "./phone-registration-errors";

const metaError = (input: {
	readonly code?: number;
	readonly message?: string;
	readonly details?: string;
	readonly fbtraceId?: string;
	readonly httpStatus?: number;
}) =>
	new MetaPhoneNumberApiError({
		message: input.message ?? "Meta said no",
		httpStatus: input.httpStatus ?? 400,
		code: input.code,
		fbtraceId: input.fbtraceId,
		raw: {
			error: {
				message: input.message ?? "Meta said no",
				code: input.code,
				...(input.details
					? {
							error_data: {
								messaging_product: "whatsapp",
								details: input.details,
							},
						}
					: {}),
				fbtrace_id: input.fbtraceId,
			},
		},
	});

describe("mapPhoneRegistrationError — Meta code table", () => {
	it.each([
		[133005, "pin_mismatch", 409, undefined],
		[133006, "verification_required", 409, undefined],
		[133008, "pin_attempts_locked", 429, undefined],
		[133009, "pin_entered_too_quickly", 429, undefined],
		[133015, "recently_deleted_retry_later", 409, 300],
		[133016, "registration_rate_limited", 429, 259200],
		[133000, "incomplete_deregistration", 409, undefined],
		[133004, "meta_temporarily_unavailable", 503, undefined],
		[131000, "meta_temporarily_unavailable", 503, undefined],
		[131014, "meta_temporarily_unavailable", 503, undefined],
		[1, "meta_temporarily_unavailable", 503, undefined],
		[2, "meta_temporarily_unavailable", 503, undefined],
		[2494100, "number_in_maintenance", 503, undefined],
		[133012, "capi_companion_linked", 409, undefined],
		[136024, "already_verified", 200, undefined],
		[136025, "verification_code_invalid", 400, undefined],
		[131031, "account_restricted", 403, undefined],
		[2388000, "migration_not_supported", 409, undefined],
		[2388012, "migration_not_supported", 409, undefined],
		[2388091, "migration_not_supported", 409, undefined],
		[2388999, "migration_not_supported", 409, undefined],
		[200, "meta_permission_denied", 403, undefined],
		[10, "meta_permission_denied", 403, undefined],
		[190, "meta_token_invalid", 403, undefined],
		[100, "meta_invalid_request", 400, undefined],
	] as const)("maps %i → %s (%i)", (code, error, httpStatus, retryAfterSec) => {
		const mapped = mapPhoneRegistrationError(
			metaError({ code, fbtraceId: "trace-1" }),
		);
		expect(mapped.error).toBe(error);
		expect(mapped.httpStatus).toBe(httpStatus);
		expect(mapped.retryAfterSec).toBe(retryAfterSec);
		expect(mapped.metaCode).toBe(code);
		expect(mapped.fbtraceId).toBe("trace-1");
	});

	it("keeps the 2388xxx family bounded", () => {
		expect(mapPhoneRegistrationError(metaError({ code: 2387999 })).error).toBe(
			"registration_failed",
		);
		expect(mapPhoneRegistrationError(metaError({ code: 2389000 })).error).toBe(
			"registration_failed",
		);
	});

	it("maps an unknown code to registration_failed 502 with metaCode + fbtraceId", () => {
		expect(
			mapPhoneRegistrationError(
				metaError({ code: 987654, message: "Odd", fbtraceId: "trace-x" }),
			),
		).toEqual({
			error: "registration_failed",
			httpStatus: 502,
			metaCode: 987654,
			fbtraceId: "trace-x",
			detail: "Odd",
		});
	});

	it("maps a Meta error without a code to registration_failed 502", () => {
		const mapped = mapPhoneRegistrationError(
			new MetaPhoneNumberApiError({
				message: "Meta phone number API error (HTTP 500)",
				httpStatus: 500,
				raw: "<html>oops</html>",
			}),
		);
		expect(mapped).toEqual({
			error: "registration_failed",
			httpStatus: 502,
			detail: "Meta phone number API error (HTTP 500)",
		});
	});

	it("never turns a non-Meta error message into a detail", () => {
		const mapped = mapPhoneRegistrationError(
			new Error("vault_read_error: internal workspace detail"),
		);
		expect(mapped).toEqual({ error: "registration_failed", httpStatus: 502 });
		expect(mapPhoneRegistrationError(undefined)).toEqual({
			error: "registration_failed",
			httpStatus: 502,
		});
		expect(mapPhoneRegistrationError("boom")).toEqual({
			error: "registration_failed",
			httpStatus: 502,
		});
	});

	it("exposes a frozen-shape table for every documented code", () => {
		expect(PHONE_REGISTRATION_ERROR_TABLE[133016]).toEqual({
			error: "registration_rate_limited",
			httpStatus: 429,
			retryAfterSec: 259200,
		});
	});
});

describe("mapPhoneRegistrationError — detail", () => {
	it("joins Meta's message with error_data.details", () => {
		const mapped = mapPhoneRegistrationError(
			metaError({
				code: 133008,
				message: "Too many two step verification PIN guesses",
				details: "Wait 8 hours before trying again.",
			}),
		);
		expect(mapped.detail).toBe(
			"Too many two step verification PIN guesses — Wait 8 hours before trying again.",
		);
	});

	it("reads details from a JSON-string error_data", () => {
		expect(
			extractMetaErrorDetails({
				error: { error_data: JSON.stringify({ details: "from string" }) },
			}),
		).toBe("from string");
		expect(extractMetaErrorDetails({ error: { error_data: "not json" } })).toBe(
			undefined,
		);
		expect(extractMetaErrorDetails(undefined)).toBe(undefined);
	});

	it("scrubs redacted values (PIN, token) from the detail", () => {
		const mapped = mapPhoneRegistrationError(
			metaError({
				code: 100,
				message: "Bad pin 135790 for token EAAG_fake_token_value",
				details: "pin 135790 rejected",
			}),
			{ redact: ["135790", "EAAG_fake_token_value", undefined, ""] },
		);
		expect(mapped.detail).toBe(
			"Bad pin [redacted] for token [redacted] — pin [redacted] rejected",
		);
	});

	it("caps very long details", () => {
		const mapped = mapPhoneRegistrationError(
			metaError({ code: 100, message: "x".repeat(5000) }),
		);
		expect(mapped.detail?.length).toBeLessThanOrEqual(1000);
	});
});

describe("Meta error detection", () => {
	it("accepts duck-typed MetaPhoneNumberApiError instances (route test doubles)", () => {
		class FakeMetaPhoneNumberApiError extends Error {
			readonly code = 133005;
			constructor(message: string) {
				super(message);
				this.name = "MetaPhoneNumberApiError";
			}
		}
		const fake = new FakeMetaPhoneNumberApiError("PIN mismatch");
		expect(isMetaPhoneNumberApiErrorLike(fake)).toBe(true);
		expect(mapPhoneRegistrationError(fake)).toMatchObject({
			error: "pin_mismatch",
			httpStatus: 409,
			detail: "PIN mismatch",
		});
		expect(isMetaPhoneNumberApiErrorLike(new Error("x"))).toBe(false);
	});

	it("maps a real Graph register failure end to end", async () => {
		const fetchFn = vi.fn(
			async () =>
				new Response(
					JSON.stringify({
						error: {
							message: "Two step verification PIN Mismatch",
							type: "OAuthException",
							code: 133005,
							error_data: {
								messaging_product: "whatsapp",
								details: "The PIN you entered is incorrect.",
							},
							fbtrace_id: "AbCdEf123",
						},
					}),
					{ status: 400, headers: { "Content-Type": "application/json" } },
				),
		);
		const error = await registerPhoneNumberForCloudApi({
			phoneNumberId: "1000000000000001",
			accessToken: "token",
			pin: "123456",
			apiVersion: "v99.0",
			fetchFn,
		}).catch((caught: unknown) => caught);

		expect(error).toBeInstanceOf(MetaPhoneNumberApiError);
		expect((error as MetaPhoneNumberApiError).details).toBe(
			"The PIN you entered is incorrect.",
		);
		expect(mapPhoneRegistrationError(error)).toEqual({
			error: "pin_mismatch",
			httpStatus: 409,
			metaCode: 133005,
			fbtraceId: "AbCdEf123",
			detail:
				"Two step verification PIN Mismatch — The PIN you entered is incorrect.",
		});
	});
});

it("omits trace identifiers that carry credentials or extra provider text", () => {
	const fixturePin = "481637";
	for (const fbtraceId of [
		`prefix${fixturePin}`,
		"invalid trace with spaces",
	]) {
		expect(
			mapPhoneRegistrationError(metaError({ code: 133005, fbtraceId }), {
				redact: [fixturePin],
			}),
		).not.toHaveProperty("fbtraceId");
	}
});

describe("browser safety", () => {
	it("keeps the mapper and the barrel free of node: builtins", () => {
		for (const file of [
			"./phone-registration-errors.ts",
			"./phone-numbers.ts",
			"./index.ts",
		]) {
			const source = readFileSync(new URL(file, import.meta.url), "utf8");
			expect(source).not.toMatch(/from\s+["']node:/);
		}
	});
});
