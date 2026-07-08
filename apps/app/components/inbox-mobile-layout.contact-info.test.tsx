import type { Conversation } from "@repo/domain";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it } from "vitest";
import messages from "../messages/en.json";
import { ContactInfoPane } from "./inbox-mobile-layout";

const makeConversation = (
	overrides: Partial<Conversation> = {},
): Conversation => ({
	id: "conversation-1",
	channel: { id: "channel-1", provider: "meta_whatsapp_cloud" },
	contact: {
		id: "contact-1",
		externalReferenceId: "external-1",
		name: "Ada Traveller",
		phoneNumber: "+155****4567",
		locale: "en_US",
		email: "ada@example.com",
		subscriberStatus: "subscribed",
		totalOrders: 3,
		lifetimeValue: 4200,
		notes: [],
		tags: [],
	},
	subject: "Summer trip",
	assignmentStatus: "unassigned",
	status: "open",
	queue: "General",
	unreadCount: 0,
	lastMessageAt: "2026-07-07T10:00:00Z",
	serviceWindowClosesAt: "2026-07-08T10:00:00Z",
	serviceWindowState: "open",
	tags: [],
	notes: [],
	quickActions: [],
	messages: [],
	...overrides,
});

const clientContext: NonNullable<Conversation["clientContext"]> = {
	campaignId: "campaign-1",
	campaignRecipientId: "recipient-1",
	contactId: "contact-1",
	provider: "travio",
	practices: [
		{
			travioPraticaId: "1066600",
			travioUrl: "https://new.travio.it/pratiche/detail/1066600",
		},
	],
	source: "udb_travel_context",
	snapshotAt: "2026-07-07T09:00:00.000Z",
	travel: {
		version: "gb_travel_context_v1",
		party: {
			adultsCount: 2,
			childrenCount: 2,
			childrenAges: [7, 11],
		},
		preferences: {
			flowDestinations: ["Puglia", "Sicilia"],
			confirmedDestinations: ["Calabria"],
			flowNotes: "date flessibili",
		},
		history: {
			lastConfirmedTrip: {
				destination: "Calabria",
				departureDate: "2025-08-10",
				paxCount: 4,
				pricePerPax: 1050,
			},
		},
		operatorHighlights: ["Client prefers family resorts"],
	},
};

afterEach(() => cleanup());

const renderContactInfoPane = ({
	conversation,
	gbTravioClientContextEnabled,
	wildixClickToCallEnabled = false,
}: {
	readonly conversation: Conversation;
	readonly gbTravioClientContextEnabled: boolean;
	readonly wildixClickToCallEnabled?: boolean;
}) => (
	<NextIntlClientProvider locale="en" messages={messages}>
		<ContactInfoPane
			conversation={conversation}
			gbTravioClientContextEnabled={gbTravioClientContextEnabled}
			onBack={() => {}}
			wildixClickToCallEnabled={wildixClickToCallEnabled}
		/>
	</NextIntlClientProvider>
);

describe("ContactInfoPane mobile client context", () => {
	it("renders rich Travio travel context and practice links in the mobile Info tab when enabled", () => {
		render(
			renderContactInfoPane({
				conversation: makeConversation({ clientContext }),
				gbTravioClientContextEnabled: true,
			}),
		);

		expect(screen.getByText("Client travel context")).toBeDefined();
		expect(screen.getByText("Client prefers family resorts")).toBeDefined();
		expect(screen.getByText(/ages 7, 11/i)).toBeDefined();
		expect(screen.getByText("Puglia")).toBeDefined();
		expect(screen.getByText("Sicilia")).toBeDefined();
		expect(screen.getByText(/date flessibili/i)).toBeDefined();
		expect(
			screen
				.getByRole("link", { name: /Pratica 1066600/i })
				.getAttribute("href"),
		).toBe("https://new.travio.it/pratiche/detail/1066600");
	});

	it("keeps mobile client context gated by the Travio flag and direct conversations", () => {
		const { rerender } = render(
			renderContactInfoPane({
				conversation: makeConversation({ clientContext }),
				gbTravioClientContextEnabled: false,
			}),
		);

		expect(screen.queryByText("Client travel context")).toBeNull();
		expect(screen.queryByRole("link", { name: /Pratica 1066600/i })).toBeNull();

		rerender(
			renderContactInfoPane({
				conversation: makeConversation({ clientContext, isGroup: true }),
				gbTravioClientContextEnabled: true,
			}),
		);

		expect(screen.queryByText("Client travel context")).toBeNull();
		expect(screen.queryByRole("link", { name: /Pratica 1066600/i })).toBeNull();
	});

	it("renders Wildix click-to-call only for direct mobile contact phone numbers", () => {
		const { rerender } = render(
			renderContactInfoPane({
				conversation: makeConversation(),
				gbTravioClientContextEnabled: false,
				wildixClickToCallEnabled: true,
			}),
		);

		expect(
			screen.getByRole("button", { name: /call \+155\*\*\*\*4567/i }),
		).toBeDefined();

		rerender(
			renderContactInfoPane({
				conversation: makeConversation({ isGroup: true }),
				gbTravioClientContextEnabled: false,
				wildixClickToCallEnabled: true,
			}),
		);

		expect(screen.queryByRole("button", { name: /call/i })).toBeNull();
		expect(screen.getByText("+155****4567")).toBeDefined();
	});
});
