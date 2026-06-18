import { describe, expect, it } from "vitest";
import {
	desktopConversationThreadRowClassName,
	mobileConversationThreadRowClassName,
} from "./thread-row-styles";

describe("conversation thread row graphics", () => {
	it("marks unread desktop threads with the emerald left border when not selected", () => {
		const unread = desktopConversationThreadRowClassName({
			hasUnread: true,
			isSelected: false,
		});
		expect(unread).toContain("border-l-emerald-500");
		expect(unread).toContain("bg-emerald-50/75");
		expect(unread).toContain("min-h-16");
	});

	it("wraps the selected desktop thread in an emerald ring and neutralises the left border", () => {
		// Selecting an unread row keeps the unread highlight but swaps the emerald
		// left border for the full emerald ring so the edge does not double up.
		const unreadSelected = desktopConversationThreadRowClassName({
			hasUnread: true,
			isSelected: true,
		});
		expect(unreadSelected).toContain("ring-2");
		expect(unreadSelected).toContain("ring-emerald-500");
		expect(unreadSelected).toContain("border-l-transparent");
		expect(unreadSelected).toContain("bg-emerald-50/75");
		expect(unreadSelected).not.toContain("border-l-emerald-500");

		const readSelected = desktopConversationThreadRowClassName({
			hasUnread: false,
			isSelected: true,
		});
		expect(readSelected).toContain("ring-2");
		expect(readSelected).toContain("ring-emerald-500");
		expect(readSelected).toContain("border-l-transparent");
		expect(readSelected).toContain("bg-card");
		expect(readSelected).not.toContain("border-l-emerald-500");
		expect(readSelected).not.toContain("bg-emerald-50/75");
	});

	it("adds a little height when desktop rows carry visible labels", () => {
		const withLabels = desktopConversationThreadRowClassName({
			hasLabels: true,
			hasUnread: false,
			isSelected: false,
		});

		expect(withLabels).toContain("min-h-[4.875rem]");
		expect(withLabels).toContain("py-2.5");
	});

	it("uses emerald highlight only for unread mobile threads", () => {
		const unreadSelected = mobileConversationThreadRowClassName({
			hasUnread: true,
			isSelected: true,
		});
		expect(unreadSelected).toContain("bg-emerald-50/75");

		const readSelected = mobileConversationThreadRowClassName({
			hasUnread: false,
			isSelected: true,
		});
		expect(readSelected).toContain("bg-muted/50");
		expect(readSelected).not.toContain("bg-emerald-50/75");
	});

	it("tints a desktop row ORANGE when it has a pending GB-Agent draft", () => {
		const pending = desktopConversationThreadRowClassName({
			hasPendingDraft: true,
			hasUnread: false,
			isSelected: false,
		});
		expect(pending).toContain("border-l-orange-500");
		expect(pending).toContain("bg-orange-50/80");
		// Distinct from the unread emerald and the review violet highlights.
		expect(pending).not.toContain("border-l-emerald-500");
		expect(pending).not.toContain("bg-emerald-50/75");
		expect(pending).not.toContain("border-l-violet-500");
		expect(pending).not.toContain("bg-violet-50/75");
	});

	it("prioritises the orange pending-draft tint over unread and review", () => {
		const pendingUnreadReview = desktopConversationThreadRowClassName({
			hasPendingDraft: true,
			hasReview: true,
			hasUnread: true,
			isSelected: false,
		});
		expect(pendingUnreadReview).toContain("border-l-orange-500");
		expect(pendingUnreadReview).toContain("bg-orange-50/80");
		expect(pendingUnreadReview).not.toContain("border-l-emerald-500");
		expect(pendingUnreadReview).not.toContain("border-l-violet-500");
	});

	it("keeps the emerald selection ring and neutralises the orange border when a pending-draft row is selected", () => {
		const pendingSelected = desktopConversationThreadRowClassName({
			hasPendingDraft: true,
			hasUnread: false,
			isSelected: true,
		});
		expect(pendingSelected).toContain("ring-2");
		expect(pendingSelected).toContain("ring-emerald-500");
		expect(pendingSelected).toContain("border-l-transparent");
		// The orange surface stays so the pending state remains visible while selected.
		expect(pendingSelected).toContain("bg-orange-50/80");
		expect(pendingSelected).not.toContain("border-l-orange-500");
	});

	it("tints a mobile row orange when it has a pending GB-Agent draft", () => {
		const pending = mobileConversationThreadRowClassName({
			hasPendingDraft: true,
			hasUnread: true,
			isSelected: false,
		});
		expect(pending).toContain("bg-orange-50/80");
		expect(pending).not.toContain("bg-emerald-50/75");
	});
});
