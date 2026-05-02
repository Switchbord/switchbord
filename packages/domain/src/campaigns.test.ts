import { describe, expect, it } from "vitest";
import {
	campaignMetadataV1Schema,
	campaignResponseRoutesSchema,
} from "./campaigns";

const futuraMetadata = {
	audienceDefinition: {
		kind: "tags",
		tagIds: ["tag-vip"],
		tagLabels: ["Futura"],
		snapshotAt: "2026-04-27T07:00:00.000Z",
	},
	templateBinding: {
		templateName: "futura_initial_campaign",
		locale: "it",
		variables: [
			{
				component: "body",
				index: 0,
				source: "contact.first_name",
				fallback: "cliente",
			},
		],
	},
	responseRoutes: {
		futura_not_booked: {
			label: "Non ho ancora prenotato",
			actions: [
				{ type: "tag_contact", tagLabel: "futura_not_booked" },
				{ type: "open_conversation" },
			],
		},
		futura_already_booked: {
			label: "Ho già prenotato",
			actions: [
				{ type: "tag_contact", tagLabel: "futura_already_booked" },
				{ type: "tag_conversation", labelName: "Needs follow-up" },
				{ type: "start_journey", journeyId: "journey-thanks" },
			],
		},
		marketing_opt_out: {
			label: "Non voglio ricevere messaggi",
			actions: [{ type: "record_opt_out", reason: "marketing_button" }],
		},
	},
	launchSafety: {
		requireDryRun: true,
		maxRecipients: 500,
		requireOptOutFooter: true,
	},
} as const;

describe("campaign v1 metadata contracts", () => {
	it("accepts the Futura initial campaign audience, template, route, and safety metadata", () => {
		expect(campaignMetadataV1Schema.parse(futuraMetadata)).toEqual(
			futuraMetadata,
		);
	});

	it("rejects invalid response route button ids", () => {
		expect(() =>
			campaignResponseRoutesSchema.parse({
				"Futura Not Booked": {
					label: "Bad id",
					actions: [{ type: "open_conversation" }],
				},
			}),
		).toThrow();

		expect(() =>
			campaignResponseRoutesSchema.parse({
				futura_notbooked: {
					label: "Typo id",
					actions: [{ type: "open_conversation" }],
				},
			}),
		).toThrow();
	});

	it("rejects unsupported response route action types", () => {
		expect(() =>
			campaignResponseRoutesSchema.parse({
				futura_not_booked: {
					label: "Bad action",
					actions: [{ type: "send_whatsapp_message" }],
				},
			}),
		).toThrow();
	});
});
