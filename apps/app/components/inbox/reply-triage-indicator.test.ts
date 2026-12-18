import type { Conversation, Message } from "@repo/domain";
import { describe, expect, it } from "vitest";
import { resolveNeedsReplyIndicator } from "./reply-triage-indicator";

const msg = (
	id: string,
	direction: Message["direction"],
	createdAt: string,
): Message => ({
	id,
	direction,
	deliveryStatus: "delivered",
	authorLabel: direction === "inbound" ? "Customer" : "Operator",
	body: id,
	createdAt,
});

const triage = (
	overrides: Partial<NonNullable<Conversation["replyTriage"]>> = {},
): Conversation["replyTriage"] => ({
	needsReply: true,
	messageId: "in-2",
	messageCreatedAt: "2026-12-18T10:00:00Z",
	reason: "Asks for a price",
	classifiedAt: "2026-12-18T10:00:10Z",
	...overrides,
});

describe("resolveNeedsReplyIndicator", () => {
	it("shows the ! when the stored yes is about the customer's latest message", () => {
		expect(
			resolveNeedsReplyIndicator({
				messages: [
					msg("in-1", "inbound", "2026-12-18T09:00:00Z"),
					msg("in-2", "inbound", "2026-12-18T10:00:00Z"),
				],
				replyTriage: triage(),
			}),
		).toEqual({ show: true, reason: "Asks for a price" });
	});

	it("hides it after a reply, even one still sending", () => {
		expect(
			resolveNeedsReplyIndicator({
				messages: [
					msg("in-2", "inbound", "2026-12-18T10:00:00Z"),
					msg("out-1", "outbound", "2026-12-18T10:01:00Z"),
				],
				replyTriage: triage(),
			}).show,
		).toBe(false);
		expect(
			resolveNeedsReplyIndicator({
				messages: [
					msg("in-2", "inbound", "2026-12-18T10:00:00Z"),
					msg("local-abc", "outbound", "2026-12-18T10:01:00Z"),
				],
				replyTriage: triage(),
			}).show,
		).toBe(false);
	});

	it("waits for a newer customer message to be classified", () => {
		expect(
			resolveNeedsReplyIndicator({
				messages: [
					msg("in-2", "inbound", "2026-12-18T10:00:00Z"),
					msg("in-3", "inbound", "2026-12-18T10:02:00Z"),
				],
				replyTriage: triage(),
			}).show,
		).toBe(false);
	});

	it("still shows it when the preview picked another message of the same second", () => {
		expect(
			resolveNeedsReplyIndicator({
				messages: [msg("in-2-twin", "inbound", "2026-12-18T10:00:00Z")],
				replyTriage: triage(),
			}).show,
		).toBe(true);
	});

	it("ignores system rows when finding the latest message", () => {
		expect(
			resolveNeedsReplyIndicator({
				messages: [
					msg("in-2", "inbound", "2026-12-18T10:00:00Z"),
					msg("sys", "system" as Message["direction"], "2026-12-18T10:05:00Z"),
				],
				replyTriage: triage(),
			}).show,
		).toBe(true);
	});

	it("shows nothing without a yes", () => {
		expect(
			resolveNeedsReplyIndicator({
				messages: [msg("in-2", "inbound", "2026-12-18T10:00:00Z")],
				replyTriage: triage({ needsReply: false }),
			}).show,
		).toBe(false);
		expect(
			resolveNeedsReplyIndicator({
				messages: [msg("in-2", "inbound", "2026-12-18T10:00:00Z")],
				replyTriage: null,
			}).show,
		).toBe(false);
	});
});
