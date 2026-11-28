import { describe, expect, it } from "vitest";
import {
	isCampaignSendMessage,
	resolveInboxSortKey,
} from "./inbox-campaign-sends";

describe("isCampaignSendMessage", () => {
	it("recognises campaign dispatch by its recipient client id", () => {
		expect(
			isCampaignSendMessage({
				direction: "outbound",
				authorLabel: "Campaign",
				sendMode: "template",
				meta: { clientMessageId: "campaign-recipient:recipient-1" },
			}),
		).toBe(true);
		expect(
			isCampaignSendMessage({
				direction: "outbound",
				clientMessageId: "campaign-recipient:recipient-2",
			}),
		).toBe(true);
		expect(
			isCampaignSendMessage({
				direction: "outbound",
				meta: { client_message_id: "campaign-recipient:recipient-3" },
			}),
		).toBe(true);
	});

	it("recognises legacy campaign messages written before the recipient client id", () => {
		expect(
			isCampaignSendMessage({
				direction: "outbound",
				authorLabel: "Campaign",
				sendMode: "template",
				createdAt: "2026-04-20T10:00:00.000Z",
				meta: { clientMessageId: "legacy-random-id" },
			}),
		).toBe(true);
	});

	it("does not take a later 1:1 template send by an operator named Campaign for a campaign", () => {
		expect(
			isCampaignSendMessage({
				direction: "outbound",
				authorLabel: "Campaign",
				sendMode: "template",
				createdAt: "2026-11-20T10:00:00.000Z",
				meta: { clientMessageId: "composer-client-id" },
			}),
		).toBe(false);
		// Without a creation time the legacy author match never applies.
		expect(
			isCampaignSendMessage({
				direction: "outbound",
				authorLabel: "Campaign",
				sendMode: "template",
			}),
		).toBe(false);
	});

	it("treats inbox composer template sends as 1:1 sends, not campaigns", () => {
		expect(
			isCampaignSendMessage({
				direction: "outbound",
				authorLabel: "Operator One",
				sendMode: "template",
				meta: { clientMessageId: "composer-client-id" },
			}),
		).toBe(false);
	});

	it("never treats an inbound message as a campaign send", () => {
		expect(
			isCampaignSendMessage({
				direction: "inbound",
				authorLabel: "Campaign",
				sendMode: "template",
				clientMessageId: "campaign-recipient:recipient-1",
			}),
		).toBe(false);
		expect(isCampaignSendMessage(null)).toBe(false);
	});
});

describe("resolveInboxSortKey", () => {
	it("orders by lastMessageAt when the server sends no inboxSortAt (flag off)", () => {
		expect(
			resolveInboxSortKey({ lastMessageAt: "2026-11-20T10:00:00.000Z" }),
		).toEqual({ tier: "legacy", at: "2026-11-20T10:00:00.000Z" });
	});

	it("orders by inboxSortAt in the main tier", () => {
		expect(
			resolveInboxSortKey({
				lastMessageAt: "2026-11-20T10:00:00.000Z",
				inboxSortAt: "2026-10-01T08:00:00.000Z",
			}),
		).toEqual({ tier: "main", at: "2026-10-01T08:00:00.000Z" });
	});

	it("puts a conversation without inbox activity in the unsorted tier, ordered by lastMessageAt", () => {
		expect(
			resolveInboxSortKey({
				lastMessageAt: "2026-11-20T10:00:00.000Z",
				inboxSortAt: null,
			}),
		).toEqual({ tier: "unsorted", at: "2026-11-20T10:00:00.000Z" });
	});
});
