import type { Message } from "@repo/domain";
import { describe, expect, it } from "vitest";
import {
	buildOptimisticMessage,
	countPendingSendsForConversation,
	getVisiblePendingSendErrors,
	hasClientMessageId,
	markPendingSendAccepted,
	markPendingSendFailed,
	replaceLocalMessageByClientId,
} from "./send-queue";

const message = (overrides: Partial<Message> = {}): Message => ({
	id: "local-1",
	direction: "outbound",
	deliveryStatus: "queued",
	sendMode: "freeform",
	authorLabel: "Operator",
	body: "First",
	createdAt: "2026-04-29T10:00:00Z",
	...overrides,
});

describe("send queue helpers", () => {
	it("matches an optimistic accepted-draft bubble against the RPC's draft:<id> clientMessageId", () => {
		// Regression: acceptPendingDraft pushes `local-draft-<draftId>` while the
		// accept RPC stamps the real message with client_message_id `draft:<draftId>`.
		// The old literal comparison never matched, leaving a permanent ghost
		// duplicate bubble next to the real sent message.
		const draftId = "634d52de-edd4-4b29-abf7-27da68952eaf";
		const server = message({
			id: "server-1",
			deliveryStatus: "sent",
			meta: { clientMessageId: `draft:${draftId}` },
		});
		expect(hasClientMessageId(server, `local-draft-${draftId}`)).toBe(true);
		// snake_case meta key variant
		const serverSnake = message({
			id: "server-2",
			deliveryStatus: "sent",
			meta: { client_message_id: `draft:${draftId}` },
		});
		expect(hasClientMessageId(serverSnake, `local-draft-${draftId}`)).toBe(
			true,
		);
	});

	it("does not match a different draft id and keeps exact-id matching intact", () => {
		const server = message({
			id: "server-1",
			deliveryStatus: "sent",
			meta: { clientMessageId: "draft:other-draft-id" },
		});
		expect(hasClientMessageId(server, "local-draft-some-draft-id")).toBe(false);
		// exact local id equality still matches
		expect(hasClientMessageId(message({ id: "local-x" }), "local-x")).toBe(
			true,
		);
		// non-local-draft ids never derive a server form
		expect(
			hasClientMessageId(
				message({ id: "s", meta: { clientMessageId: "draft:abc" } }),
				"abc",
			),
		).toBe(false);
	});

	it("builds an outbound optimistic message in queued state", () => {
		const result = buildOptimisticMessage({
			body: "Queued reply",
			sendMode: "freeform",
			localMessageId: "local-test",
			createdAt: "2026-04-29T10:00:00Z",
		});

		expect(result).toMatchObject({
			id: "local-test",
			direction: "outbound",
			deliveryStatus: "queued",
			body: "Queued reply",
			sendMode: "freeform",
		});
	});

	it("builds optimistic media messages with thumbnail metadata", () => {
		const result = buildOptimisticMessage({
			body: "Caption",
			sendMode: "media",
			localMessageId: "local-media",
			createdAt: "2026-04-29T10:00:00Z",
			media: {
				type: "image",
				url: "https://cdn.example.com/photo.jpg",
				caption: "Caption",
				filename: "photo.jpg",
			},
		});

		expect(result).toMatchObject({
			id: "local-media",
			sendMode: "media",
			media: {
				type: "image",
				url: "https://cdn.example.com/photo.jpg",
				caption: "Caption",
				filename: "photo.jpg",
			},
		});
	});

	it("carries the quoted target onto the optimistic message meta when replying", () => {
		const result = buildOptimisticMessage({
			body: "My reply",
			sendMode: "freeform",
			localMessageId: "local-reply",
			createdAt: "2026-04-29T10:00:00Z",
			quotedProviderMessageId: "wamid.original",
		});

		expect(result.meta?.quotedProviderMessageId).toBe("wamid.original");
	});

	it("omits reply meta when no quoted target is given", () => {
		const result = buildOptimisticMessage({
			body: "Plain",
			sendMode: "freeform",
			localMessageId: "local-plain",
			createdAt: "2026-04-29T10:00:00Z",
		});

		expect(result.meta?.quotedProviderMessageId).toBeUndefined();
	});

	it("uses authorLabel when provided, falls back to Operator", () => {
		const withName = buildOptimisticMessage({
			body: "Hi",
			sendMode: "freeform",
			authorLabel: "Alice Smith",
			localMessageId: "local-named",
			createdAt: "2026-04-29T10:00:00Z",
		});
		expect(withName.authorLabel).toBe("Alice Smith");

		const withFallback = buildOptimisticMessage({
			body: "Hi",
			sendMode: "freeform",
			localMessageId: "local-anon",
			createdAt: "2026-04-29T10:00:00Z",
		});
		expect(withFallback.authorLabel).toBe("Operator");
	});

	it("replaces the local optimistic message with the server message when accepted", () => {
		const conversation = {
			id: "conv-1",
			lastMessageAt: "2026-04-29T10:00:00Z",
			messages: [message({ id: "local-1", deliveryStatus: "queued" })],
		};
		const serverMessage = message({
			id: "msg-1",
			deliveryStatus: "accepted",
			createdAt: "2026-04-29T10:00:03Z",
		});

		const result = markPendingSendAccepted(
			conversation,
			{ localMessageId: "local-1" },
			serverMessage,
		);

		expect(result.lastMessageAt).toBe("2026-04-29T10:00:03Z");
		expect(result.messages).toEqual([serverMessage]);
	});

	it("clears unread count when an outbound send is accepted", () => {
		const conversation = {
			id: "conv-1",
			lastMessageAt: "2026-04-29T10:00:00Z",
			unreadCount: 3,
			messages: [message({ id: "local-1", deliveryStatus: "queued" })],
		};
		const serverMessage = message({
			id: "msg-1",
			deliveryStatus: "accepted",
			createdAt: "2026-04-29T10:00:03Z",
		});

		expect(
			markPendingSendAccepted(
				conversation,
				{ localMessageId: "local-1" },
				serverMessage,
			).unreadCount,
		).toBe(0);
	});

	it("dedupes a server message that arrived before the local send was accepted", () => {
		const serverMessage = message({
			id: "msg-1",
			deliveryStatus: "accepted",
			createdAt: "2026-04-29T10:00:03Z",
		});
		const conversation = {
			id: "conv-1",
			lastMessageAt: "2026-04-29T10:00:02Z",
			messages: [
				message({ id: "local-1", deliveryStatus: "queued" }),
				serverMessage,
			],
		};

		const result = markPendingSendAccepted(
			conversation,
			{ localMessageId: "local-1" },
			serverMessage,
		);

		expect(result.messages).toEqual([serverMessage]);
	});

	it("dedupes local optimistic messages by server clientMessageId metadata", () => {
		const serverMessage = message({
			id: "msg-1",
			deliveryStatus: "sent",
			createdAt: "2026-04-29T10:00:03Z",
			meta: { clientMessageId: "local-1" },
		});

		expect(
			replaceLocalMessageByClientId(
				[
					message({ id: "local-1", deliveryStatus: "queued" }),
					message({ id: "msg-older", deliveryStatus: "read" }),
				],
				"local-1",
				serverMessage,
			),
		).toEqual([
			serverMessage,
			message({ id: "msg-older", deliveryStatus: "read" }),
		]);
	});

	it("marks only the failed local message as failed", () => {
		const conversation = {
			id: "conv-1",
			messages: [
				message({ id: "local-1", body: "First" }),
				message({ id: "local-2", body: "Second" }),
			],
		};

		const result = markPendingSendFailed(conversation, "local-1");

		expect(result.messages[0].deliveryStatus).toBe("failed");
		expect(result.messages[1].deliveryStatus).toBe("queued");
	});

	it("counts queued sends for the active conversation", () => {
		expect(
			countPendingSendsForConversation(
				[
					{ conversationId: "conv-1" },
					{ conversationId: "conv-2" },
					{ conversationId: "conv-1" },
				],
				"conv-1",
			),
		).toBe(2);
	});

	it("hides the generic status bar when it duplicates a failed send error", () => {
		const request = {
			conversationId: "conv-1",
			localMessageId: "local-1",
			message: message({ id: "local-1" }),
			payload: {
				body: "First",
				clientMessageId: "local-1",
				sendMode: "freeform" as const,
			},
		};
		const errorMessage =
			"The 24-hour WhatsApp messaging window has closed for this contact. Send a template message to re-open the conversation.";

		expect(
			getVisiblePendingSendErrors({
				failedSends: [{ request, message: errorMessage }],
				statusError: ` ${errorMessage} `,
			}),
		).toEqual({
			failedSends: [{ request, message: errorMessage }],
			statusError: null,
		});
	});

	it("keeps the status bar when it is not the same as a failed send error", () => {
		const request = {
			conversationId: "conv-1",
			localMessageId: "local-1",
			message: message({ id: "local-1" }),
			payload: {
				body: "First",
				clientMessageId: "local-1",
				sendMode: "freeform" as const,
			},
		};

		expect(
			getVisiblePendingSendErrors({
				failedSends: [{ request, message: "Send failed" }],
				statusError: "Select a template before sending.",
			}),
		).toEqual({
			failedSends: [{ request, message: "Send failed" }],
			statusError: "Select a template before sending.",
		});
	});
});
