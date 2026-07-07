import { describe, expect, it } from "vitest";
import {
	buildCustomerTravelContext,
	buildSharedConnectorContext,
	type Conversation,
	type Message,
	redactMessageText,
} from "./index";

const makeMessage = (
	overrides: Partial<Message> & Pick<Message, "id" | "direction" | "body">,
): Message => ({
	id: overrides.id,
	direction: overrides.direction,
	deliveryStatus: overrides.deliveryStatus ?? "delivered",
	sendMode: overrides.sendMode ?? "freeform",
	authorLabel: overrides.authorLabel ?? "operator",
	body: overrides.body,
	createdAt: overrides.createdAt ?? "2026-06-30T19:40:01.000Z",
	...(overrides.providerMessageId
		? { providerMessageId: overrides.providerMessageId }
		: {}),
	...(overrides.meta ? { meta: overrides.meta } : {}),
});

const makeConversation = (messages: Message[]): Conversation => ({
	id: "conv-gbca-redaction",
	contact: {
		id: "contact-1",
		externalReferenceId: "+390000000000",
		name: "Cliente",
		phoneNumber: "+390000000000",
		locale: "it-IT",
		subscriberStatus: "subscribed",
		consentState: "opted_in",
		totalOrders: 0,
		lifetimeValue: 0,
		notes: [],
		tags: [],
	},
	channel: { id: "channel-1", provider: "meta_whatsapp_cloud" },
	subject: "",
	assignmentStatus: "assigned",
	status: "open",
	queue: "general",
	unreadCount: 0,
	lastMessageAt: "2026-06-30T19:56:36.000Z",
	serviceWindowClosesAt: "2026-07-01T19:56:36.000Z",
	serviceWindowState: "open",
	tags: [],
	notes: [],
	quickActions: [],
	messages,
});

describe("GB agent connector payload redaction", () => {
	it("preserves gbviaggi /book slugs when redacting phone-like digit sequences", () => {
		const body =
			"Preventivo: https://www.gbviaggi.it/book/porto-rhoca-19-26-7-26-2ad-1chd-10-4531";

		expect(redactMessageText(body)).toBe(body);
	});

	it("keeps previously sent checkout links canonical in active-inquiry context", () => {
		const checkoutLink =
			"https://www.gbviaggi.it/book/porto-rhoca-19-26-7-26-2ad-1chd-10-4531";
		const messages = [
			makeMessage({
				id: "outbound-quote",
				direction: "outbound",
				authorLabel: "max",
				body: `Ecco il preventivo Porto Rhoca: ${checkoutLink}`,
				createdAt: "2026-06-30T19:40:01.000Z",
			}),
			makeMessage({
				id: "inbound-followup",
				direction: "inbound",
				authorLabel: "Cliente",
				body: "O le Castella?",
				createdAt: "2026-06-30T19:56:36.000Z",
			}),
		];

		const shared = buildSharedConnectorContext({
			conversation: makeConversation(messages),
			inboundMessage: messages[1],
		});

		expect(shared.messages[0]?.body).toContain(checkoutLink);
		expect(shared.activeInquiry.transcriptText).toContain(checkoutLink);
		expect(shared.activeInquiry.transcriptText).not.toContain(
			"[redacted-phone]",
		);
	});

	it("still redacts standalone customer phone numbers", () => {
		expect(redactMessageText("Chiamami al +39 333 1234567")).toBe(
			"Chiamami al [redacted-phone]",
		);
	});

	it("redacts a phone that immediately follows a /book URL without touching the URL", () => {
		const checkoutLink =
			"https://www.gbviaggi.it/book/porto-rhoca-19-26-7-26-2ad-1chd-10-4531";
		const redacted = redactMessageText(`${checkoutLink} +39 333 1234567`);

		expect(redacted).toContain(checkoutLink);
		expect(redacted).toContain("[redacted-phone]");
		expect(redacted).not.toContain("+39 333 1234567");
	});
	it("redacts PII and token-like text inside customer travel context strings", () => {
		const ctx = buildCustomerTravelContext({
			version: "gb_travel_context_v1",
			preferences: {
				flowNotes:
					"Mario Rossi email mario@example.com phone +39 333 1234567 tax RSSMRA80A01H501U via Roma 12",
				quotedDestinations: ["Hotel Test +39 333 7654321"],
			},
			history: {
				recentQuotes: [
					{
						destination: "Baia Santa Barbara maria@example.com",
						statusName: "Preventivo secret=abc123",
						services: ["Camera vicino via Milano 8"],
					},
				],
			},
			operatorHighlights: ["Mario Rossi chiede richiamo al +39 333 1234567"],
			promptSummary:
				"Mario Rossi: email mario@example.com phone +39 333 1234567 tax RSSMRA80A01H501U api_key=abc123",
		});

		const serialized = JSON.stringify(ctx);
		expect(serialized).not.toContain("mario@example.com");
		expect(serialized).not.toContain("+39 333 1234567");
		expect(serialized).not.toContain("RSSMRA80A01H501U");
		expect(serialized).not.toContain("api_key=abc123");
		expect(serialized).not.toContain("secret=abc123");
		expect(serialized).not.toContain("via Roma 12");
		expect(serialized).not.toContain("via Milano 8");
		expect(serialized).not.toContain("Mario Rossi");
		expect(serialized).toContain("[redacted-email]");
		expect(serialized).toContain("[redacted-phone]");
		expect(serialized).toContain("[redacted-tax-code]");
		expect(serialized).toContain("[redacted-token]");
	});
});
