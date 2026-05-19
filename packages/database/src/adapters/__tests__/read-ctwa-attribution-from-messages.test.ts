import { describe, expect, it } from "vitest";
import { readCtwaAttributionFromMessages } from "../conversations";

const inboundReferralRow = {
	id: "msg-inbound-1",
	conversation_id: "conv-1",
	workspace_id: "ws-1",
	direction: "inbound" as const,
	created_at: "2026-05-11T22:30:40+00:00",
	payload: {
		referral: {
			source_type: "ad",
			source_id: "120244827022360050",
			source_url: "https://fb.me/abc",
			headline: "Sicilia Misti",
			media_type: "image",
		},
	},
};

const outboundEchoRow = {
	id: "msg-outbound-1",
	conversation_id: "conv-1",
	workspace_id: "ws-1",
	direction: "outbound" as const,
	// Deliberately structured so a permissive (non-direction-aware) predicate
	// would falsely match. This shape simulates a future regression where an
	// outbound payload echoes referral metadata back (e.g. analytics-style).
	created_at: "2026-05-11T22:31:00+00:00",
	payload: {
		referral: {
			source_type: "ad",
			source_id: "999999999999",
			source_url: "https://attacker.example/x",
		},
	},
};

describe("readCtwaAttributionFromMessages (inbound-only enforcement)", () => {
	it("returns the inbound referral when both inbound and outbound rows are present", () => {
		const result = readCtwaAttributionFromMessages([
			outboundEchoRow,
			inboundReferralRow,
		] as never);
		expect(result).not.toBeNull();
		expect(result?.sourceId).toBe("120244827022360050");
		expect(result?.sourceUrl).toBe("https://fb.me/abc");
	});

	it("ignores an outbound row even when its payload carries a referral-shaped field", () => {
		const result = readCtwaAttributionFromMessages([outboundEchoRow] as never);
		expect(result).toBeNull();
	});

	it("returns the inbound referral even when it appears AFTER an outbound row in the array", () => {
		// `Array.prototype.find` walks in order; the inbound-only predicate
		// must skip the outbound row instead of stopping at it.
		const result = readCtwaAttributionFromMessages([
			outboundEchoRow,
			outboundEchoRow,
			inboundReferralRow,
		] as never);
		expect(result?.sourceId).toBe("120244827022360050");
	});

	it("returns inbound Meta post referrals for the same operator card path", () => {
		const inboundPostReferral = {
			...inboundReferralRow,
			payload: {
				referral: {
					source_type: "post",
					source_id: "1395529439267406",
					source_url: "https://fb.me/1Yz1XV030z",
					headline: "Richiedi informazioni",
					media_type: "image",
				},
			},
		};
		const result = readCtwaAttributionFromMessages([
			inboundPostReferral,
		] as never);
		expect(result).toMatchObject({
			sourceType: "post",
			sourceId: "1395529439267406",
			sourceUrl: "https://fb.me/1Yz1XV030z",
			headline: "Richiedi informazioni",
		});
	});

	it("returns null on an empty list, undefined, and inbound-only rows without a referral", () => {
		expect(readCtwaAttributionFromMessages([] as never)).toBeNull();
		expect(readCtwaAttributionFromMessages(undefined)).toBeNull();
		const inboundNoReferral = {
			...inboundReferralRow,
			payload: { text: { body: "hi" } },
		};
		expect(
			readCtwaAttributionFromMessages([inboundNoReferral] as never),
		).toBeNull();
	});
});
