import { describe, expect, it, vi } from "vitest";
import type { KnownTemplate, MetaTemplateListResponse } from "./index";
import {
	buildMetaSendPayload,
	extractMetaWebhookSignals,
	fetchMetaTemplates,
	parseMetaSendResponse,
	providerConstraints,
	resolveProviderApiVersion,
	summarizeWebhookEnvelope,
	validateTemplateSend,
} from "./index";

describe("buildMetaSendPayload", () => {
	it("builds a text payload for freeform sends", () => {
		const payload = buildMetaSendPayload({
			to: "15551234567",
			body: "Hello from GB",
			sendMode: "freeform",
		});

		expect(payload).toEqual({
			messaging_product: "whatsapp",
			recipient_type: "individual",
			to: "+15551234567",
			type: "text",
			text: {
				preview_url: true,
				body: "Hello from GB",
			},
		});
	});

	it("builds a reaction payload that references the target WhatsApp message id", () => {
		const payload = buildMetaSendPayload({
			to: "+155****4567",
			body: "👍",
			sendMode: "reaction",
			reactionTargetProviderMessageId: "wamid.target.1",
		});

		expect(payload).toEqual({
			messaging_product: "whatsapp",
			recipient_type: "individual",
			to: "+155****4567",
			type: "reaction",
			reaction: {
				message_id: "wamid.target.1",
				emoji: "👍",
			},
		});
	});

	it("throws when a reaction send is missing the target WhatsApp message id", () => {
		expect(() =>
			buildMetaSendPayload({
				to: "+155****4567",
				body: "👍",
				sendMode: "reaction",
			}),
		).toThrowError("reaction_target_message_id_required");
	});

	it("adds a reply context to a freeform text send", () => {
		const payload = buildMetaSendPayload({
			to: "15551234567",
			body: "Sure, here it is",
			sendMode: "freeform",
			replyToProviderMessageId: "wamid.quoted.1",
		});

		expect(payload).toEqual({
			messaging_product: "whatsapp",
			recipient_type: "individual",
			to: "+15551234567",
			type: "text",
			text: { preview_url: true, body: "Sure, here it is" },
			context: { message_id: "wamid.quoted.1" },
		});
	});

	it("adds a reply context to a media send", () => {
		const payload = buildMetaSendPayload({
			to: "15551234567",
			body: "",
			sendMode: "media",
			mediaUrl: "https://cdn.example.com/a.jpg",
			mediaType: "image",
			replyToProviderMessageId: "wamid.quoted.2",
		}) as Record<string, unknown>;

		expect(payload.type).toBe("image");
		expect(payload.context).toEqual({ message_id: "wamid.quoted.2" });
	});

	it("omits the reply context when no reply target is given", () => {
		const payload = buildMetaSendPayload({
			to: "15551234567",
			body: "No quote here",
			sendMode: "freeform",
		}) as Record<string, unknown>;

		expect(payload.context).toBeUndefined();
	});

	it("builds a template payload and normalizes the language code", () => {
		const payload = buildMetaSendPayload({
			to: "+15551234567",
			body: "",
			sendMode: "template",
			templateName: "flight_update_v1",
			templateLanguage: "en-US",
		});

		expect(payload).toEqual({
			messaging_product: "whatsapp",
			recipient_type: "individual",
			to: "+15551234567",
			type: "template",
			template: {
				name: "flight_update_v1",
				language: {
					code: "en_US",
				},
			},
		});
	});

	it("builds a template payload with body parameters for approved template variables", () => {
		const templateComponents = [
			{
				type: "body" as const,
				parameters: [{ type: "text" as const, text: "Maria" }],
			},
		];
		const payload = buildMetaSendPayload({
			to: "+155****4567",
			body: "Ciao Maria",
			sendMode: "template",
			templateName: "futura_initial_campaign",
			templateLanguage: "it",
			templateComponents,
		});

		expect(payload).toEqual({
			messaging_product: "whatsapp",
			recipient_type: "individual",
			to: "+155****4567",
			type: "template",
			template: {
				name: "futura_initial_campaign",
				language: {
					code: "it",
				},
				components: templateComponents,
			},
		});
	});

	it("throws when a template send does not include a template name", () => {
		expect(() =>
			buildMetaSendPayload({
				to: "+15551234567",
				body: "",
				sendMode: "template",
			}),
		).toThrowError("template_name_required");
	});

	it("builds an image media payload", () => {
		const payload = buildMetaSendPayload({
			to: "15551234567",
			body: "",
			sendMode: "media",
			mediaUrl: "https://example.com/photo.jpg",
			mediaType: "image",
			mediaCaption: "Check this out",
		});

		expect(payload).toEqual({
			messaging_product: "whatsapp",
			recipient_type: "individual",
			to: "+15551234567",
			type: "image",
			image: {
				link: "https://example.com/photo.jpg",
				caption: "Check this out",
			},
		});
	});

	it("builds a video media payload", () => {
		const payload = buildMetaSendPayload({
			to: "15551234567",
			body: "",
			sendMode: "media",
			mediaUrl: "https://example.com/video.mp4",
			mediaType: "video",
		});

		expect(payload).toEqual({
			messaging_product: "whatsapp",
			recipient_type: "individual",
			to: "+15551234567",
			type: "video",
			video: {
				link: "https://example.com/video.mp4",
			},
		});
	});

	it("builds a document media payload with filename", () => {
		const payload = buildMetaSendPayload({
			to: "15551234567",
			body: "",
			sendMode: "media",
			mediaUrl: "https://example.com/invoice.pdf",
			mediaType: "document",
			mediaCaption: "Your invoice",
			mediaFilename: "invoice-2026.pdf",
		});

		expect(payload).toEqual({
			messaging_product: "whatsapp",
			recipient_type: "individual",
			to: "+15551234567",
			type: "document",
			document: {
				link: "https://example.com/invoice.pdf",
				caption: "Your invoice",
				filename: "invoice-2026.pdf",
			},
		});
	});

	it("builds an audio media payload (no caption, no filename)", () => {
		const payload = buildMetaSendPayload({
			to: "15551234567",
			body: "",
			sendMode: "media",
			mediaUrl: "https://example.com/voice.ogg",
			mediaType: "audio",
		});

		expect(payload).toEqual({
			messaging_product: "whatsapp",
			recipient_type: "individual",
			to: "+15551234567",
			type: "audio",
			audio: {
				link: "https://example.com/voice.ogg",
			},
		});
	});

	it("omits filename for non-document media types", () => {
		const payload = buildMetaSendPayload({
			to: "15551234567",
			body: "",
			sendMode: "media",
			mediaUrl: "https://example.com/photo.jpg",
			mediaType: "image",
			mediaFilename: "should-be-ignored.jpg",
		}) as Record<string, unknown>;

		const imageObj = payload.image as Record<string, unknown>;
		expect(imageObj.filename).toBeUndefined();
	});

	it("throws when media send is missing mediaUrl", () => {
		expect(() =>
			buildMetaSendPayload({
				to: "+15551234567",
				body: "",
				sendMode: "media",
				mediaType: "image",
			}),
		).toThrowError("media_url_required");
	});

	it("throws when media send is missing mediaType", () => {
		expect(() =>
			buildMetaSendPayload({
				to: "+15551234567",
				body: "",
				sendMode: "media",
				mediaUrl: "https://example.com/photo.jpg",
			}),
		).toThrowError("media_type_required");
	});

	// -------------------------------------------------------------------------
	// Interactive — button type
	// -------------------------------------------------------------------------

	it("builds an interactive button payload with 2 buttons", () => {
		const payload = buildMetaSendPayload({
			to: "15551234567",
			body: "Pick one",
			sendMode: "interactive",
			interactiveType: "button",
			interactiveButtons: [
				{ id: "yes", title: "Yes" },
				{ id: "no", title: "No" },
			],
		});

		expect(payload).toEqual({
			messaging_product: "whatsapp",
			recipient_type: "individual",
			to: "+15551234567",
			type: "interactive",
			interactive: {
				type: "button",
				body: { text: "Pick one" },
				action: {
					buttons: [
						{ type: "reply", reply: { id: "yes", title: "Yes" } },
						{ type: "reply", reply: { id: "no", title: "No" } },
					],
				},
			},
		});
	});

	it("includes a text header in interactive button payload", () => {
		const payload = buildMetaSendPayload({
			to: "15551234567",
			body: "Question",
			sendMode: "interactive",
			interactiveType: "button",
			interactiveButtons: [{ id: "ok", title: "OK" }],
			interactiveHeader: { type: "text", text: "Important" },
		});

		expect(payload).toEqual({
			messaging_product: "whatsapp",
			recipient_type: "individual",
			to: "+15551234567",
			type: "interactive",
			interactive: {
				type: "button",
				header: { type: "text", text: "Important" },
				body: { text: "Question" },
				action: {
					buttons: [{ type: "reply", reply: { id: "ok", title: "OK" } }],
				},
			},
		});
	});

	it("includes footer text in interactive button payload", () => {
		const payload = buildMetaSendPayload({
			to: "15551234567",
			body: "Choose",
			sendMode: "interactive",
			interactiveType: "button",
			interactiveButtons: [{ id: "a", title: "A" }],
			interactiveFooter: { text: "Terms apply" },
		});

		expect(payload).toEqual({
			messaging_product: "whatsapp",
			recipient_type: "individual",
			to: "+15551234567",
			type: "interactive",
			interactive: {
				type: "button",
				body: { text: "Choose" },
				footer: { text: "Terms apply" },
				action: {
					buttons: [{ type: "reply", reply: { id: "a", title: "A" } }],
				},
			},
		});
	});

	it("throws when interactiveType is missing", () => {
		expect(() =>
			buildMetaSendPayload({
				to: "+15551234567",
				body: "Hello",
				sendMode: "interactive",
			}),
		).toThrowError("interactive_type_required");
	});

	it("throws when interactiveType is button but no buttons are provided", () => {
		expect(() =>
			buildMetaSendPayload({
				to: "+15551234567",
				body: "Hello",
				sendMode: "interactive",
				interactiveType: "button",
			}),
		).toThrowError("interactive_buttons_required");
	});

	it("throws when interactiveType is button but buttons array is empty", () => {
		expect(() =>
			buildMetaSendPayload({
				to: "+15551234567",
				body: "Hello",
				sendMode: "interactive",
				interactiveType: "button",
				interactiveButtons: [],
			}),
		).toThrowError("interactive_buttons_required");
	});

	// -------------------------------------------------------------------------
	// Interactive — list type
	// -------------------------------------------------------------------------

	it("builds an interactive list payload with sections and rows", () => {
		const payload = buildMetaSendPayload({
			to: "15551234567",
			body: "Choose an option",
			sendMode: "interactive",
			interactiveType: "list",
			interactiveListSections: [
				{
					title: "Section 1",
					rows: [
						{ id: "r1", title: "Row 1", description: "First row" },
						{ id: "r2", title: "Row 2" },
					],
				},
				{
					rows: [{ id: "r3", title: "Row 3" }],
				},
			],
		});

		expect(payload).toEqual({
			messaging_product: "whatsapp",
			recipient_type: "individual",
			to: "+15551234567",
			type: "interactive",
			interactive: {
				type: "list",
				body: { text: "Choose an option" },
				action: {
					button: "View options",
					sections: [
						{
							title: "Section 1",
							rows: [
								{ id: "r1", title: "Row 1", description: "First row" },
								{ id: "r2", title: "Row 2" },
							],
						},
						{
							rows: [{ id: "r3", title: "Row 3" }],
						},
					],
				},
			},
		});
	});

	it("uses custom button label for interactive list", () => {
		const payload = buildMetaSendPayload({
			to: "15551234567",
			body: "Pick",
			sendMode: "interactive",
			interactiveType: "list",
			interactiveListButtonLabel: "Browse menu",
			interactiveListSections: [{ rows: [{ id: "i1", title: "Item 1" }] }],
		}) as Record<string, unknown>;

		const interactive = payload.interactive as Record<string, unknown>;
		const action = interactive.action as Record<string, unknown>;
		expect(action.button).toBe("Browse menu");
	});

	it("defaults list button label to 'View options' when not provided", () => {
		const payload = buildMetaSendPayload({
			to: "15551234567",
			body: "Pick",
			sendMode: "interactive",
			interactiveType: "list",
			interactiveListSections: [{ rows: [{ id: "i1", title: "Item 1" }] }],
		}) as Record<string, unknown>;

		const interactive = payload.interactive as Record<string, unknown>;
		const action = interactive.action as Record<string, unknown>;
		expect(action.button).toBe("View options");
	});

	it("includes header and footer in interactive list payload", () => {
		const payload = buildMetaSendPayload({
			to: "15551234567",
			body: "Body text",
			sendMode: "interactive",
			interactiveType: "list",
			interactiveHeader: { type: "text", text: "Menu" },
			interactiveFooter: { text: "Thanks" },
			interactiveListSections: [{ rows: [{ id: "x", title: "X" }] }],
		}) as Record<string, unknown>;

		const interactive = payload.interactive as Record<string, unknown>;
		expect(interactive.header).toEqual({ type: "text", text: "Menu" });
		expect(interactive.footer).toEqual({ text: "Thanks" });
	});

	it("throws when interactiveType is list but sections are missing", () => {
		expect(() =>
			buildMetaSendPayload({
				to: "+15551234567",
				body: "Hello",
				sendMode: "interactive",
				interactiveType: "list",
			}),
		).toThrowError("interactive_list_sections_required");
	});

	it("throws when interactiveType is list but sections array is empty", () => {
		expect(() =>
			buildMetaSendPayload({
				to: "+155****4567",
				body: "Hello",
				sendMode: "interactive",
				interactiveType: "list",
				interactiveListSections: [],
			}),
		).toThrowError("interactive_list_sections_required");
	});

	// -------------------------------------------------------------------------
	// Interactive — flow type
	// -------------------------------------------------------------------------

	it("builds an interactive flow payload with exact Meta shape", () => {
		const payload = buildMetaSendPayload({
			to: "15551234567",
			body: "Completa il modulo",
			sendMode: "interactive",
			interactiveType: "flow",
			interactiveHeader: { type: "text", text: "Futura" },
			interactiveFooter: { text: "GB Viaggi" },
			flowId: "flow-123",
			flowToken: "journey_run:run-1:node:node-1",
			flowCta: "Apri",
			flowAction: "navigate",
			flowActionPayload: {
				screen: "QUOTE_INTEREST",
				data: { campaignId: "campaign-1" },
			},
		});

		expect(payload).toEqual({
			messaging_product: "whatsapp",
			recipient_type: "individual",
			to: "+15551234567",
			type: "interactive",
			interactive: {
				type: "flow",
				header: { type: "text", text: "Futura" },
				body: { text: "Completa il modulo" },
				footer: { text: "GB Viaggi" },
				action: {
					name: "flow",
					parameters: {
						flow_message_version: "3",
						flow_id: "flow-123",
						flow_token: "journey_run:run-1:node:node-1",
						flow_cta: "Apri",
						flow_action: "navigate",
						flow_action_payload: {
							screen: "QUOTE_INTEREST",
							data: { campaignId: "campaign-1" },
						},
					},
				},
			},
		});
	});

	it("requires flowId and flowToken for interactive flow payloads", () => {
		expect(() =>
			buildMetaSendPayload({
				to: "+155****4567",
				body: "Hello",
				sendMode: "interactive",
				interactiveType: "flow",
				flowToken: "token-1",
			}),
		).toThrowError("flow_id_required");

		expect(() =>
			buildMetaSendPayload({
				to: "+155****4567",
				body: "Hello",
				sendMode: "interactive",
				interactiveType: "flow",
				flowId: "flow-1",
			}),
		).toThrowError("flow_token_required");
	});

	it("rejects non-text headers for interactive flow payloads", () => {
		expect(() =>
			buildMetaSendPayload({
				to: "+155****4567",
				body: "Hello",
				sendMode: "interactive",
				interactiveType: "flow",
				interactiveHeader: {
					type: "image",
					image: { link: "https://example.com/header.png" },
				},
				flowId: "flow-1",
				flowToken: "token-1",
			}),
		).toThrowError("flow_header_text_required");
	});

	it("preserves recipient normalization for interactive flow payloads", () => {
		const payload = buildMetaSendPayload({
			to: "39 333 123 4567",
			body: "Hello",
			sendMode: "interactive",
			interactiveType: "flow",
			flowId: "flow-1",
			flowToken: "token-1",
		});

		expect(payload.to).toBe("+393331234567");
	});

	// -------------------------------------------------------------------------
	// Interactive — body fallback / override
	// -------------------------------------------------------------------------

	it("falls back to body when interactiveBody is not provided", () => {
		const payload = buildMetaSendPayload({
			to: "15551234567",
			body: "Fallback text",
			sendMode: "interactive",
			interactiveType: "button",
			interactiveButtons: [{ id: "b1", title: "B1" }],
		}) as Record<string, unknown>;

		const interactive = payload.interactive as Record<string, unknown>;
		const body = interactive.body as Record<string, unknown>;
		expect(body.text).toBe("Fallback text");
	});

	it("uses interactiveBody over body when both are provided", () => {
		const payload = buildMetaSendPayload({
			to: "15551234567",
			body: "Ignored",
			sendMode: "interactive",
			interactiveType: "button",
			interactiveBody: "Override text",
			interactiveButtons: [{ id: "b1", title: "B1" }],
		}) as Record<string, unknown>;

		const interactive = payload.interactive as Record<string, unknown>;
		const body = interactive.body as Record<string, unknown>;
		expect(body.text).toBe("Override text");
	});
});

