import { describe, expect, it } from "vitest";
import { hasMetaReferralSignal } from "../webhook";

// Type-loose builder: the real NormalizedWebhookReferral has many optional
// fields; tests only care about the discriminating subset.
const ref = (partial: Record<string, unknown>) =>
	partial as unknown as Parameters<typeof hasMetaReferralSignal>[0];

describe("hasMetaReferralSignal (Meta-label gate for inbound referrals)", () => {
	it("returns true for an attributable ad referral", () => {
		expect(
			hasMetaReferralSignal(ref({ sourceType: "ad", sourceId: "120xyz" })),
		).toBe(true);
	});

	it("returns true for an attributable post referral", () => {
		expect(hasMetaReferralSignal(ref({ sourceType: "post" }))).toBe(true);
	});

	it("returns true for a URL-only referral (no source_type/source_id)", () => {
		// The 46-conversation cohort: Meta sent only a fb.me click-through link.
		expect(
			hasMetaReferralSignal(ref({ sourceUrl: "https://fb.me/902H9ep6E" })),
		).toBe(true);
	});

	it("returns true for a referral carrying only a headline or body", () => {
		expect(hasMetaReferralSignal(ref({ headline: "Spring sale" }))).toBe(true);
		expect(hasMetaReferralSignal(ref({ body: "Tap to chat" }))).toBe(true);
	});

	it("returns false when no referral object is present", () => {
		expect(hasMetaReferralSignal(undefined)).toBe(false);
		expect(hasMetaReferralSignal(null)).toBe(false);
	});

	it("returns false for an empty/hollow referral with no usable field", () => {
		// e.g. a referral object that normalized to all-undefined fields.
		expect(
			hasMetaReferralSignal(
				ref({
					sourceType: undefined,
					sourceId: undefined,
					sourceUrl: undefined,
					headline: undefined,
					body: undefined,
				}),
			),
		).toBe(false);
	});
});
