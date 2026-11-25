import { describe, expect, it } from "vitest";
import en from "../messages/en.json";
import {
	type ChannelRegistrationStatus,
	derivePhoneStatusBadge,
	deriveRegistrationBadge,
	importRegistrationOutcomeKey,
	importRegistrationOutcomeTone,
	isRegistrableChannel,
	isValidRegistrationPin,
	isValidVerificationCode,
	normalizeVerificationCode,
	otherRegistrationBlockers,
	parseImportRegistrationOutcome,
	parseRegistrationError,
	parseRegistrationStatus,
	REGISTRATION_ACTION_FALLBACK_ERROR,
	REGISTRATION_BADGE_KEYS,
	REGISTRATION_ERROR_KEYS,
	REGISTRATION_STATUS_FALLBACK_ERROR,
	registrationBadgeKey,
	registrationBadgeTone,
	registrationErrorKey,
	remainingRegistrationAttempts,
	retryAfterDisplay,
	sanitizePinInput,
	sendFailureRegistrationCode,
} from "./channel-registration-view";

type JsonObject = Record<string, unknown>;

const resolveMessage = (root: unknown, key: string): unknown =>
	key.split(".").reduce<unknown>((node, segment) => {
		if (!node || typeof node !== "object") return undefined;
		return (node as JsonObject)[segment];
	}, root);

const registrationMessages = en.settings.channel.registration;

const makeStatus = (
	overrides: Partial<ChannelRegistrationStatus> = {},
): ChannelRegistrationStatus => ({
	channelId: "channel-0001",
	phoneNumberId: "1000000000000001",
	meta: {
		status: "PENDING",
		platformType: "NOT_APPLICABLE",
		codeVerificationStatus: "VERIFIED",
		nameStatus: "APPROVED",
		isOnBizApp: false,
	},
	needsRegistration: true,
	canRegister: true,
	blockers: [],
	attempts: { used72h: 0, localCap: 8 },
	...overrides,
});

// Every code the CONTRACT says the UI must have a string for (route-level +
// every Meta-mapped code). Listed explicitly so removing a mapping fails here.
const CONTRACT_ERROR_CODES = [
	"invalid_request",
	"unauthenticated",
	"forbidden",
	"channel_not_found",
	"channel_not_registrable",
	"meta_access_token_missing",
	"coexistence_number_skip_register",
	"verification_required",
	"display_name_unavailable",
	"waba_review_not_approved",
	"registration_budget_exhausted",
	"registration_ledger_unavailable",
	"registration_status_failed",
	"registration_action_failed",
	"pin_mismatch",
	"pin_attempts_locked",
	"pin_entered_too_quickly",
	"recently_deleted_retry_later",
	"registration_rate_limited",
	"incomplete_deregistration",
	"meta_temporarily_unavailable",
	"number_in_maintenance",
	"capi_companion_linked",
	"already_verified",
	"verification_code_invalid",
	"account_restricted",
	"migration_not_supported",
	"meta_permission_denied",
	"meta_token_invalid",
	"meta_invalid_request",
	"registration_failed",
] as const;

describe("deriveRegistrationBadge", () => {
	it("is Status unavailable when the status read failed", () => {
		expect(deriveRegistrationBadge(null)).toBe("unavailable");
		expect(deriveRegistrationBadge(undefined)).toBe("unavailable");
	});

	it("is Coexistence whenever Meta reports is_on_biz_app, before anything else", () => {
		expect(
			deriveRegistrationBadge(
				makeStatus({
					meta: {
						status: "CONNECTED",
						platformType: "CLOUD_API",
						isOnBizApp: true,
					},
					needsRegistration: false,
					canRegister: false,
				}),
			),
		).toBe("coexistence");
		expect(
			deriveRegistrationBadge(
				makeStatus({
					meta: { isOnBizApp: true },
					blockers: ["verification_required"],
				}),
			),
		).toBe("coexistence");
	});

	it("is Connected when the number does not need registration", () => {
		expect(
			deriveRegistrationBadge(
				makeStatus({
					meta: {
						status: "CONNECTED",
						platformType: "CLOUD_API",
						isOnBizApp: false,
					},
					needsRegistration: false,
					canRegister: false,
				}),
			),
		).toBe("connected");
	});

	it("is Needs verification when verification_required is among the blockers", () => {
		expect(
			deriveRegistrationBadge(
				makeStatus({
					blockers: ["verification_required", "display_name_unavailable"],
					canRegister: false,
				}),
			),
		).toBe("needs_verification");
	});

	it("is Pending · not registered otherwise, including other blockers", () => {
		expect(deriveRegistrationBadge(makeStatus())).toBe("pending");
		const blocked = makeStatus({
			blockers: ["display_name_unavailable", "waba_review_not_approved"],
			canRegister: false,
		});
		expect(deriveRegistrationBadge(blocked)).toBe("pending");
		expect(otherRegistrationBlockers(blocked)).toEqual([
			"display_name_unavailable",
			"waba_review_not_approved",
		]);
		expect(
			otherRegistrationBlockers(
				makeStatus({ blockers: ["verification_required"] }),
			),
		).toEqual([]);
	});

	it("maps every badge to an existing en message and a tone", () => {
		for (const badge of Object.keys(REGISTRATION_BADGE_KEYS) as Array<
			keyof typeof REGISTRATION_BADGE_KEYS
		>) {
			const key = registrationBadgeKey(badge);
			expect(typeof resolveMessage(registrationMessages, key)).toBe("string");
		}
		expect(registrationBadgeTone("connected")).toBe("success");
		expect(registrationBadgeTone("pending")).toBe("warning");
		expect(registrationBadgeTone("needs_verification")).toBe("warning");
		expect(registrationBadgeTone("coexistence")).toBe("neutral");
		expect(registrationBadgeTone("unavailable")).toBe("neutral");
		expect(resolveMessage(registrationMessages, "badge.pending")).toBe(
			"Pending · not registered",
		);
	});
});