describe("parseMetaSendResponse", () => {
	it("extracts the provider message id and status", () => {
		expect(
			parseMetaSendResponse({
				messaging_product: "whatsapp",
				contacts: [{ input: "+155****4567", wa_id: "15551234567" }],
				messages: [{ id: "wamid.HBgN", message_status: "accepted" }],
			}),
		).toEqual({
			contacts: [{ input: "+155****4567", wa_id: "15551234567" }],
			messages: [{ id: "wamid.HBgN", message_status: "accepted" }],
		});
	});

	it("returns null for malformed provider responses", () => {
		expect(parseMetaSendResponse({ ok: true })).toBeNull();
	});
});

describe("extractMetaWebhookSignals", () => {
	const envelopeWithMessage = (message: Record<string, unknown>) => ({
		object: "whatsapp_business_account" as const,
		entry: [
			{
				id: "waba-replies",
				changes: [
					{
						field: "messages",
						value: {
							metadata: {
								phone_number_id: "pnid-replies",
								display_phone_number: "+155****3333",
							},
							contacts: [{ wa_id: "15551234567", profile: { name: "Alice" } }],
							messages: [
								{
									id: "wamid.reply",
									from: "15551234567",
									timestamp: "1711111111",
									...message,
								},
							],
						},
					},
				],
			},
		],
	});

	it("captures the quoted provider message id from a text reply's context", () => {
		const signals = extractMetaWebhookSignals(
			envelopeWithMessage({
				type: "text",
				text: { body: "Yes please" },
				context: { id: "wamid.original.1", from: "15551234567" },
			}),
		);

		expect(signals.messages[0].quotedProviderMessageId).toBe(
			"wamid.original.1",
		);
	});

	it("does not set a quoted provider message id for reaction messages", () => {
		const signals = extractMetaWebhookSignals(
			envelopeWithMessage({
				type: "reaction",
				reaction: { message_id: "wamid.target.1", emoji: "👍" },
				context: { id: "wamid.original.1" },
			}),
		);

		expect(signals.messages[0].quotedProviderMessageId).toBeUndefined();
		expect(signals.messages[0].reaction?.targetProviderMessageId).toBe(
			"wamid.target.1",
		);
	});

	it("leaves the quoted provider message id unset when there is no context", () => {
		const signals = extractMetaWebhookSignals(
			envelopeWithMessage({ type: "text", text: { body: "Hi" } }),
		);

		expect(signals.messages[0].quotedProviderMessageId).toBeUndefined();
	});

	it("surfaces Cloud API unsupported-message error details in the normalized body", () => {
		const signals = extractMetaWebhookSignals(
			envelopeWithMessage({
				type: "unsupported",
				unsupported: { type: "video_note" },
				errors: [
					{
						code: 131051,
						title: "Message type unknown",
						error_data: {
							details: "Message type is currently not supported.",
						},
					},
				],
			}),
		);

		expect(signals.messages[0]).toMatchObject({
			type: "unsupported",
			body: "[unsupported] Message type is currently not supported.",
			raw: {
				unsupported: { type: "video_note" },
			},
		});
	});

	it("normalizes CTWA referral payloads and future URL params", () => {
		const signals = extractMetaWebhookSignals(
			envelopeWithMessage({
				type: "text",
				text: { body: "Info" },
				referral: {
					source_type: "ad",
					source_id: "120244827755120050",
					source_url:
						"https://example.com/landing?utm_source=meta&utm_medium=paid&utm_campaign=summer&fbclid=fb-1&ad_id=ad-1&campaign_id=camp-1",
					headline: "api.whatsapp.com",
					body: "Ad body",
					media_type: "image",
					image_url: "https://example.com/ad.jpg",
					ctwa_clid: "ARAk-test-click-id",
					welcome_message: { text: "Ciao!" },
				},
			}),
		);

		expect(signals.messages[0].referral).toMatchObject({
			sourceType: "ad",
			sourceId: "120244827755120050",
			ctwaClid: "ARAk-test-click-id",
			headline: "api.whatsapp.com",
			body: "Ad body",
			mediaType: "image",
			imageUrl: "https://example.com/ad.jpg",
			welcomeMessageText: "Ciao!",
			utm: {
				source: "meta",
				medium: "paid",
				campaign: "summer",
			},
			fbclid: "fb-1",
			adId: "ad-1",
			campaignId: "camp-1",
		});
	});

	it("does not throw on malformed CTWA referral source URLs", () => {
		const signals = extractMetaWebhookSignals(
			envelopeWithMessage({
				type: "text",
				text: { body: "Info" },
				referral: {
					source_type: "ad",
					source_id: "source-1",
					source_url: "not a url %%%",
				},
			}),
		);

		expect(signals.messages[0].referral?.urlParams).toEqual({});
	});

	it("normalizes template quick reply button payload and keeps a useful body", () => {
		const signals = extractMetaWebhookSignals(
			envelopeWithMessage({
				type: "button",
				button: {
					payload: "futura_not_booked",
					text: "Non ancora",
				},
			}),
		);

		expect(signals.messages[0]).toMatchObject({
			type: "button",
			body: "Non ancora",
			buttonId: "futura_not_booked",
			buttonTitle: "Non ancora",
			replyKind: "template_button",
		});
	});

	it("normalizes reaction message context IDs and emoji", () => {
		const signals = extractMetaWebhookSignals(
			envelopeWithMessage({
				id: "wamid.reaction.1",
				type: "reaction",
				reaction: {
					message_id: "wamid.outbound.42",
					emoji: "👍",
				},
			}),
		);

		expect(signals.messages[0]).toMatchObject({
			type: "reaction",
			body: "[reaction] 👍",
			reaction: {
				emoji: "👍",
				targetProviderMessageId: "wamid.outbound.42",
				removed: false,
			},
		});
	});

	it("normalizes reaction removals as removed reactions", () => {
		const signals = extractMetaWebhookSignals(
			envelopeWithMessage({
				id: "wamid.reaction.remove.1",
				type: "reaction",
				reaction: {
					message_id: "wamid.outbound.42",
					emoji: "",
				},
			}),
		);

		expect(signals.messages[0]?.reaction).toMatchObject({
			emoji: "",
			targetProviderMessageId: "wamid.outbound.42",
			removed: true,
		});
	});

	it("normalizes interactive button reply IDs and titles", () => {
		const signals = extractMetaWebhookSignals(
			envelopeWithMessage({
				type: "interactive",
				interactive: {
					type: "button_reply",
					button_reply: {
						id: "confirm_yes",
						title: "Yes",
					},
				},
			}),
		);

		expect(signals.messages[0]).toMatchObject({
			type: "interactive",
			body: "Yes",
			buttonId: "confirm_yes",
			buttonTitle: "Yes",
			replyKind: "interactive_button",
		});
	});

	it("normalizes interactive list reply IDs, titles, and row descriptions", () => {
		const signals = extractMetaWebhookSignals(
			envelopeWithMessage({
				type: "interactive",
				interactive: {
					type: "list_reply",
					list_reply: {
						id: "row_1",
						title: "Row 1",
						description: "A detailed row description",
					},
				},
			}),
		);

		expect(signals.messages[0]).toMatchObject({
			type: "interactive",
			body: "Row 1",
			buttonId: "row_1",
			buttonTitle: "Row 1",
			replyKind: "interactive_list",
			replyDescription: "A detailed row description",
		});
	});

	it("extracts flow token and response object from nfm_reply", () => {
		const signals = extractMetaWebhookSignals(
			envelopeWithMessage({
				type: "interactive",
				interactive: {
					type: "nfm_reply",
					nfm_reply: {
						name: "flow",
						body: "Sent",
						response_json: JSON.stringify({
							flow_token: "journey_run:run-1:node:node-1",
							interest: "call_me",
						}),
					},
				},
			}),
		);

		expect(signals.messages[0]).toMatchObject({
			type: "interactive",
			body: "Sent",
			replyKind: "interactive_flow",
			flowToken: "journey_run:run-1:node:node-1",
			flowResponse: {
				flow_token: "journey_run:run-1:node:node-1",
				interest: "call_me",
			},
		});
	});

	it("does not normalize non-flow nfm_reply as an interactive flow reply", () => {
		const signals = extractMetaWebhookSignals(
			envelopeWithMessage({
				type: "interactive",
				interactive: {
					type: "nfm_reply",
					nfm_reply: {
						name: "other",
						body: "Sent",
						response_json: JSON.stringify({
							flow_token: "journey_run:run-1:node:node-1",
						}),
					},
				},
			}),
		);

		expect(signals.messages[0]).toMatchObject({
			type: "interactive",
			body: "Sent",
		});
		expect(signals.messages[0]?.replyKind).toBeUndefined();
		expect(signals.messages[0]?.flowToken).toBeUndefined();
		expect(signals.messages[0]?.flowResponse).toBeUndefined();
	});

	it("does not throw on invalid nfm_reply response_json", () => {
		const signals = extractMetaWebhookSignals(
			envelopeWithMessage({
				type: "interactive",
				interactive: {
					type: "nfm_reply",
					nfm_reply: {
						name: "flow",
						response_json: "{not-json",
					},
				},
			}),
		);

		expect(signals.messages[0]).toMatchObject({
			type: "interactive",
			body: "[flow reply]",
			replyKind: "interactive_flow",
		});
		expect(signals.messages[0]?.flowResponseParseError).toBeTruthy();
	});

	it("extracts normalized media metadata for inbound image messages", () => {
		const signals = extractMetaWebhookSignals({
			object: "whatsapp_business_account",
			entry: [
				{
					id: "waba-media",
					changes: [
						{
							field: "messages",
							value: {
								metadata: {
									phone_number_id: "pnid-media",
									display_phone_number: "+155****3333",
								},
								contacts: [
									{ wa_id: "15551234567", profile: { name: "Alice" } },
								],
								messages: [
									{
										id: "wamid.image",
										from: "15551234567",
										timestamp: "1711111111",
										type: "image",
										image: {
											id: "meta-media-1",
											mime_type: "image/jpeg",
											sha256: "image-sha",
											caption: "Storefront",
										},
									},
								],
							},
						},
					],
				},
			],
		});

		expect(signals.messages).toHaveLength(1);
		expect(signals.messages[0]).toMatchObject({
			providerMessageId: "wamid.image",
			type: "image",
			body: "[image] Storefront",
			mediaId: "meta-media-1",
			media: {
				id: "meta-media-1",
				mimeType: "image/jpeg",
				sha256: "image-sha",
				caption: "Storefront",
			},
		});
	});

	it("extracts account alerts from account_alerts field payload", () => {
		const signals = extractMetaWebhookSignals({
			object: "whatsapp_business_account",
			entry: [
				{
					id: "waba-1",
					changes: [
						{
							field: "account_alerts",
							value: {
								metadata: {
									phone_number_id: "pnid-1",
									display_phone_number: "+15550001111",
								},
								alerts: [
									{
										code: "ACCOUNT_DISABLED",
										type: "policy_enforcement",
										severity: "high",
										status: "open",
										timestamp: "1711111111",
									},
								],
							},
						},
					],
				},
			],
		});

		expect(signals.messages).toHaveLength(0);
		expect(signals.statuses).toHaveLength(0);
		expect(signals.accountAlerts).toHaveLength(1);
		expect(signals.accountAlerts[0]).toMatchObject({
			phoneNumberId: "pnid-1",
			displayPhoneNumber: "+15550001111",
			wabaId: "waba-1",
			alertCode: "ACCOUNT_DISABLED",
			alertType: "policy_enforcement",
			alertSeverity: "high",
			alertStatus: "open",
		});
	});

	it("extracts single-object account_alerts values with fallback fields", () => {
		const signals = extractMetaWebhookSignals({
			object: "whatsapp_business_account",
			entry: [
				{
					id: "waba-2",
					changes: [
						{
							field: "account_alerts",
							value: {
								metadata: {
									phone_number_id: "pnid-2",
									display_phone_number: "+15550002222",
								},
								alert_code: "QUALITY_REDUCTION",
								alert_type: "quality",
								alert_severity: "medium",
								alert_status: "resolved",
								timestamp: "1711112222",
							},
						},
					],
				},
			],
		});

		expect(signals.accountAlerts).toHaveLength(1);
		expect(signals.accountAlerts[0]).toMatchObject({
			phoneNumberId: "pnid-2",
			displayPhoneNumber: "+15550002222",
			wabaId: "waba-2",
			alertCode: "QUALITY_REDUCTION",
			alertType: "quality",
			alertSeverity: "medium",
			alertStatus: "resolved",
		});
	});
});

