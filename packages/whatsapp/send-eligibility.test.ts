import { describe, expect, it } from "vitest";
import {
	checkOptOut,
	checkServiceWindow,
	validateSendEligibility,
} from "./send-eligibility";

// ---------------------------------------------------------------------------
// checkOptOut
// ---------------------------------------------------------------------------

describe("checkOptOut", () => {
	it("allows subscribed contacts", () => {
		expect(checkOptOut("subscribed")).toEqual({ eligible: true });
	});

	it("allows pending contacts", () => {
		expect(checkOptOut("pending")).toEqual({ eligible: true });
	});

	it("rejects unsubscribed contacts", () => {
		const result = checkOptOut("unsubscribed");
		expect(result.eligible).toBe(false);
		if (!result.eligible) {
			expect(result.reason).toContain("unsubscribed");
		}
	});

	it("rejects blocked contacts", () => {
		const result = checkOptOut("blocked");
		expect(result.eligible).toBe(false);
		if (!result.eligible) {
			expect(result.reason).toContain("blocked");
		}
	});
});

// ---------------------------------------------------------------------------
// checkServiceWindow
// ---------------------------------------------------------------------------

describe("checkServiceWindow", () => {
	const now = new Date("2026-04-09T12:00:00Z");

	it("allows when service window is open and not expired", () => {
		const result = checkServiceWindow(
			"open",
			"2026-04-09T18:00:00Z", // 6 hours from now
			now,
		);
		expect(result).toEqual({ eligible: true });
	});

	it("rejects when state is template_only and no future close timestamp exists", () => {
		const result = checkServiceWindow("template_only", null, now);
		expect(result.eligible).toBe(false);
		if (!result.eligible) {
			expect(result.reason).toContain("template-only");
		}
	});

	it("allows when state is stale template_only but close timestamp is still future", () => {
		const result = checkServiceWindow(
			"template_only",
			"2026-04-09T18:00:00Z",
			now,
		);
		expect(result).toEqual({ eligible: true });
	});

	it("rejects when service window has expired", () => {
		const result = checkServiceWindow(
			"open",
			"2026-04-09T10:00:00Z", // 2 hours ago
			now,
		);
		expect(result.eligible).toBe(false);
		if (!result.eligible) {
			expect(result.reason).toContain("service_window_expired");
		}
	});

	it("allows when service window is open and closesAt is null", () => {
		const result = checkServiceWindow("open", null, now);
		expect(result).toEqual({ eligible: true });
	});
});

// ---------------------------------------------------------------------------
// validateSendEligibility (combined)
// ---------------------------------------------------------------------------

describe("validateSendEligibility", () => {
	const now = new Date("2026-04-09T12:00:00Z");

	it("freeform within service window: eligible", () => {
		const result = validateSendEligibility({
			subscriberStatus: "subscribed",
			serviceWindowState: "open",
			serviceWindowClosesAt: "2026-04-09T18:00:00Z",
			sendMode: "freeform",
			now,
		});
		expect(result).toEqual({ eligible: true });
	});

	it("freeform outside service window: ineligible", () => {
		const result = validateSendEligibility({
			subscriberStatus: "subscribed",
			serviceWindowState: "open",
			serviceWindowClosesAt: "2026-04-09T10:00:00Z",
			sendMode: "freeform",
			now,
		});
		expect(result.eligible).toBe(false);
		if (!result.eligible) {
			expect(result.reason).toContain("service_window_expired");
		}
	});

	it("freeform in template_only state with no future close timestamp: ineligible", () => {
		const result = validateSendEligibility({
			subscriberStatus: "subscribed",
			serviceWindowState: "template_only",
			serviceWindowClosesAt: null,
			sendMode: "freeform",
			now,
		});
		expect(result.eligible).toBe(false);
		if (!result.eligible) {
			expect(result.reason).toContain("template-only");
		}
	});

	it("freeform in stale template_only state with a future close timestamp: eligible", () => {
		const result = validateSendEligibility({
			subscriberStatus: "subscribed",
			serviceWindowState: "template_only",
			serviceWindowClosesAt: "2026-04-09T18:00:00Z",
			sendMode: "freeform",
			now,
		});
		expect(result).toEqual({ eligible: true });
	});

	it("template to unsubscribed contact: ineligible", () => {
		const result = validateSendEligibility({
			subscriberStatus: "unsubscribed",
			serviceWindowState: "open",
			serviceWindowClosesAt: "2026-04-09T18:00:00Z",
			sendMode: "template",
			now,
		});
		expect(result.eligible).toBe(false);
		if (!result.eligible) {
			expect(result.reason).toContain("contact_opted_out");
			expect(result.reason).toContain("unsubscribed");
		}
	});

	it("template to subscribed contact: eligible", () => {
		const result = validateSendEligibility({
			subscriberStatus: "subscribed",
			serviceWindowState: "template_only",
			serviceWindowClosesAt: null,
			sendMode: "template",
			now,
		});
		expect(result).toEqual({ eligible: true });
	});

	it("template bypasses closed service window", () => {
		const result = validateSendEligibility({
			subscriberStatus: "subscribed",
			serviceWindowState: "template_only",
			serviceWindowClosesAt: "2026-04-09T06:00:00Z", // expired
			sendMode: "template",
			now,
		});
		expect(result).toEqual({ eligible: true });
	});

	it("freeform to blocked contact: ineligible", () => {
		const result = validateSendEligibility({
			subscriberStatus: "blocked",
			serviceWindowState: "open",
			serviceWindowClosesAt: "2026-04-09T18:00:00Z",
			sendMode: "freeform",
			now,
		});
		expect(result.eligible).toBe(false);
		if (!result.eligible) {
			expect(result.reason).toContain("contact_opted_out");
			expect(result.reason).toContain("blocked");
		}
	});

	it("template to blocked contact: ineligible", () => {
		const result = validateSendEligibility({
			subscriberStatus: "blocked",
			serviceWindowState: "open",
			serviceWindowClosesAt: "2026-04-09T18:00:00Z",
			sendMode: "template",
			now,
		});
		expect(result.eligible).toBe(false);
		if (!result.eligible) {
			expect(result.reason).toContain("blocked");
		}
	});
});
