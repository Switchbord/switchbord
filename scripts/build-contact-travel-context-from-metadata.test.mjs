import { describe, expect, it } from "vitest";
import { buildContext } from "./build-contact-travel-context-from-metadata.mjs";

describe("build-contact-travel-context-from-metadata buildContext", () => {
	it("maps real GB campaign-tooling metadata into bounded gb_travel_context_v1", () => {
		const ctx = buildContext({
			first_name: "Giovanni",
			historic_pax: "3",
			all_confirms: 3,
			total_confirmed: "3",
			recent_quotes: "2",
			ltv_net: 5400,
			destinations: "Green Garden Club|Hotel La Playa|Porto Rosa Beach Resort",
			latest_quote_destination: "Riva Marina Resort",
			latest_quote_departure: "2026-07-26",
			augustCampaignMicroTags: ["agosto_zerop"],
			score_reasons: "Booked in 2025, 3+ Past Bookings, Family Size (3+ pax)",
			client_master_data_id: "334785",
		});

		expect(ctx?.version).toBe("gb_travel_context_v1");
		expect(ctx?.party?.typicalPaxCount).toBe(3);
		expect(ctx?.party?.familyMembers?.[0]?.firstName).toBe("Giovanni");
		expect(ctx?.history?.confirmedCount).toBe(3);
		expect(ctx?.history?.quotedCount).toBe(2);
		expect(ctx?.history?.recentQuotes?.[0]?.destination).toBe(
			"Riva Marina Resort",
		);
		expect(ctx?.preferences?.historicalDestinations).toContain(
			"Green Garden Club",
		);
		expect(ctx?.preferences?.quotedDestinations).toContain(
			"Riva Marina Resort",
		);
		expect(ctx?.preferences?.seasonality).toEqual(["agosto"]);
		expect(ctx?.preferences?.preferredMonths).toEqual([7]);
		expect(ctx?.commercial?.ltvNet).toBe(5400);
		// per-pax = 5400 / (3 confirms * 3 pax) = 600 -> banded signal present
		expect(ctx?.commercial?.budgetSignals?.[0]).toMatch(/^historical_per_pax_/);
		expect(ctx?.operatorHighlights).toContain(
			"Booked in 2025, 3+ Past Bookings, Family Size (3+ pax)",
		);
	});

	it("derives quoted context from green_garden_list2b_context when present", () => {
		const ctx = buildContext({
			first_name: "Sara",
			green_garden_list2b_context: {
				june_quote_count: "5",
				primary_dest_quoted: "Villaggio Porto Rhoca",
			},
		});
		expect(ctx?.history?.quotedCount).toBe(5);
		expect(ctx?.preferences?.quotedDestinations).toContain(
			"Villaggio Porto Rhoca",
		);
		expect(ctx?.history?.recentQuotes?.[0]?.destination).toBe(
			"Villaggio Porto Rhoca",
		);
	});

	it("returns null when metadata has no usable travel signal", () => {
		expect(buildContext({ source: "some_import", sourceRank: 10 })).toBeNull();
		expect(buildContext({})).toBeNull();
	});

	it("ignores out-of-range / non-numeric values rather than emitting garbage", () => {
		const ctx = buildContext({
			first_name: "Test",
			historic_pax: "not-a-number",
			ltv_net: "-50",
			all_confirms: 2,
		});
		// historic_pax invalid -> no typicalPaxCount; negative ltv dropped
		expect(ctx?.party?.typicalPaxCount).toBeUndefined();
		expect(ctx?.commercial?.ltvNet).toBeUndefined();
		expect(ctx?.history?.confirmedCount).toBe(2);
	});
});
