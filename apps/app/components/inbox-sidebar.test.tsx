import type { Conversation } from "@repo/domain";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { InboxSidebar } from "./inbox-sidebar";

vi.mock("./message-search", () => ({
	MessageSearch: () => <input aria-label="Search conversations" />,
}));

vi.mock("@repo/design-system/components/ui/relative-time", () => ({
	RelativeTime: ({ value }: { value: string }) => <time>{value}</time>,
}));

const makeConversation = (
	overrides: Partial<Conversation> & { id: string; lastMessageAt: string },
): Conversation => {
	const { id, lastMessageAt, ...rest } = overrides;
	return {
		id,
		contact: {
			id: `contact-${id}`,
			externalReferenceId: `external-${id}`,
			name: `Contact ${id}`,
			phoneNumber: "+15551234567",
			locale: "en_US",
			subscriberStatus: "subscribed",
			totalOrders: 0,
			lifetimeValue: 0,
			notes: [],
			tags: [],
		},
		subject: `Subject ${id}`,
		assignmentStatus: "unassigned",
		status: "open",
		queue: "General",
		unreadCount: 0,
		lastMessageAt,
		serviceWindowClosesAt: "2026-04-27T00:00:00Z",
		serviceWindowState: "open",
		tags: [],
		notes: [],
		quickActions: [],
		messages: [
			{
				id: `message-${id}`,
				direction: "inbound",
				deliveryStatus: "delivered",
				authorLabel: "Customer",
				body: `Message ${id}`,
				createdAt: lastMessageAt,
			},
		],
		...rest,
	};
};

describe("InboxSidebar", () => {
	it("renders the most recent conversation first and highlights unread threads", () => {
		render(
			<InboxSidebar
				conversations={[
					makeConversation({
						id: "older",
						lastMessageAt: "2026-04-26T09:00:00Z",
					}),
					makeConversation({
						id: "newer",
						lastMessageAt: "2026-04-26T10:00:00Z",
						unreadCount: 3,
					}),
				]}
				onSelect={() => {}}
				onUnreadToggle={() => {}}
				selectedId={null}
				unreadOnly={false}
			>
				<div />
			</InboxSidebar>,
		);

		const rows = screen.getAllByRole("button");
		const newerRow = rows.find((row) =>
			row.textContent?.includes("Contact newer"),
		);
		const olderRow = rows.find((row) =>
			row.textContent?.includes("Contact older"),
		);
		expect(newerRow).toBeTruthy();
		expect(olderRow).toBeTruthy();
		expect(newerRow && olderRow).toBeTruthy();
		expect(rows.indexOf(newerRow as HTMLElement)).toBeLessThan(
			rows.indexOf(olderRow as HTMLElement),
		);
		expect(newerRow?.getAttribute("data-unread")).toBe("true");
		expect(newerRow?.className).toContain("border-l-2");
		expect(screen.getByLabelText("3 unread")).toBeTruthy();
	});
});