describe("summarizeWebhookEnvelope", () => {
	it("classifies account_alerts webhook topic", () => {
		const summary = summarizeWebhookEnvelope({
			object: "whatsapp_business_account",
			entry: [
				{
					id: "waba-topic",
					changes: [
						{
							field: "account_alerts",
							value: {
								alerts: [
									{
										code: "ACCOUNT_REVIEW_REQUIRED",
										type: "compliance",
										severity: "high",
										status: "open",
									},
								],
							},
						},
					],
				},
			],
		});

		expect(summary.topic).toBe("account_alerts");
		expect(summary.messageCount).toBe(0);
		expect(summary.statusCount).toBe(0);
	});
});

describe("providerConstraints", () => {
	it("keeps the load-bearing api version and pair rate limit visible", () => {
		expect(providerConstraints.apiVersion).toBe("v25.0");
		expect(providerConstraints.pairRateLimitSeconds).toBe(6);
	});
});

describe("resolveProviderApiVersion", () => {
	it("prefers WHATSAPP_META_API_VERSION when both variables are present", () => {
		expect(
			resolveProviderApiVersion({
				WHATSAPP_META_API_VERSION: "v24.0",
				WHATSAPP_PROVIDER_API_VERSION: "v22.0",
			}),
		).toBe("v24.0");
	});

	it("falls back to legacy WHATSAPP_PROVIDER_API_VERSION when primary is absent", () => {
		expect(
			resolveProviderApiVersion({
				WHATSAPP_PROVIDER_API_VERSION: "v22.0",
			}),
		).toBe("v22.0");
	});

	it("ignores blank values and falls back to provider constraints default", () => {
		expect(
			resolveProviderApiVersion({
				WHATSAPP_META_API_VERSION: "   ",
				WHATSAPP_PROVIDER_API_VERSION: "",
			}),
		).toBe(providerConstraints.apiVersion);
	});
});

