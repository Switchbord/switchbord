import { describe, expect, it } from "vitest";
import {
	desktopConversationThreadRowClassName,
	mobileConversationThreadRowClassName,
} from "./thread-row-styles";

describe("conversation thread row graphics", () => {
	it("uses emerald border and highlight only for unread desktop threads", () => {
		const unreadSelected = desktopConversationThreadRowClassName({
			hasUnread: true,
			isSelected: true,
		});
		expect(unreadSelected).toContain("border-l-emerald-500");
		expect(unreadSelected).toContain("bg-emerald-50/75");
		expect(unreadSelected).toContain("min-h-16");

		const readSelected = desktopConversationThreadRowClassName({
			hasUnread: false,
			isSelected: true,
		});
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
});
