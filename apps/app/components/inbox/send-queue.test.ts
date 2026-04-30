import type { Message } from "@repo/domain";
import { describe, expect, it } from "vitest";
import {
	buildOptimisticMessage,
	countPendingSendsForConversation,
	markPendingSendAccepted,
	markPendingSendFailed,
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
});
