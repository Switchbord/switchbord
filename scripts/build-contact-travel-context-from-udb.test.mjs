import { describe, expect, it } from "vitest";
import {
	buildContextFromUdbRows,
	derivePartyFromPax,
	resolveMasterDataId,
	roomingHighlightsFromPax,
} from "./build-contact-travel-context-from-udb.mjs";

const reservations = [
	{
		travio_id: 614892,
		status: 3,
		status_name: "Confirmed",
		departure_date: "2024-08-25",
		return_date: "2024-09-01",
		destination: "Villaggio Aquilia",
		pax_count: 3,
	},
	{
		travio_id: 614429,
		status: 4,
		status_name: "Completed",
		departure_date: "2024-08-25",
		return_date: "2024-09-01",
		destination: "Villaggio Bahja",
		pax_count: 3,
	},
	{
		travio_id: 614473,
		status: 0,
		status_name: "Quote",
		departure_date: "2024-08-25",
		return_date: "2024-09-01",
		destination: "Costa del Salento Village",
		pax_count: 3,
	},
];

const paxRows = [
	{
		reservation_travio_id: 614892,
		cat: "AD",
		birth_date: "1972-06-17",
		source_payload: {
			nome: "Massimo",
			cognome: "Sangiacomo",
			num_doc: "AB123456",
			note_rooming:
				"cliente intollerante al lattosio camera al 1°piano vicino al corpo centrale",
		},
	},
	{
		reservation_travio_id: 614892,
		cat: "AD",
		birth_date: "1969-11-03",
		source_payload: { nome: "Luisella", cognome: "Gragnaniello" },
	},
	{
		reservation_travio_id: 614892,
		cat: "CH",
		birth_date: "2010-02-23",
		source_payload: { nome: "Andrea", cognome: "Sangiacomo" },
	},
];

describe("build-contact-travel-context-from-udb", () => {
	it("derives party composition and child age from Travio pax birth dates", () => {
		expect(derivePartyFromPax(paxRows, "2024-08-25")).toEqual({
			typicalPaxCount: 3,
			adultsCount: 2,
			childrenCount: 1,
			childrenAges: [14],
			confidence: "high",
		});
	});

	it("counts age-derived adults when Travio category is missing", () => {
		expect(
			derivePartyFromPax(
				[
					{ birth_date: "1980-05-01", source_payload: {} },
					{ birth_date: "2012-09-01", source_payload: {} },
				],
				"2026-08-20",
			),
		).toEqual({
			typicalPaxCount: 2,
			adultsCount: 1,
			childrenCount: 1,
			childrenAges: [13],
			confidence: "high",
		});
	});

	it("requires --contact-id and matching contact metadata for master-data overrides", () => {
		expect(() =>
			resolveMasterDataId(
				{ sourceClientMasterDataId: "286738" },
				{ masterDataId: "286738" },
			),
		).toThrow("master_data_id_override_requires_contact_id");
		expect(() =>
			resolveMasterDataId(
				{ sourceClientMasterDataId: "111" },
				{ masterDataId: "286738", contactId: "contact-1" },
			),
		).toThrow("master_data_id_override_mismatch");
		expect(
			resolveMasterDataId(
				{ sourceClientMasterDataId: "286738" },
				{ masterDataId: "286738", contactId: "contact-1" },
			),
		).toBe("286738");
	});

	it("reduces rooming notes to safe highlights without names/documents", () => {
		const highlights = roomingHighlightsFromPax(paxRows);
		expect(highlights).toEqual([
			"Esigenza alimentare: intolleranza al lattosio",
			"Preferenza camera: primo piano, vicino al corpo centrale",
		]);
		expect(JSON.stringify(highlights)).not.toContain("Sangiacomo");
		expect(JSON.stringify(highlights)).not.toContain("AB123456");
	});

	it("builds bounded gb_travel_context_v1 from reservations and pax rows", () => {
		const ctx = buildContextFromUdbRows({ reservations, paxRows });
		expect(ctx?.version).toBe("gb_travel_context_v1");
		expect(ctx?.party).toMatchObject({
			typicalPaxCount: 3,
			adultsCount: 2,
			childrenCount: 1,
			childrenAges: [14],
		});
		expect(ctx?.preferences?.seasonality).toEqual(["agosto"]);
		expect(ctx?.preferences?.confirmedDestinations).toContain(
			"Villaggio Aquilia",
		);
		expect(ctx?.history?.lastConfirmedTrip).toMatchObject({
			reservationId: "614892",
			destination: "Villaggio Aquilia",
			departureDate: "2024-08-25",
			returnDate: "2024-09-01",
			paxCount: 3,
			status: 3,
			statusName: "Confirmed",
		});
		expect(ctx?.operatorHighlights).toContain(
			"Esigenza alimentare: intolleranza al lattosio",
		);
		const serialized = JSON.stringify(ctx);
		expect(serialized).not.toContain("Massimo");
		expect(serialized).not.toContain("Luisella");
		expect(serialized).not.toContain("Sangiacomo");
		expect(serialized).not.toContain("AB123456");
		expect(serialized).not.toContain("source_payload");
	});
});
