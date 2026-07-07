import type { Conversation, Message } from "@repo/domain";
import { describe, expect, it, vi } from "vitest";

vi.mock("@repo/auth/server", () => ({ auth: vi.fn() }));
vi.mock("@repo/database", () => ({ getSettingsOverview: vi.fn() }));
vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest: vi.fn(),
}));

import {
	buildConnectorDraftRunRequest,
	buildPayload,
	DRAFT_RUN_ENDPOINT_PATH,
} from "./gb-agent-connector-request";

const endpointUrl = new URL(
	`https://gb-agent.example.com${DRAFT_RUN_ENDPOINT_PATH}`,
);

const message = (input: {
	id: string;
	direction?: "inbound" | "outbound" | "internal";
	body: string;
	createdAt?: string;
	meta?: Record<string, unknown>;
}): Message =>
	({
		id: input.id,
		direction: input.direction ?? "inbound",
		deliveryStatus: "read",
		authorLabel: input.direction === "outbound" ? "Operator" : "Giovanna",
		body: input.body,
		createdAt: input.createdAt ?? "2026-06-03T10:00:00.000Z",
		...(input.meta ? { meta: input.meta } : {}),
	}) as Message;

const baseConversation = (
	overrides: Partial<Conversation> = {},
): Conversation =>
	({
		id: "conversation-1",
		channel: { id: "channel-1", provider: "meta_whatsapp_cloud" },
		contact: {
			id: "contact-1",
			externalReferenceId: "contact-ext-1",
			name: "Giovanna Facchino",
			phoneNumber: "+39••••1234",
			email: undefined,
			locale: "it",
			subscriberStatus: "subscribed",
			totalOrders: 0,
			lifetimeValue: 0,
			notes: [],
			tags: [],
		},
		queue: "default",
		unreadCount: 0,
		lastMessageAt: "2026-06-03T10:00:00.000Z",
		serviceWindowClosesAt: "2026-06-04T10:00:00.000Z",
		serviceWindowState: "open",
		tags: [],
		notes: [],
		quickActions: [],
		messages: [],
		...overrides,
	}) as Conversation;

const build = (
	conversation: Conversation,
	inboundMessage: Message,
	mode: "draft_reply" | "draft_with_me" = "draft_reply",
	includeCustomerTravelContext = false,
) => {
	const payload = buildPayload({
		conversation,
		inboundMessage,
		endpointUrl,
		mode,
		includeCustomerTravelContext,
	});
	return {
		payload,
		request: buildConnectorDraftRunRequest(payload, {
			workspaceId: "workspace-1",
			fullAgentMode: mode === "draft_with_me",
		}),
	};
};

