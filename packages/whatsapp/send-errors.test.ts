import { describe, expect, it } from "vitest";
import {
	classifyMetaSendError,
	DEFAULT_META_SEND_TIMEOUT_MS,
	extractMetaGraphError,
	isAmbiguousMetaHttpFailure,
	isPreSendNetworkError,
	resolveMetaSendTimeoutMs,
} from "./send-errors";

// BORD-1093 acceptance: "Unit table for 131042, 131049, 130429, 131048 and the
// permanent errors". Each row is [code, class, retryable].
const TABLE: ReadonlyArray<
	readonly [number, "rate_limited" | "backoff" | "transient" | "permanent"]
> = [
	// Throttling → requeue with delay
	[130429, "rate_limited"],
	[131056, "rate_limited"],
	[80007, "rate_limited"],
	[4, "rate_limited"],
	// Spam / quality throttles → long backoff, bounded
	[131048, "backoff"],
	[131064, "backoff"],
	[132069, "backoff"],
	// Server-side → bounded retry
	[131000, "transient"],
	[131016, "transient"],
	[133004, "transient"],
	[1, "transient"],
	[2, "transient"],
	// Permanent → fail on the first attempt
	[131042, "permanent"],
	[131049, "permanent"],
	[131047, "permanent"],
	[131026, "permanent"],
	[131050, "permanent"],
	[131051, "permanent"],
	[131053, "permanent"],
	[132000, "permanent"],
	[132001, "permanent"],
	[132015, "permanent"],
	[100, "permanent"],
	[190, "permanent"],
	[200, "permanent"],
	[368, "permanent"],
	[131031, "permanent"],
	// Marketing Messages API
	[131055, "permanent"],
	[132018, "permanent"],
	[131062, "permanent"],
	[131063, "permanent"],
	[134100, "permanent"],
	[134101, "backoff"],
	[134102, "permanent"],
];

describe("classifyMetaSendError", () => {
	it.each(TABLE)("classifies Meta code %i as %s", (code, errorClass) => {
		const result = classifyMetaSendError({ code, httpStatus: 400 });
		expect(result.errorClass).toBe(errorClass);
		expect(result.code).toBe(code);
		expect(result.retryable).toBe(errorClass !== "permanent");
	});

	it("never treats 131042 (payment eligibility) as a rate limit", () => {
		const result = classifyMetaSendError({ code: 131042, httpStatus: 400 });
		expect(result).toMatchObject({
			errorClass: "permanent",
			retryable: false,
			retryAfterMs: null,
			label: "business_eligibility_payment",
		});
	});

	it("MM API: 134102 (HTTP 500 with a code) is a permanent rejection, not ambiguous", () => {
		expect(
			classifyMetaSendError({ code: 134102, httpStatus: 500 }),
		).toMatchObject({
			errorClass: "permanent",
			retryable: false,
			label: "mm_template_unavailable_not_onboarded",
		});
		expect(isAmbiguousMetaHttpFailure({ code: 134102, httpStatus: 500 })).toBe(
			false,
		);
	});

	it("MM API: 134101 (template still syncing) waits ~10 minutes before a retry", () => {
		expect(
			classifyMetaSendError({ code: 134101, httpStatus: 400 }),
		).toMatchObject({
			errorClass: "backoff",
			retryable: true,
			retryAfterMs: 10 * 60_000,
			label: "mm_template_syncing",
		});
	});

	it("MM API: 131009 means 'ad sync incomplete, wait 10 minutes' on /marketing_messages only", () => {
		expect(
			classifyMetaSendError({ code: 131009, httpStatus: 400, api: "mm" }),
		).toMatchObject({
			errorClass: "backoff",
			retryable: true,
			retryAfterMs: 10 * 60_000,
			label: "mm_ad_sync_incomplete",
		});
		for (const api of ["cloud", undefined] as const) {
			expect(
				classifyMetaSendError({ code: 131009, httpStatus: 400, api }),
			).toMatchObject({
				errorClass: "permanent",
				label: "parameter_value_invalid",
			});
		}
	});

	it("MM API: other codes classify the same on both endpoints", () => {
		for (const [code] of TABLE) {
			expect(classifyMetaSendError({ code, api: "mm" })).toEqual(
				classifyMetaSendError({ code, api: "cloud" }),
			);
		}
	});

	it("gives 131049 no fast retry", () => {
		expect(classifyMetaSendError({ code: 131049 }).retryable).toBe(false);
	});

	it("gives rate limits a requeue delay", () => {
		for (const code of [130429, 131056, 80007]) {
			expect(classifyMetaSendError({ code }).retryAfterMs).toBe(60_000);
		}
	});

	it("lets the Meta code win over the HTTP status", () => {
		expect(
			classifyMetaSendError({ code: 131000, httpStatus: 400 }).errorClass,
		).toBe("transient");
		expect(
			classifyMetaSendError({ code: 131026, httpStatus: 500 }).errorClass,
		).toBe("permanent");
	});

	it("keeps unknown codes and code-less errors retryable (conservative)", () => {
		expect(classifyMetaSendError({ code: 999_999 })).toMatchObject({
			errorClass: "transient",
			retryable: true,
		});
		expect(classifyMetaSendError({ httpStatus: 502 })).toMatchObject({
			errorClass: "transient",
			retryable: true,
			label: "http_5xx_no_error_code",
		});
		expect(classifyMetaSendError({ httpStatus: 400 })).toMatchObject({
			errorClass: "transient",
			label: "unclassified_http_error",
		});
		expect(classifyMetaSendError({ httpStatus: 429 })).toMatchObject({
			errorClass: "rate_limited",
			retryable: true,
		});
	});
});