describe("derivePhoneStatusBadge (welcome wizard list)", () => {
	it("follows the preflight rules on raw Meta fields", () => {
		expect(
			derivePhoneStatusBadge({ isOnBizApp: true, status: "CONNECTED" }),
		).toBe("coexistence");
		expect(
			derivePhoneStatusBadge({
				status: "CONNECTED",
				platformType: "CLOUD_API",
				codeVerificationStatus: "VERIFIED",
			}),
		).toBe("connected");
		expect(
			derivePhoneStatusBadge({
				status: "PENDING",
				platformType: "NOT_APPLICABLE",
				codeVerificationStatus: "NOT_VERIFIED",
			}),
		).toBe("needs_verification");
		expect(
			derivePhoneStatusBadge({
				status: "PENDING",
				platformType: "NOT_APPLICABLE",
				codeVerificationStatus: "VERIFIED",
			}),
		).toBe("pending");
	});

	it("returns null when Meta reported no status", () => {
		expect(derivePhoneStatusBadge({})).toBeNull();
		expect(
			derivePhoneStatusBadge({
				status: null,
				codeVerificationStatus: "VERIFIED",
			}),
		).toBeNull();
	});
});

describe("registrationErrorKey", () => {
	it("has a mapped en message for every CONTRACT error code", () => {
		for (const code of CONTRACT_ERROR_CODES) {
			const key = registrationErrorKey(code);
			expect(key, code).toBe(REGISTRATION_ERROR_KEYS[code]);
			const message = resolveMessage(registrationMessages, key);
			expect(typeof message, `${code} → ${key}`).toBe("string");
			expect((message as string).length).toBeGreaterThan(0);
		}
		expect(Object.keys(REGISTRATION_ERROR_KEYS).sort()).toEqual(
			[...CONTRACT_ERROR_CODES].sort(),
		);
	});

	it("maps codes to distinct, actionable messages", () => {
		expect(registrationErrorKey("pin_mismatch")).toBe("errors.pinMismatch");
		expect(registrationErrorKey("verification_required")).toBe(
			"errors.verificationRequired",
		);
		expect(registrationErrorKey("registration_budget_exhausted")).toBe(
			"errors.registrationBudgetExhausted",
		);
		const keys = new Set(Object.values(REGISTRATION_ERROR_KEYS));
		expect(keys.size).toBe(CONTRACT_ERROR_CODES.length);
	});

	it("falls back to the generic Registration failed message for unknown codes", () => {
		expect(registrationErrorKey("something_meta_invented")).toBe(
			"errors.registrationFailed",
		);
		expect(registrationErrorKey("")).toBe("errors.registrationFailed");
		expect(registrationErrorKey(null)).toBe("errors.registrationFailed");
		expect(registrationErrorKey(undefined)).toBe("errors.registrationFailed");
		// Prototype keys must not resolve to an undefined message key.
		expect(registrationErrorKey("constructor")).toBe(
			"errors.registrationFailed",
		);
		expect(registrationErrorKey("toString")).toBe("errors.registrationFailed");
	});
});