describe("GB-Agent connector request payload convergence", () => {
	it("sends Draft-with-me context without message redaction so it matches copy-chat playground input", () => {
		const quoteUrl =
			"https://www.gbviaggi.it/book/porto-rhoca-19-26-7-26-2ad-1chd-10-4531";
		const messages = [
			message({
				id: "m-request",
				body: "Settimana 19-26 luglio per 2 adulti e una bimba di 10 anni",
			}),
			message({
				id: "m-quote",
				direction: "outbound",
				body: `Preventivo Porto Rhoca: ${quoteUrl}`,
			}),
			message({
				id: "m-followup",
				body: "O Le Castella? Puoi rispondermi a jacopo@example.com o +393461234567",
			}),
		];
		const conversation = baseConversation({ messages });

		const { request } = build(
			conversation,
			messages[2] as Message,
			"draft_with_me",
		);
		const serializedMessages = JSON.stringify(request.messages);
		const serializedActiveInquiry = JSON.stringify(
			request.context.activeInquiry,
		);

		expect(request.context.fullAgentMode).toBe(true);
		expect(serializedMessages).toContain(quoteUrl);
		expect(serializedActiveInquiry).toContain(quoteUrl);
		expect(serializedMessages).toContain("jacopo@example.com");
		expect(serializedActiveInquiry).toContain("+393461234567");
		expect(serializedMessages).not.toContain("[redacted-phone]");
		expect(serializedMessages).not.toContain("[redacted-email]");
		expect(serializedActiveInquiry).not.toContain("[redacted-phone]");
		expect(serializedActiveInquiry).not.toContain("[redacted-email]");
	});

	it("continues to redact queued draft_reply context", () => {
		const quoteUrl =
			"https://www.gbviaggi.it/book/porto-rhoca-19-26-7-26-2ad-1chd-10-4531";
		const messages = [
			message({ id: "m-request", body: "Preventivo 19-26 luglio" }),
			message({
				id: "m-quote",
				direction: "outbound",
				body: `Preventivo Porto Rhoca: ${quoteUrl}`,
			}),
			message({
				id: "m-followup",
				body: "Scrivimi a jacopo@example.com o +393461234567",
			}),
		];
		const conversation = baseConversation({ messages });

		const { request } = build(
			conversation,
			messages[2] as Message,
			"draft_reply",
		);
		const serialized = JSON.stringify(request);

		expect(request.context.fullAgentMode).toBeUndefined();
		expect(serialized).toContain("[redacted-phone]");
		expect(serialized).toContain("[redacted-email]");
		expect(request.contact?.email).toBe("jacopo@example.com");
		expect(JSON.stringify(request.messages)).not.toContain(
			"jacopo@example.com",
		);
		expect(JSON.stringify(request.messages)).not.toContain("+393461234567");
		expect(JSON.stringify(request.context.activeInquiry)).not.toContain(
			"jacopo@example.com",
		);
		expect(JSON.stringify(request.context.activeInquiry)).not.toContain(
			"+393461234567",
		);
	});

	it("extracts contact.email from latest inbound email-only follow-up while preserving prior active quote context", () => {
		const messages = [
			message({
				id: "m-flow-prompt",
				body: "Richiedi un preventivo o parla con un consulente di viaggi.",
			}),
			message({
				id: "m-quote-slots",
				body: "Buonasera! Vorrei un preventivo per la settimana 18-25 luglio per 4 persone: 2 adulti e due bambine di 4 e 9 anni. Pensione completa. All inclusive",
			}),
			message({ id: "m-name", body: "Sono Giovanna di Benevento." }),
			message({
				id: "m-product",
				body: "Nicotera beach village. Vibo Valencia. Calabria.",
			}),
			message({
				id: "m-operator-email-request",
				direction: "outbound",
				body: "ciao Giovanna\nMi scrivi la tua mail?",
			}),
			message({ id: "m-email", body: "giovanna.facchino@libero.it" }),
			message({
				id: "m-future",
				body: "future@example.com FUTURE MESSAGE SHOULD NOT BE SENT",
			}),
		];
		const conversation = baseConversation({ messages });

		const { payload, request } = build(conversation, messages[5] as Message);
		const serializedMessages = JSON.stringify(payload.messages);
		const serializedPayload = JSON.stringify(payload);

		expect(payload.contact).toMatchObject({
			id: "contact-1",
			email: "giovanna.facchino@libero.it",
			emailSource: "message_history",
		});
		expect(payload.messages.map((item) => item.id)).toEqual([
			"m-flow-prompt",
			"m-quote-slots",
			"m-name",
			"m-product",
			"m-operator-email-request",
			"m-email",
		]);
		expect(serializedMessages).toContain("Nicotera beach village");
		expect(serializedMessages).toContain("18-25 luglio");
		expect(serializedMessages).toContain("2 adulti");
		expect(serializedMessages).toContain("4 e 9 anni");
		expect(serializedMessages).toContain("All inclusive");
		expect(serializedMessages).toContain("Mi scrivi la tua mail");
		expect(serializedMessages).toContain("[redacted-email]");
		expect(serializedMessages).not.toContain("giovanna.facchino@libero.it");
		expect(serializedPayload).not.toContain("future@example.com");
		expect(serializedPayload).not.toContain(
			"FUTURE MESSAGE SHOULD NOT BE SENT",
		);
		expect(request.contact?.email).toBe("giovanna.facchino@libero.it");
		expect(request.contact?.emailSource).toBe("message_history");
		expect(request.context.activeInquiry).toMatchObject({
			version: "switchbord_active_inquiry_v1",
			latestInboundMessageId: "m-email",
			startedAtMessageId: "m-flow-prompt",
		});
		expect(
			request.context.activeInquiry?.messages?.map((item) => item.id),
		).toEqual([
			"m-flow-prompt",
			"m-quote-slots",
			"m-name",
			"m-product",
			"m-operator-email-request",
			"m-email",
		]);
		expect(request.context.activeInquiry?.transcriptText).toContain(
			"Nicotera beach village",
		);
		expect(request.context.activeInquiry?.transcriptText).toContain(
			"18-25 luglio",
		);
		expect(request.context.activeInquiry?.transcriptText).toContain(
			"[redacted-email]",
		);
		expect(JSON.stringify(request.context.activeInquiry)).not.toContain(
			"giovanna.facchino@libero.it",
		);
		expect(JSON.stringify(request.context.activeInquiry)).not.toContain(
			"FUTURE MESSAGE SHOULD NOT BE SENT",
		);
	});

	it("does not extract message-history email when the contact has opted out", () => {
		const messages = [
			message({ id: "m-request", body: "Nicotera 18-25 luglio per 2 adulti" }),
			message({ id: "m-email", body: "giovanna.facchino@libero.it" }),
		];
		const conversation = baseConversation({
			contact: {
				...baseConversation().contact,
				consentState: "opted_out",
			},
			messages,
		});

		const { payload } = build(conversation, messages[1] as Message);

		expect(payload.contact).toMatchObject({
			id: "contact-1",
			emailOptOut: true,
		});
		expect(payload.contact).not.toHaveProperty("email");
		expect(JSON.stringify(payload)).not.toContain(
			"giovanna.facchino@libero.it",
		);
	});

	it("prefers contact profile email over a different message-history email", () => {
		const messages = [
			message({ id: "m-request", body: "Nicotera 18-25 luglio per 2 adulti" }),
			message({ id: "m-email", body: "other.customer@example.com" }),
		];
		const conversation = baseConversation({
			contact: {
				...baseConversation().contact,
				email: "profile@example.com",
			},
			messages,
		});

		const { payload } = build(conversation, messages[1] as Message);

		expect(payload.contact).toMatchObject({
			email: "profile@example.com",
			emailSource: "contact_profile",
		});
		expect(JSON.stringify(payload.messages)).not.toContain(
			"other.customer@example.com",
		);
	});

	it("preserves organic Meta post source cards in strict campaignSummary fields", () => {
		const body =
			"Sicilia da 87€ ... GH Baraka Village 4* 📍 Scoglitti ... soggiorni fino al 7 giugno ... GH Avalon Sikani";
		const inbound = message({
			id: "m-scoglitti",
			body: "Salve saremo in due desidererei maggiori informazioni per quanto riguarda la struttura di Scoglitti",
		});
		const conversation = baseConversation({
			attribution: {
				provider: "meta_whatsapp_cloud",
				sourceType: "post",
				sourceUrl: "https://fb.me/1Yz1XV030z",
				headline: "GB Viaggi",
				adBodyPreview: body,
				enrichmentStatus: "unavailable",
				enrichmentError: "source_type_not_ad",
			},
			messages: [inbound],
		});

		const { request } = build(conversation, inbound);

		expect(request.context.campaignSummary).toMatchObject({
			source: "unknown",
			headline: "GB Viaggi",
			sourceUrl: "https://fb.me/1Yz1XV030z",
		});
		expect(request.context.campaignSummary?.body).toContain(
			"Post Meta organico/post",
		);
		expect(request.context.campaignSummary?.body).toContain(
			"GH Baraka Village",
		);
		expect(request.context.campaignSummary?.body).toContain("Scoglitti");
		expect(request.context.campaignSummary?.body).toContain(
			"soggiorni fino al 7 giugno",
		);
		expect(request.context.campaignSummary?.body).toContain("GH Avalon Sikani");
		expect(request.context.campaignSummary).not.toHaveProperty("sourceTypeRaw");
		expect(request.context.activeInquiry?.sourceCards?.[0]).toMatchObject({
			type: "meta_post",
			headline: "GB Viaggi",
			body: expect.stringContaining("GH Baraka Village"),
			sourceUrl: "https://fb.me/1Yz1XV030z",
			sourceTypeRaw: "post",
			enrichmentError: "source_type_not_ad",
		});
		expect(request.context.activeInquiry?.transcriptText).toContain("Source 1");
		expect(request.context.activeInquiry?.transcriptText).toContain(
			"Salve saremo in due",
		);
	});

	it("falls back to the latest inbound CTWA referral when conversation attribution is absent", () => {
		const inbound = message({
			id: "m-referral",
			body: "Vorrei info per Scoglitti",
			meta: {
				ctwaReferral: {
					sourceType: "post",
					sourceId: "fb-post-1",
					sourceUrl: "https://fb.me/1Yz1XV030z",
					headline: "GB Viaggi",
					body: "GH Baraka Village 4* Scoglitti soggiorni fino al 7 giugno",
				},
			},
		});
		const conversation = baseConversation({
			attribution: null,
			messages: [inbound],
		});

		const { request } = build(conversation, inbound);

		expect(request.context.campaignSummary).toMatchObject({
			source: "unknown",
			headline: "GB Viaggi",
			sourceUrl: "https://fb.me/1Yz1XV030z",
		});
		expect(request.context.campaignSummary?.body).toContain(
			"Post Meta organico/post",
		);
		expect(request.context.campaignSummary?.body).toContain(
			"GH Baraka Village",
		);
		expect(request.context.campaignSummary?.body).toContain("Scoglitti");
		expect(request.context.activeInquiry?.sourceCards?.[0]).toMatchObject({
			type: "meta_post",
			headline: "GB Viaggi",
			body: expect.stringContaining("GH Baraka Village"),
			sourceUrl: "https://fb.me/1Yz1XV030z",
			sourceId: "fb-post-1",
		});
	});
});