// ---------------------------------------------------------------------------
// fetchMetaTemplates
// ---------------------------------------------------------------------------

describe("fetchMetaTemplates", () => {
	const mockTemplate = (name: string, language = "en_US") => ({
		id: `tpl-${name}`,
		name,
		status: "APPROVED",
		category: "MARKETING",
		language,
		components: [
			{
				type: "BODY",
				text: `Hello {{1}}, welcome to ${name}!`,
			},
		],
	});

	it("fetches a single page of templates", async () => {
		const response: MetaTemplateListResponse = {
			data: [mockTemplate("welcome_v1"), mockTemplate("order_update_v2")],
			paging: {
				cursors: { before: "abc", after: undefined },
			},
		};

		const mockFetch = vi.fn().mockResolvedValueOnce({
			ok: true,
			json: async () => response,
		} as unknown as Response);

		const templates = await fetchMetaTemplates({
			wabaId: "12345",
			accessToken: "test-token",
			fetchFn: mockFetch,
		});

		expect(templates).toHaveLength(2);
		expect(templates[0]?.name).toBe("welcome_v1");
		expect(templates[1]?.name).toBe("order_update_v2");
		expect(mockFetch).toHaveBeenCalledTimes(1);
		expect(mockFetch).toHaveBeenCalledWith(
			expect.stringContaining(
				"https://graph.facebook.com/v25.0/12345/message_templates",
			),
			expect.objectContaining({
				headers: expect.objectContaining({
					Authorization: "Bearer test-token",
				}),
			}),
		);
	});

	it("handles cursor-based pagination across multiple pages", async () => {
		const page1: MetaTemplateListResponse = {
			data: [mockTemplate("page1_tpl")],
			paging: {
				cursors: { before: "a", after: "cursor-abc" },
				next: "https://graph.facebook.com/v25.0/12345/message_templates?after=cursor-abc",
			},
		};

		const page2: MetaTemplateListResponse = {
			data: [mockTemplate("page2_tpl")],
			paging: {
				cursors: { before: "cursor-abc" },
			},
		};

		const mockFetch = vi
			.fn()
			.mockResolvedValueOnce({
				ok: true,
				json: async () => page1,
			} as unknown as Response)
			.mockResolvedValueOnce({
				ok: true,
				json: async () => page2,
			} as unknown as Response);

		const templates = await fetchMetaTemplates({
			wabaId: "12345",
			accessToken: "test-token",
			fetchFn: mockFetch,
		});

		expect(templates).toHaveLength(2);
		expect(templates[0]?.name).toBe("page1_tpl");
		expect(templates[1]?.name).toBe("page2_tpl");
		expect(mockFetch).toHaveBeenCalledTimes(2);
	});

	it("throws on non-OK responses", async () => {
		const mockFetch = vi.fn().mockResolvedValueOnce({
			ok: false,
			status: 401,
			text: async () => '{"error": "Invalid token"}',
		} as unknown as Response);

		await expect(
			fetchMetaTemplates({
				wabaId: "12345",
				accessToken: "bad-token",
				fetchFn: mockFetch,
			}),
		).rejects.toThrow("Meta template fetch failed (401)");
	});

	it("uses the specified API version", async () => {
		const response: MetaTemplateListResponse = {
			data: [],
			paging: {},
		};

		const mockFetch = vi.fn().mockResolvedValueOnce({
			ok: true,
			json: async () => response,
		} as unknown as Response);

		await fetchMetaTemplates({
			wabaId: "99999",
			accessToken: "tok",
			apiVersion: "v19.0",
			fetchFn: mockFetch,
		});

		expect(mockFetch).toHaveBeenCalledWith(
			expect.stringContaining("v19.0"),
			expect.anything(),
		);
	});
});

