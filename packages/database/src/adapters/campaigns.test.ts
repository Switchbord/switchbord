import { describe, expect, it } from "vitest";
import { mapCampaignRowToDomain } from "./campaigns";

const metadata = {
	audienceDefinition: {
		kind: "tags",
		tagLabels: ["Futura"],
	},
	templateBinding: {
		templateName: "futura_initial_campaign",
		locale: "it",
		variables: [
			{ component: "body", index: 0, source: "literal", value: "Max" },
		],
	},
	responseRoutes: {
		futura_not_booked: {
			label: "Non ho prenotato",
			actions: [{ type: "tag_contact", tagLabel: "futura_not_booked" }],
		},
		futura_already_booked: {
			label: "Ho già prenotato",
			actions: [{ type: "tag_contact", tagLabel: "futura_already_booked" }],
		},
		marketing_opt_out: {
			label: "Non contattatemi",
			actions: [{ type: "record_opt_out", reason: "marketing_button" }],
		},
	},
	launchSafety: { requireDryRun: true },
} as const;

describe("campaign adapters", () => {
	it("maps persisted campaign v1 metadata back to the domain campaign", () => {
		expect(
			mapCampaignRowToDomain({
				id: "campaign-1",
				name: "Futura",
				audience: "Futura contacts",
				status: "draft",
				send_start_at: "2026-04-28T10:00:00.000Z",
				metadata,
			}),
		).toMatchObject({
			id: "campaign-1",
			name: "Futura",
			audience: "Futura contacts",
			status: "draft",
			sendStartAt: "2026-04-28T10:00:00.000Z",
			metadata,
		});
	});
});
