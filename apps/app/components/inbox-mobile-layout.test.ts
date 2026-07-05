import { describe, expect, it } from "vitest";
import { resolveMobileConversationRowVisualState } from "./inbox-mobile-layout";

const baseConversation = {
	gbAgentDraft: null,
	unreadCount: 1,
	messages: [
		{
			id: "inbound-1",
			direction: "inbound" as const,
			deliveryStatus: "delivered" as const,
			authorLabel: "Customer",
			body: "Siamo in 4",
			createdAt: "2026-07-05T08:05:00Z",
		},
	],
};

describe("resolveMobileConversationRowVisualState", () => {
	it("renders successful GB-Agent auto-sends as green hachure and effective-read", () => {
		const state = resolveMobileConversationRowVisualState({
			...baseConversation,
			messages: [
				...baseConversation.messages,
				{
					id: "outbound-ai-1",
					direction: "outbound" as const,
					deliveryStatus: "sent" as const,
					authorLabel: "GB Agent",
					body: "Perfetto, ecco la proposta aggiornata.",
					createdAt: "2026-07-05T08:06:00Z",
				},
			],
		});

		expect(state).toEqual({
			effectiveHasUnread: false,
			hachureTone: "green",
		});
	});

	it("keeps normal operator outbounds with unread history in unread styling", () => {
		const state = resolveMobileConversationRowVisualState({
			...baseConversation,
			messages: [
				...baseConversation.messages,
				{
					id: "outbound-human-1",
					direction: "outbound" as const,
					deliveryStatus: "sent" as const,
					authorLabel: "Operator",
					body: "Rispondo io.",
					createdAt: "2026-07-05T08:06:00Z",
				},
			],
		});

		expect(state).toEqual({
			effectiveHasUnread: true,
			hachureTone: null,
		});
	});

	it("maps mobile generating, human-review, and hard-fail states to hachure tones", () => {
		expect(
			resolveMobileConversationRowVisualState(baseConversation, {
				status: "streaming",
				phase: "thinking",
				handoffReason: null,
			}).hachureTone,
		).toBe("violet");
		expect(
			resolveMobileConversationRowVisualState({
				...baseConversation,
				gbAgentDraft: {
					id: "draft-1",
					status: "human_review" as const,
					proposedAt: "2026-07-05T08:06:00Z",
				},
			}).hachureTone,
		).toBe("amber");
		expect(
			resolveMobileConversationRowVisualState(baseConversation, {
				status: "error",
				phase: "failed",
				handoffReason: null,
			}).hachureTone,
		).toBe("red");
	});
});