const conversationWithTravel = (
	travel: unknown,
	overrides: Partial<Conversation> = {},
): Conversation =>
	baseConversation({
		messages: [message({ id: "m-1", body: "Cerco una vacanza al mare" })],
		clientContext: {
			provider: "travio",
			contactId: "contact-1",
			practices: [],
			source: "udb_travel_context",
			snapshotAt: "2026-06-01T09:00:00.000Z",
			// biome-ignore lint/suspicious/noExplicitAny: test injects raw travel snapshot shapes.
			travel: travel as any,
		},
		...overrides,
	});

describe("GB-Agent connector customerTravelContext injection", () => {
	it("attaches a prompt-safe customerTravelContext and survives strict schema validation", () => {
		const conversation = conversationWithTravel({
			version: "gb_travel_context_v1",
			clientMasterDataId: "MID-999",
			party: {
				typicalPaxCount: 4,
				adultsCount: 2,
				childrenCount: 2,
				childrenAges: [7, 11],
				familyMembers: [
					{ firstName: "Mario", role: "adult", age: 41 },
					{ firstName: "Luca", role: "child", age: 7 },
				],
				confidence: "high",
			},
			preferences: {
				flowDestinations: ["Puglia", "Sicilia"],
				flowNotes: "date flessibili, due bambini",
				confirmedDestinations: ["Calabria"],
			},
			history: {
				lastConfirmedTrip: {
					destination: "Calabria",
					departureDate: "2025-08-10",
					returnDate: "2025-13-99",
					paxCount: 4,
					pricePerPax: 1050,
					services: ["Villaggio Porto Rhoca"],
				},
				recentQuotes: [{ destination: "Sardegna", statusName: "Preventivo" }],
			},
			commercial: {
				ltvNet: 5400,
				avgConfirmedPerPax: 1000,
				lastPerPax: 1050,
				budgetSignals: ["historical_per_pax_900_1200"],
			},
			operatorHighlights: ["Famiglia: 2 adulti + 2 bambini (7, 11)"],
			promptSummary: "Family of 2 adults + 2 children aged 7 and 11.",
		});

		const { payload, request } = build(
			conversation,
			conversation.messages[0] as Message,
			"draft_reply",
			true,
		);

		const ctx = payload.context.customerTravelContext;
		expect(ctx?.version).toBe("gb_travel_context_v1");
		expect(ctx?.party?.childrenAges).toEqual([7, 11]);
		expect(ctx?.preferences?.flowDestinations).toEqual(["Puglia", "Sicilia"]);
		expect(ctx?.preferences?.flowNotes).toBe("date flessibili, due bambini");
		expect(ctx?.history?.lastConfirmedTrip?.destination).toBe("Calabria");
		expect(ctx?.history?.lastConfirmedTrip?.departureDate).toBe("2025-08-10");
		expect(ctx?.history?.lastConfirmedTrip?.returnDate).toBeUndefined();
		expect(ctx?.commercial?.budgetSignals).toEqual([
			"historical_per_pax_900_1200",
		]);

		// Names/surnames, master-data id, and raw LTV must never reach the agent.
		const serialized = JSON.stringify(ctx);
		expect(serialized).not.toContain("familyMembers");
		expect(serialized).not.toContain("Mario");
		expect(serialized).not.toContain("Luca");
		expect(serialized).not.toContain("MID-999");
		expect(serialized).not.toContain("ltvNet");
		expect(ctx as Record<string, unknown>).not.toHaveProperty(
			"clientMasterDataId",
		);

		// The strict domain schema accepted the sanitized shape.
		expect(request.context.customerTravelContext?.version).toBe(
			"gb_travel_context_v1",
		);
	});

	it("omits customerTravelContext when the workspace toggle is off", () => {
		const conversation = conversationWithTravel({
			version: "gb_travel_context_v1",
			promptSummary: "Family asked for Calabria quotes.",
		});
		const payload = buildPayload({
			conversation,
			inboundMessage: conversation.messages[0] as Message,
			endpointUrl: new URL("https://agent.example.com/api/agent/draft-run"),
			mode: "draft_with_me",
		});

		expect(payload.context.customerTravelContext).toBeUndefined();
	});

	it("attaches customerTravelContext when the workspace toggle is on", () => {
		const conversation = conversationWithTravel({
			version: "gb_travel_context_v1",
			promptSummary: "Family asked for Calabria quotes.",
		});
		const payload = buildPayload({
			conversation,
			inboundMessage: conversation.messages[0] as Message,
			endpointUrl: new URL("https://agent.example.com/api/agent/draft-run"),
			mode: "draft_with_me",
			includeCustomerTravelContext: true,
		});

		expect(payload.context.customerTravelContext?.promptSummary).toBe(
			"Family asked for Calabria quotes.",
		);
	});

	it("omits customerTravelContext when the conversation has no travel snapshot", () => {
		const conversation = baseConversation({
			messages: [message({ id: "m-1", body: "Ciao" })],
		});
		const { payload, request } = build(
			conversation,
			conversation.messages[0] as Message,
		);
		expect(payload.context.customerTravelContext).toBeUndefined();
		expect(request.context.customerTravelContext).toBeUndefined();
	});

	it("omits customerTravelContext when travel carries nothing prompt-safe", () => {
		const conversation = conversationWithTravel({
			version: "gb_travel_context_v1",
			clientMasterDataId: "MID-only",
			// only names — nothing forwardable
			party: { familyMembers: [{ firstName: "Mario", role: "adult" }] },
		});
		const { payload } = build(
			conversation,
			conversation.messages[0] as Message,
		);
		expect(payload.context.customerTravelContext).toBeUndefined();
	});
});
