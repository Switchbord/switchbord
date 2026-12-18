import { describe, expect, it } from "vitest";
import {
	campaignMetadataV1Schema,
	campaignResponseRoutesSchema,
	isCampaignOptOutLabel,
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
		requireRenderedBodySanityCheck: true,
	},
	responderAutomation: {
		enabled: true,
		agentId: "agent-1",
		agentVersion: "futura-pilot:v1",
		modelProvider: "anthropic",
		modelId: "claude-3-5-haiku-20241022",
		runtimeKind: "external_switchbot",
		endpointUrl: "https://switchbot.example.com",
		mode: "campaign_replies",
		draftOnly: true,
	},
} as const;

describe("campaign v1 metadata contracts", () => {
	it("requires exact opt-out labels, including localized quick replies", () => {
		for (const label of [
			" STOP ",
			"Non contattarmi più",
			"Abmelden",
			"SE DÉSABONNER",
			"退订",
		])
			expect(isCampaignOptOutLabel(label)).toBe(true);
		for (const label of ["Don't STOP", "Non mi interessa", "More info"])
			expect(isCampaignOptOutLabel(label)).toBe(false);
	});
	it("retains the source breakdown but not the private audience hash", () => {
		const receipt = {
			materializedCount: 0,
			materializedAt: "2026-01-01T00:00:00.000Z",
			sourceCount: 13,
			skippedOptOutCount: 3,
			skippedMissingOptInCount: 7,
			skippedDeletedCount: 2,
			duplicateCount: 1,
			duplicatePhoneCount: 1,
			invalidCount: 0,
		};
		expect(
			campaignMetadataV1Schema.parse({
				materialization: { ...receipt, audienceHash: "internal" },
			}).materialization,
		).toEqual(receipt);
		expect(
			campaignMetadataV1Schema.safeParse({
				materialization: { ...receipt, skippedMissingOptInCount: -1 },
			}).success,
		).toBe(false);
	});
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

	it("accepts new Futura Flow route ids used by v14/v15 templates", () => {
		expect(
			campaignResponseRoutesSchema.parse({
				FUT14_SEND_2_IDEAS: {
					label: "Sì, 2 idee",
					actions: [
						{ type: "tag_contact", tagLabel: "futura_interested" },
						{
							type: "start_journey",
							journeyKey: "quote_qualification_futura_v1",
						},
					],
				},
				futura_quote_only: {
					label: "Solo preventivo",
					actions: [
						{ type: "tag_contact", tagLabel: "futura_quote_only" },
						{
							type: "start_journey",
							journeyKey: "quote_qualification_futura_v1",
						},
					],
				},
				FUT15_SHOW_OPTIONS: {
					label: "Vedi proposte",
					actions: [
						{
							type: "start_journey",
							journeyKey: "quote_qualification_futura_v1",
						},
					],
				},
				FUT15_CALL_ELISA: {
					label: "Parla con Elisa",
					actions: [
						{ type: "tag_contact", tagLabel: "futura_call_requested" },
						{ type: "open_conversation", queue: "sales" },
					],
				},
			}),
		).toMatchObject({
			FUT14_SEND_2_IDEAS: { label: "Sì, 2 idee" },
			futura_quote_only: { label: "Solo preventivo" },
			FUT15_SHOW_OPTIONS: { label: "Vedi proposte" },
			FUT15_CALL_ELISA: { label: "Parla con Elisa" },
		});
	});

	it("accepts rendered body sanity check launch safety flag", () => {
		expect(
			campaignMetadataV1Schema.parse({
				...futuraMetadata,
				launchSafety: {
					requireRenderedBodySanityCheck: true,
				},
			}).launchSafety,
		).toEqual({ requireRenderedBodySanityCheck: true });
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
