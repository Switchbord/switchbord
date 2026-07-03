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
								topMessageId: "msg-1",
								topMessageCreatedAt: "2026-05-08T09:58:00.000Z",
								topMessageDirection: "outbound",
								matchedFields: ["message"],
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

	it("searches the unified conversation path by default", async () => {
		const { container } = render(
			<MessageSearch onSelectConversation={() => {}} />,
		);

		const input = within(container).getByPlaceholderText(
			"Search messages or contacts",
		);
		fireEvent.change(input, { target: { value: "alice" } });

		await waitFor(() => {
			expect(global.fetch).toHaveBeenCalled();
		});

		const firstCall = (global.fetch as unknown as ReturnType<typeof vi.fn>).mock
			.calls[0]?.[0];
		expect(String(firstCall)).toContain("type=conversations");
		expect(String(firstCall)).toContain("q=alice");
	});

	it("passes message-anchor context when a search result is selected", async () => {
		const onSelectSearchHit = vi.fn();
		const { container } = render(
			<MessageSearch onSelectSearchHit={onSelectSearchHit} />,
		);

		const input = within(container).getByPlaceholderText(
			"Search messages or contacts",
		);
		fireEvent.change(input, { target: { value: "santa barbara" } });

		await waitFor(() => {
			expect(within(container).getByText("Alice")).toBeTruthy();
		});
		fireEvent.click(within(container).getByText("Alice"));

		expect(onSelectSearchHit).toHaveBeenCalledWith({
			conversationId: "conv-1",
			messageId: "msg-1",
			messageCreatedAt: "2026-05-08T09:58:00.000Z",
			query: "santa barbara",
			matchedFields: ["message"],
		});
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
