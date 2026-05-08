import {
	cleanup,
	fireEvent,
	render,
	waitFor,
	within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const formatDateMock = vi.hoisted(() => vi.fn(() => "formatted-date"));

vi.mock("next-intl", () => ({
	useLocale: () => "en",
	useTranslations: () => (key: string, values?: Record<string, unknown>) => {
		switch (key) {
			case "placeholder":
				return "Search messages or contacts";
			case "messages":
				return "Messages";
			case "conversations":
				return "Conversations";
			case "searching":
				return "Searching";
			case "resultCount":
				return `${values?.formattedCount ?? values?.count ?? 0} results`;
			case "noResults":
				return "No results";
			case "noMessagesFound":
				return "No messages found";
			case "noPhoneMatch":
				return "No phone/contact match";
			default:
				return key;
		}
	},
}));

vi.mock("@/lib/format-date", () => ({
	formatDate: formatDateMock,
}));

import { MessageSearch } from "./message-search";

const originalFetch = global.fetch;

describe("MessageSearch", () => {
	beforeEach(() => {
		global.fetch = vi.fn(async (input) => {
			const url = new URL(String(input), "http://localhost");
			const type = url.searchParams.get("type") ?? "messages";
			if (type === "conversations") {
				return new Response(
					JSON.stringify({
						results: [
							{
								conversationId: "conv-1",
								contactName: "Alice",
								lastMessageAt: "2026-05-08T10:00:00.000Z",
								matchCount: 1,
								topMatch: "alice@example.com",
							},
						],
						total: 1,
					}),
					{ status: 200 },
				);
			}
			return new Response(
				JSON.stringify({
					results: [
						{
							id: "m-1",
							conversationId: "conv-1",
							body: "hello world",
							senderType: "inbound",
							createdAt: "2026-05-08T10:00:00.000Z",
							rank: 0,
						},
					],
					total: 1,
				}),
				{ status: 200 },
			);
		}) as unknown as typeof fetch;
	});

	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
		global.fetch = originalFetch;
	});

	it("auto-routes email-like query to conversation search", async () => {
		const { container } = render(
			<MessageSearch onSelectConversation={() => {}} />,
		);

		const input = within(container).getByPlaceholderText(
			"Search messages or contacts",
		);
		fireEvent.change(input, { target: { value: "alice@example.com" } });

		await waitFor(() => {
			expect(global.fetch).toHaveBeenCalled();
		});

		const firstCall = (global.fetch as unknown as ReturnType<typeof vi.fn>).mock
			.calls[0]?.[0];
		expect(String(firstCall)).toContain("type=conversations");
		expect(String(firstCall)).toContain("q=alice%40example.com");
	});

	it("auto-routes intranet/dotless email-like queries to conversation search", async () => {
		// BORD-405 v0.15.66 alignment: the frontend regex used to require a
		// dot in the domain (`@[^\s@]+\.[^\s@]+$`), but the backend's
		// `shouldSearchEmail` gate is just `trimmed.includes("@")`. Mismatch
		// meant `alice@localhost` triggered backend email search but the UI
		// did not auto-route. Verify both branches now agree on dotless
		// domains.
		const { container } = render(
			<MessageSearch onSelectConversation={() => {}} />,
		);

		const input = within(container).getByPlaceholderText(
			"Search messages or contacts",
		);
		fireEvent.change(input, { target: { value: "alice@localhost" } });

		await waitFor(() => {
			expect(global.fetch).toHaveBeenCalled();
		});

		const firstCall = (global.fetch as unknown as ReturnType<typeof vi.fn>).mock
			.calls[0]?.[0];
		expect(String(firstCall)).toContain("type=conversations");
		expect(String(firstCall)).toContain("q=alice%40localhost");
	});

	it("shows helper hint for no results on email-like query", async () => {
		global.fetch = vi.fn(
			async () =>
				new Response(JSON.stringify({ results: [], total: 0 }), {
					status: 200,
				}),
		) as unknown as typeof fetch;

		const { container } = render(
			<MessageSearch onSelectConversation={() => {}} />,
		);
		const input = within(container).getByPlaceholderText(
			"Search messages or contacts",
		);
		fireEvent.change(input, { target: { value: "nobody@example.com" } });

		await waitFor(() => {
			expect(within(container).getByText("No messages found")).toBeTruthy();
		});
		expect(within(container).getByText("No phone/contact match")).toBeTruthy();
	});
});