describe("remainingRegistrationAttempts", () => {
	it("is max(0, localCap - used72h)", () => {
		expect(remainingRegistrationAttempts({ used72h: 0, localCap: 8 })).toBe(8);
		expect(remainingRegistrationAttempts({ used72h: 3, localCap: 8 })).toBe(5);
		expect(remainingRegistrationAttempts({ used72h: 8, localCap: 8 })).toBe(0);
		expect(remainingRegistrationAttempts({ used72h: 11, localCap: 8 })).toBe(0);
	});

	it("is null when the route reported no (usable) attempts", () => {
		expect(remainingRegistrationAttempts(null)).toBeNull();
		expect(remainingRegistrationAttempts(undefined)).toBeNull();
		expect(
			remainingRegistrationAttempts({ used72h: Number.NaN, localCap: 8 }),
		).toBeNull();
	});
});

describe("response parsing", () => {
	it("parses the GET status body and normalises unknown meta values to null", () => {
		const parsed = parseRegistrationStatus({
			channelId: "channel-0001",
			phoneNumberId: "1000000000000001",
			meta: {
				status: "PENDING",
				codeVerificationStatus: "VERIFIED",
				isOnBizApp: false,
				qualityRating: 3,
				nameStatus: null,
			},
			needsRegistration: true,
			canRegister: true,
			blockers: ["verification_required", 42],
			attempts: { used72h: 1, localCap: 8 },
		});
		expect(parsed).not.toBeNull();
		expect(parsed?.meta.status).toBe("PENDING");
		expect(parsed?.meta.isOnBizApp).toBe(false);
		expect(parsed?.meta.qualityRating).toBeNull();
		expect(parsed?.meta.nameStatus).toBeNull();
		expect(parsed?.meta.wabaReviewStatus).toBeNull();
		expect(parsed?.blockers).toEqual(["verification_required"]);
		expect(parsed?.attempts).toEqual({ used72h: 1, localCap: 8 });
	});

	it("rejects bodies without the derived booleans", () => {
		expect(parseRegistrationStatus(null)).toBeNull();
		expect(parseRegistrationStatus({ error: "forbidden" })).toBeNull();
		expect(
			parseRegistrationStatus({ needsRegistration: true, canRegister: "yes" }),
		).toBeNull();
		expect(
			parseRegistrationStatus({ needsRegistration: false, canRegister: false })
				?.attempts,
		).toBeNull();
	});

	it("parses error bodies and falls back to the given code", () => {
		expect(
			parseRegistrationError(
				{
					error: "pin_mismatch",
					metaCode: 133005,
					fbtraceId: "TraceAbc123",
					detail: "Two-step verification PIN mismatch",
					retryAfterSec: 300,
					blockers: ["verification_required"],
					attempts: { used72h: 4, localCap: 8 },
				},
				REGISTRATION_ACTION_FALLBACK_ERROR,
			),
		).toEqual({
			error: "pin_mismatch",
			metaCode: 133005,
			fbtraceId: "TraceAbc123",
			detail: "Two-step verification PIN mismatch",
			retryAfterSec: 300,
			blockers: ["verification_required"],
			attempts: { used72h: 4, localCap: 8 },
		});
		expect(
			parseRegistrationError(null, REGISTRATION_STATUS_FALLBACK_ERROR),
		).toEqual({ error: "registration_status_failed" });
		expect(
			parseRegistrationError(
				{ error: "  ", metaCode: "133005", retryAfterSec: -1 },
				REGISTRATION_ACTION_FALLBACK_ERROR,
			),
		).toEqual({ error: "registration_action_failed" });
	});

	it("parses every import registration outcome", () => {
		const registered = parseImportRegistrationOutcome({
			status: "registered",
			meta: { status: "CONNECTED", platformType: "CLOUD_API" },
		});
		expect(registered?.status).toBe("registered");
		expect(
			parseImportRegistrationOutcome({ status: "already_registered", meta: {} })
				?.status,
		).toBe("already_registered");
		expect(
			parseImportRegistrationOutcome({
				status: "skipped",
				reason: "blocked",
				blockers: ["display_name_unavailable"],
			}),
		).toEqual({
			status: "skipped",
			reason: "blocked",
			blockers: ["display_name_unavailable"],
		});
		expect(
			parseImportRegistrationOutcome({
				status: "skipped",
				reason: "new_reason",
			}),
		).toEqual({ status: "skipped", reason: null });
		expect(
			parseImportRegistrationOutcome({
				status: "failed",
				error: "pin_mismatch",
				metaCode: 133005,
				fbtraceId: "TraceAbc123",
			}),
		).toEqual({
			status: "failed",
			error: "pin_mismatch",
			metaCode: 133005,
			fbtraceId: "TraceAbc123",
		});
		expect(parseImportRegistrationOutcome({ status: "failed" })).toEqual({
			status: "failed",
			error: "registration_action_failed",
		});
		expect(parseImportRegistrationOutcome(undefined)).toBeNull();
		expect(parseImportRegistrationOutcome({ status: "weird" })).toBeNull();
	});
});

