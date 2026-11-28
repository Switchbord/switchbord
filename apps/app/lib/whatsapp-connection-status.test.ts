import { describe, expect, it } from "vitest";
import {
	type ConnectionInputs,
	deriveConnectionChecks,
	deriveConnectionStatus,
} from "./whatsapp-connection-status";

const healthy: ConnectionInputs = {
	idsConfigured: true,
	credentials: { tokenValid: true, wabaVisible: true },
	registration: "connected",
	webhook: { subscribed: true, callbackMatches: true },
};

const statusOf = (overrides: Partial<ConnectionInputs>) =>
	deriveConnectionStatus({ ...healthy, ...overrides }).status;

describe("deriveConnectionStatus (what the Connected badge measures)", () => {
	it("is connected only when every live check passes", () => {
		expect(statusOf({})).toBe("connected");
		expect(deriveConnectionChecks(healthy)).toEqual({
			token: "ok",
			waba: "ok",
			registration: "ok",
			subscription: "ok",
			callback: "ok",
		});
	});

	it("is not configured without real ids, whatever else is known", () => {
		expect(statusOf({ idsConfigured: false })).toBe("not_configured");
	});

	it.each([
		[
			"token rejected",
			{ credentials: { tokenValid: false, wabaVisible: null } },
			"token",
		],
		[
			"WABA not visible",
			{ credentials: { tokenValid: true, wabaVisible: false } },
			"waba",
		],
		[
			"number not registered",
			{ registration: "pending" as const },
			"registration",
		],
		[
			"number needs verification",
			{ registration: "needs_verification" as const },
			"registration",
		],
		[
			"WABA not subscribed",
			{ webhook: { subscribed: false, callbackMatches: true } },
			"subscription",
		],
		[
			"callback elsewhere",
			{ webhook: { subscribed: true, callbackMatches: false } },
			"callback",
		],
	])("needs attention when the %s, even if ids are saved", (_name, overrides, failed) => {
		const result = deriveConnectionStatus({ ...healthy, ...overrides });
		expect(result.status).toBe("attention");
		expect(result.checks[failed as keyof typeof result.checks]).toBe("failed");
	});

	it("shows a known failure while other checks are still loading", () => {
		expect(
			statusOf({
				credentials: undefined,
				webhook: { subscribed: false, callbackMatches: null },
			}),
		).toBe("attention");
	});

	it("is checking while a read is pending and nothing has failed", () => {
		expect(statusOf({ credentials: undefined })).toBe("checking");
		expect(statusOf({ registration: undefined })).toBe("checking");
		expect(statusOf({ webhook: undefined })).toBe("checking");
	});

	it("is unverified, not connected, when Meta did not report a value or a read failed", () => {
		expect(statusOf({ credentials: null })).toBe("unverified");
		expect(statusOf({ webhook: null })).toBe("unverified");
		expect(
			statusOf({ webhook: { subscribed: true, callbackMatches: null } }),
		).toBe("unverified");
		expect(statusOf({ registration: "unavailable" })).toBe("unverified");
	});

	it("treats coexistence and non-Cloud-API numbers as registered", () => {
		expect(statusOf({ registration: "coexistence" })).toBe("connected");
		expect(statusOf({ registration: "not_applicable" })).toBe("connected");
	});
});
