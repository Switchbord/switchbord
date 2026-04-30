import type { Conversation } from "@repo/domain";
import { render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import messages from "../messages/en.json";
import { InboxSidebar } from "./inbox-sidebar";

const renderWithIntl = (children: ReactNode) =>
	render(
		<NextIntlClientProvider locale="en" messages={messages}>
			{children}
		</NextIntlClientProvider>,
	);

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
		renderWithIntl(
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
		expect(newerRow?.className).toContain("border-l-emerald-500");
		expect(newerRow?.className).toContain("bg-emerald-50/50");
		expect(screen.getByLabelText("3 unread")).toBeTruthy();
	});

	it("formats assigned conversation rows with assignee names", () => {
		renderWithIntl(
			<InboxSidebar
				conversations={[
					makeConversation({
						id: "assigned",
						lastMessageAt: "2026-04-26T10:00:00Z",
						assignmentStatus: "assigned",
						assignees: [
							{
								id: "operator-nadia",
								name: "Nadia",
								email: "nadia@example.com",
								role: "agent",
							},
							{
								id: "operator-amir",
								name: "Amir",
								email: "amir@example.com",
								role: "agent",
							},
						],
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

		const assignedRow = screen
			.getAllByRole("button")
			.find((row) => row.textContent?.includes("Contact assigned"));

		expect(assignedRow).toBeTruthy();
		expect(assignedRow?.textContent).toContain("Assigned to Nadia, Amir");
		expect(assignedRow?.textContent).not.toContain("inbox.sidebar.assignedTo");
	});

	it("removes unread-only graphics when a selected thread becomes read", () => {
		const { rerender } = renderWithIntl(
			<InboxSidebar
				conversations={[
					makeConversation({
						id: "selected",
						lastMessageAt: "2026-04-26T10:00:00Z",
						unreadCount: 3,
					}),
				]}
				onSelect={() => {}}
				onUnreadToggle={() => {}}
				selectedId="selected"
				unreadOnly={false}
			>
				<div />
			</InboxSidebar>,
		);

		const unreadSelectedRow = screen
			.getAllByRole("button")
			.find((row) => row.textContent?.includes("Contact selected"));
		expect(unreadSelectedRow).toBeTruthy();
		expect(unreadSelectedRow?.getAttribute("data-selected")).toBe("true");
		expect(unreadSelectedRow?.getAttribute("data-unread")).toBe("true");
		expect(unreadSelectedRow?.className).toContain("border-l-emerald-500");
		expect(unreadSelectedRow?.className).toContain("bg-emerald-50/50");
		expect(
			within(unreadSelectedRow as HTMLElement).getByLabelText("3 unread"),
		).toBeTruthy();

		rerender(
			<NextIntlClientProvider locale="en" messages={messages}>
				<InboxSidebar
					conversations={[
						makeConversation({
							id: "selected",
							lastMessageAt: "2026-04-26T10:00:00Z",
							unreadCount: 0,
						}),
					]}
					onSelect={() => {}}
					onUnreadToggle={() => {}}
					selectedId="selected"
					unreadOnly={false}
				>
					<div />
				</InboxSidebar>
			</NextIntlClientProvider>,
		);

		const readSelectedRow = screen
			.getAllByRole("button")
			.find((row) => row.textContent?.includes("Contact selected"));

		expect(readSelectedRow).toBeTruthy();
		expect(readSelectedRow?.getAttribute("data-selected")).toBe("true");
		expect(readSelectedRow?.getAttribute("data-unread")).toBeNull();
		expect(readSelectedRow?.className).toContain("bg-sidebar-accent");
		expect(readSelectedRow?.className).toContain("border-l-transparent");
		expect(readSelectedRow?.className).not.toContain("border-l-emerald-500");
		expect(readSelectedRow?.className).not.toContain("bg-emerald-50/50");
		expect(
			within(readSelectedRow as HTMLElement).queryByLabelText(/unread$/),
		).toBeNull();
	});
});