describe("import registration outcome copy", () => {
	const outcomeMessages = en.welcome.registration.outcome;

	it("maps each outcome to an existing welcome.registration.outcome message and a tone", () => {
		const cases = [
			[{ status: "registered", meta: {} }, "registered", "success"],
			[
				{ status: "already_registered", meta: {} },
				"alreadyRegistered",
				"success",
			],
			[
				{ status: "skipped", reason: "coexistence" },
				"skippedCoexistence",
				"success",
			],
			[{ status: "skipped", reason: "blocked" }, "skippedBlocked", "warning"],
			[
				{ status: "skipped", reason: "budget_exhausted" },
				"skippedBudgetExhausted",
				"warning",
			],
			[
				{ status: "skipped", reason: "token_missing" },
				"skippedTokenMissing",
				"warning",
			],
			[
				{ status: "skipped", reason: "not_registrable" },
				"skippedNotRegistrable",
				"warning",
			],
			[
				{ status: "skipped", reason: "not_imported" },
				"skippedNotImported",
				"warning",
			],
			[{ status: "skipped", reason: null }, "skipped", "warning"],
			[{ status: "failed", error: "pin_mismatch" }, "failed", "error"],
		] as const;
		for (const [raw, key, tone] of cases) {
			const outcome = parseImportRegistrationOutcome(raw);
			expect(outcome, key).not.toBeNull();
			if (!outcome) continue;
			expect(importRegistrationOutcomeKey(outcome)).toBe(key);
			expect(importRegistrationOutcomeTone(outcome)).toBe(tone);
			expect(typeof resolveMessage(outcomeMessages, key)).toBe("string");
		}
	});
});

describe("inputs, eligibility and hints", () => {
	it("keeps only six PIN digits and validates exactly six", () => {
		expect(sanitizePinInput("12a3 45-67")).toBe("123456");
		expect(isValidRegistrationPin("123456")).toBe(true);
		expect(isValidRegistrationPin("12345")).toBe(false);
		expect(isValidRegistrationPin("1234567")).toBe(false);
	});

	it("normalises verification codes like the route", () => {
		expect(normalizeVerificationCode("123-456")).toBe("123456");
		expect(normalizeVerificationCode(" 12 34 ")).toBe("1234");
		expect(isValidVerificationCode("123-456")).toBe(true);
		expect(isValidVerificationCode("123")).toBe(false);
		expect(isValidVerificationCode("123456789")).toBe(false);
		expect(isValidVerificationCode("12ab56")).toBe(false);
	});

	it("only Cloud API channels with a numeric phone id are registrable", () => {
		expect(
			isRegistrableChannel({
				provider: "meta_whatsapp_cloud",
				phoneNumberId: "1000000000000001",
			}),
		).toBe(true);
		expect(
			isRegistrableChannel({
				provider: "meta_whatsapp_cloud",
				phoneNumberId: "default-phone",
			}),
		).toBe(false);
		expect(
			isRegistrableChannel({
				provider: "meta_whatsapp_cloud",
				phoneNumberId: "",
			}),
		).toBe(false);
		expect(
			isRegistrableChannel({
				provider: "website_widget",
				phoneNumberId: "1000000000000001",
			}),
		).toBe(false);
	});

	it("formats retry-after as minutes below an hour and hours above", () => {
		expect(retryAfterDisplay(300)).toEqual({ unit: "minutes", value: 5 });
		expect(retryAfterDisplay(20)).toEqual({ unit: "minutes", value: 1 });
		expect(retryAfterDisplay(259200)).toEqual({ unit: "hours", value: 72 });
		expect(retryAfterDisplay(0)).toBeNull();
		expect(retryAfterDisplay(undefined)).toBeNull();
	});

	it("detects the not-registered send errors as whole codes", () => {
		expect(
			sendFailureRegistrationCode(
				'meta_send_failed: {"error":{"code":133010,"message":"Account not registered"}}',
			),
		).toBe("133010");
		expect(
			sendFailureRegistrationCode("meta_send_failed: (#131045) cert"),
		).toBe("131045");
		expect(sendFailureRegistrationCode("code 1330101")).toBeNull();
		expect(sendFailureRegistrationCode("meta_send_failed: 131047")).toBeNull();
		expect(sendFailureRegistrationCode(null)).toBeNull();
	});
});
