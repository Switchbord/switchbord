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
		expect(unreadSelected).toContain("bg-emerald-50/50");

		const readSelected = desktopConversationThreadRowClassName({
			hasUnread: false,
			isSelected: true,
		});
		expect(readSelected).toContain("border-l-transparent");
		expect(readSelected).toContain("bg-sidebar-accent");
		expect(readSelected).not.toContain("border-l-emerald-500");
		expect(readSelected).not.toContain("bg-emerald-50/50");
	});

	it("uses emerald highlight only for unread mobile threads", () => {
		const unreadSelected = mobileConversationThreadRowClassName({
			hasUnread: true,
			isSelected: true,
		});
		expect(unreadSelected).toContain("bg-emerald-50/50");

		const readSelected = mobileConversationThreadRowClassName({
			hasUnread: false,
			isSelected: true,
		});
		expect(readSelected).toContain("bg-muted/50");
		expect(readSelected).not.toContain("bg-emerald-50/50");
	});
});