describe("isAmbiguousMetaHttpFailure", () => {
	it.each([
		500, 502, 503, 504,
	])("a bare %i may have been accepted", (status) => {
		expect(isAmbiguousMetaHttpFailure({ code: null, httpStatus: status })).toBe(
			true,
		);
		expect(isAmbiguousMetaHttpFailure({ httpStatus: status })).toBe(true);
	});

	it("a coded 5xx is a real Graph rejection", () => {
		for (const code of [1, 2, 131000, 131016, 133004]) {
			expect(isAmbiguousMetaHttpFailure({ code, httpStatus: 500 })).toBe(false);
		}
	});

	it("4xx, 429 and a missing status are not ambiguous", () => {
		expect(isAmbiguousMetaHttpFailure({ httpStatus: 400 })).toBe(false);
		expect(isAmbiguousMetaHttpFailure({ httpStatus: 429 })).toBe(false);
		expect(isAmbiguousMetaHttpFailure({ httpStatus: null })).toBe(false);
		expect(isAmbiguousMetaHttpFailure({})).toBe(false);
	});
});

describe("extractMetaGraphError", () => {
	it("reads the Graph API error envelope", () => {
		expect(
			extractMetaGraphError({
				error: { code: 130429, message: "(#130429) Rate limit hit" },
			}),
		).toEqual({ code: 130429, message: "(#130429) Rate limit hit" });
	});

	it("accepts numeric strings and bare error objects", () => {
		expect(extractMetaGraphError({ code: "131042" }).code).toBe(131042);
	});

	it("returns nulls for junk", () => {
		expect(extractMetaGraphError(null)).toEqual({ code: null, message: null });
		expect(extractMetaGraphError("<html>")).toEqual({
			code: null,
			message: null,
		});
	});
});

describe("isPreSendNetworkError", () => {
	const fetchFailed = (code: string) =>
		Object.assign(new TypeError("fetch failed"), {
			cause: Object.assign(new Error(code), { code }),
		});

	it("treats DNS / connect failures as provably pre-send", () => {
		expect(isPreSendNetworkError(fetchFailed("ENOTFOUND"))).toBe(true);
		expect(isPreSendNetworkError(fetchFailed("ECONNREFUSED"))).toBe(true);
		expect(isPreSendNetworkError(fetchFailed("UND_ERR_CONNECT_TIMEOUT"))).toBe(
			true,
		);
	});

	it("treats timeouts, aborts and resets as ambiguous", () => {
		const timeout = new DOMException("timed out", "TimeoutError");
		const abort = new DOMException("aborted", "AbortError");
		expect(isPreSendNetworkError(timeout)).toBe(false);
		expect(isPreSendNetworkError(abort)).toBe(false);
		expect(isPreSendNetworkError(fetchFailed("ECONNRESET"))).toBe(false);
		expect(isPreSendNetworkError(fetchFailed("UND_ERR_SOCKET"))).toBe(false);
		expect(isPreSendNetworkError("nope")).toBe(false);
	});
});

describe("resolveMetaSendTimeoutMs", () => {
	it("defaults to 15 s and accepts 1 s – 120 s overrides", () => {
		expect(resolveMetaSendTimeoutMs(undefined)).toBe(
			DEFAULT_META_SEND_TIMEOUT_MS,
		);
		expect(DEFAULT_META_SEND_TIMEOUT_MS).toBe(15_000);
		expect(resolveMetaSendTimeoutMs("8000")).toBe(8_000);
		expect(resolveMetaSendTimeoutMs("50")).toBe(DEFAULT_META_SEND_TIMEOUT_MS);
		expect(resolveMetaSendTimeoutMs("999999")).toBe(
			DEFAULT_META_SEND_TIMEOUT_MS,
		);
		expect(resolveMetaSendTimeoutMs("abc")).toBe(DEFAULT_META_SEND_TIMEOUT_MS);
	});
});