// ---------------------------------------------------------------------------
// validateTemplateSend
// ---------------------------------------------------------------------------

describe("validateTemplateSend", () => {
	const knownTemplates: KnownTemplate[] = [
		{ name: "welcome_v1", locale: "en_US", status: "approved" },
		{ name: "welcome_v1", locale: "de_DE", status: "approved" },
		{ name: "promo_offer", locale: "en_US", status: "pending" },
		{ name: "auth_code", locale: "en_US", status: "rejected" },
	];

	it("returns valid for an approved template with matching name and locale", () => {
		const result = validateTemplateSend(
			{ templateName: "welcome_v1", locale: "en_US" },
			knownTemplates,
		);

		expect(result.valid).toBe(true);
		if (result.valid) {
			expect(result.template.name).toBe("welcome_v1");
		}
	});

	it("normalizes locale dashes to underscores", () => {
		const result = validateTemplateSend(
			{ templateName: "welcome_v1", locale: "en-US" },
			knownTemplates,
		);
		expect(result.valid).toBe(true);
	});

	it("returns invalid when template does not exist", () => {
		const result = validateTemplateSend(
			{ templateName: "does_not_exist", locale: "en_US" },
			knownTemplates,
		);

		expect(result.valid).toBe(false);
		if (!result.valid) {
			expect(result.reason).toContain("not found");
		}
	});

	it("returns invalid when template exists but is not approved", () => {
		const result = validateTemplateSend(
			{ templateName: "promo_offer", locale: "en_US" },
			knownTemplates,
		);

		expect(result.valid).toBe(false);
		if (!result.valid) {
			expect(result.reason).toContain("pending");
			expect(result.reason).toContain("only approved");
		}
	});

	it("returns invalid for a rejected template", () => {
		const result = validateTemplateSend(
			{ templateName: "auth_code", locale: "en_US" },
			knownTemplates,
		);

		expect(result.valid).toBe(false);
		if (!result.valid) {
			expect(result.reason).toContain("rejected");
		}
	});

	it("returns invalid when name matches but locale does not", () => {
		const result = validateTemplateSend(
			{ templateName: "welcome_v1", locale: "fr_FR" },
			knownTemplates,
		);
		expect(result.valid).toBe(false);
	});
});
