import type { Conversation } from "@repo/domain";
import { fireEvent, render, screen, within } from "@testing-library/react";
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
		channel: { id: "channel-1", provider: "meta_whatsapp_cloud" },
		contact: {
			id: `contact-${id}`,
			externalReferenceId: `external-${id}`,
			name: `Contact ${id}`,
			phoneNumber: "+155****4567",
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
	it("uses the card surface for the internal inbox sidebar, icon rail, and list gutter", () => {
		const { container } = renderWithIntl(
			<InboxSidebar
				conversations={[
					makeConversation({
						id: "surface",
						lastMessageAt: "2026-04-26T10:00:00Z",
					}),
				]}
				onSelect={() => {}}
				onUnreadToggle={() => {}}
				onUnrespondedToggle={() => {}}
				selectedId={null}
				unreadOnly={false}
				unrespondedOnly={false}
			>
				<div />
			</InboxSidebar>,
		);

		const sidebar = container.querySelector('[data-slot="inbox-sidebar"]');
		expect(sidebar?.className).toContain("bg-card");
		expect(sidebar?.className).not.toContain("bg-sidebar");
		expect(sidebar?.firstElementChild?.className).toContain("bg-card");

		const listGutter = container.querySelector(
			'[data-sidebar="group-content"]',
		);
		expect(listGutter?.className).toContain("bg-card");
		expect(listGutter?.className).not.toContain("bg-sidebar");
	});

	it("filters the sidebar down to group conversations", () => {
		renderWithIntl(
			<InboxSidebar
				conversations={[
					makeConversation({
						id: "direct",
						lastMessageAt: "2026-04-26T09:00:00Z",
					}),
					makeConversation({
						id: "group",
						isGroup: true,
						group: {
							id: "120363-team",
							name: "Internal team",
							participantCount: 6,
						},
						lastMessageAt: "2026-04-26T10:00:00Z",
					}),
				]}
				onSelect={() => {}}
				onUnreadToggle={() => {}}
				onUnrespondedToggle={() => {}}
				groupsOnly
				onGroupsToggle={() => {}}
				selectedId={null}
				unreadOnly={false}
				unrespondedOnly={false}
			>
				<div />
			</InboxSidebar>,
		);

		expect(screen.getByText("Internal team")).toBeTruthy();
		expect(screen.getByText("6 participants")).toBeTruthy();
		expect(screen.queryByText("Contact group")).toBeNull();
		expect(screen.queryByText("Contact direct")).toBeNull();
	});

	it("falls back to a generic group row title instead of contact placeholder", () => {
		renderWithIntl(
			<InboxSidebar
				conversations={[
					makeConversation({
						id: "nameless-group",
						isGroup: true,
						group: { id: "120363-empty", participantCount: 2 },
						subject: "",
						lastMessageAt: "2026-04-26T10:00:00Z",
					}),
				]}
				onSelect={() => {}}
				onUnreadToggle={() => {}}
				onUnrespondedToggle={() => {}}
				selectedId={null}
				unreadOnly={false}
				unrespondedOnly={false}
			>
				<div />
			</InboxSidebar>,
		);

		expect(screen.queryByText("Contact nameless-group")).toBeNull();
		expect(screen.getByText("2 participants")).toBeTruthy();
	});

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
				onUnrespondedToggle={() => {}}
				selectedId={null}
				unreadOnly={false}
				unrespondedOnly={false}
			>
				<div />
			</InboxSidebar>,
		);

		const rows = screen.getAllByTestId("conversation-row");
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
		expect(newerRow?.className).toContain("bg-emerald-50/75");
		expect(newerRow?.parentElement?.className).toContain("mb-[3px]");
		expect(screen.getByLabelText("3 unread")).toBeTruthy();
	});

	it("renders a non-empty media preview when the latest message has no body", () => {
		renderWithIntl(
			<InboxSidebar
				conversations={[
					makeConversation({
						id: "media",
						lastMessageAt: "2026-04-26T10:00:00Z",
						messages: [
							{
								id: "message-media",
								direction: "outbound",
								deliveryStatus: "delivered",
								authorLabel: "Agent",
								body: "",
								createdAt: "2026-04-26T10:00:00Z",
								media: {
									type: "image",
									url: "https://example.com/room.png",
									filename: "room.png",
								},
							},
						],
					}),
				]}
				onSelect={() => {}}
				onUnreadToggle={() => {}}
				onUnrespondedToggle={() => {}}
				selectedId={null}
				unreadOnly={false}
				unrespondedOnly={false}
			>
				<div />
			</InboxSidebar>,
		);

		const mediaRow = screen
			.getAllByTestId("conversation-row")
			.find((row) => row.textContent?.includes("Contact media"));

		expect(mediaRow).toBeTruthy();
		expect(mediaRow?.textContent).toContain("Image · room.png");
	});

	it("uses the latest message by timestamp for preview", () => {
		renderWithIntl(
			<InboxSidebar
				conversations={[
					makeConversation({
						id: "latest",
						lastMessageAt: "2026-04-26T11:00:00Z",
						messages: [
							{
								id: "message-old-array-tail",
								direction: "inbound",
								deliveryStatus: "delivered",
								authorLabel: "Customer",
								body: "Older array tail",
								createdAt: "2026-04-26T09:00:00Z",
							},
							{
								id: "message-newer",
								direction: "outbound",
								deliveryStatus: "sent",
								authorLabel: "Agent",
								body: "Newest timestamp message",
								createdAt: "2026-04-26T11:00:00Z",
							},
						],
					}),
				]}
				onSelect={() => {}}
				onUnreadToggle={() => {}}
				onUnrespondedToggle={() => {}}
				selectedId={null}
				unreadOnly={false}
				unrespondedOnly={false}
			>
				<div />
			</InboxSidebar>,
		);

		const latestRow = screen
			.getAllByTestId("conversation-row")
			.find((row) => row.textContent?.includes("Contact latest"));

		expect(latestRow?.textContent).toContain("Newest timestamp");
		expect(latestRow?.textContent).not.toContain("Older array tail");
	});

	it("aligns outbound and inbound previews by direction", () => {
		renderWithIntl(
			<InboxSidebar
				conversations={[
					makeConversation({
						id: "outbound",
						lastMessageAt: "2026-04-26T11:00:00Z",
						messages: [
							{
								id: "message-outbound",
								direction: "outbound",
								deliveryStatus: "sent",
								authorLabel: "Agent",
								body: "Outbound preview text should truncate",
								createdAt: "2026-04-26T11:00:00Z",
							},
						],
					}),
					makeConversation({
						id: "inbound",
						lastMessageAt: "2026-04-26T10:00:00Z",
					}),
				]}
				onSelect={() => {}}
				onUnreadToggle={() => {}}
				onUnrespondedToggle={() => {}}
				selectedId={null}
				unreadOnly={false}
				unrespondedOnly={false}
			>
				<div />
			</InboxSidebar>,
		);

		const outboundRow = screen
			.getAllByTestId("conversation-row")
			.find((row) => row.textContent?.includes("Contact outbound"));
		const inboundRow = screen
			.getAllByTestId("conversation-row")
			.find((row) => row.textContent?.includes("Contact inbound"));
		const outboundPreview = within(outboundRow as HTMLElement).getByText(
			/Outbound preview/,
		);
		const inboundPreview = within(inboundRow as HTMLElement).getByText(
			"Message inbound",
		);

		expect(outboundPreview.className).toContain("text-right");
		expect(inboundPreview.className).toContain("text-left");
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
				onUnrespondedToggle={() => {}}
				selectedId={null}
				unreadOnly={false}
				unrespondedOnly={false}
			>
				<div />
			</InboxSidebar>,
		);

		const assignedRow = screen
			.getAllByTestId("conversation-row")
			.find((row) => row.textContent?.includes("Contact assigned"));

		expect(assignedRow).toBeTruthy();
		expect(assignedRow?.textContent).toContain("Assigned to Nadia, Amir");
		expect(assignedRow?.textContent).not.toContain("inbox.sidebar.assignedTo");
	});

	it("filters visible conversation rows by selected label", () => {
		renderWithIntl(
			<InboxSidebar
				conversations={[
					makeConversation({
						id: "urgent",
						lastMessageAt: "2026-04-26T10:00:00Z",
					}),
					makeConversation({
						id: "normal",
						lastMessageAt: "2026-04-26T09:00:00Z",
					}),
				]}
				conversationLabelsMap={{
					urgent: [
						{
							id: "label-urgent",
							workspace_id: "ws-1",
							name: "Urgent",
							color: "#dc2626",
							created_at: "2026-04-26T00:00:00Z",
							source: "user",
						},
					],
				}}
				workspaceLabels={[
					{
						id: "label-urgent",
						workspace_id: "ws-1",
						name: "Urgent",
						color: "#dc2626",
						created_at: "2026-04-26T00:00:00Z",
						source: "user",
					},
				]}
				onLabelFilterChange={() => {}}
				selectedLabelIds={["label-urgent"]}
				onSelect={() => {}}
				onUnreadToggle={() => {}}
				onUnrespondedToggle={() => {}}
				selectedId={null}
				unreadOnly={false}
				unrespondedOnly={false}
			>
				<div />
			</InboxSidebar>,
		);

		expect(screen.getAllByText("Contact urgent").length).toBeGreaterThan(0);
		expect(screen.queryByText("Contact normal")).toBeNull();
	});

	it("filters visible conversation rows by canonical tag ids when no labels map is passed", () => {
		renderWithIntl(
			<InboxSidebar
				conversations={[
					makeConversation({
						id: "urgent",
						lastMessageAt: "2026-04-26T10:00:00Z",
						tags: [{ id: "label-urgent", label: "Urgent", tone: "neutral" }],
					}),
					makeConversation({
						id: "normal",
						lastMessageAt: "2026-04-26T09:00:00Z",
					}),
				]}
				workspaceLabels={[
					{
						id: "label-urgent",
						workspace_id: "ws-1",
						name: "Urgent",
						color: "#dc2626",
						created_at: "2026-04-26T00:00:00Z",
						source: "user",
					},
				]}
				onLabelFilterChange={() => {}}
				selectedLabelIds={["label-urgent"]}
				onSelect={() => {}}
				onUnreadToggle={() => {}}
				onUnrespondedToggle={() => {}}
				selectedId={null}
				unreadOnly={false}
				unrespondedOnly={false}
			>
				<div />
			</InboxSidebar>,
		);

		expect(screen.getAllByText("Contact urgent").length).toBeGreaterThan(0);
		expect(screen.queryByText("Contact normal")).toBeNull();
	});

	it("lets operators pick labels from the sidebar filter", () => {
		const onLabelFilterChange = vi.fn();
		renderWithIntl(
			<InboxSidebar
				conversations={[
					makeConversation({
						id: "urgent",
						lastMessageAt: "2026-04-26T10:00:00Z",
					}),
				]}
				workspaceLabels={[
					{
						id: "label-urgent",
						workspace_id: "ws-1",
						name: "Urgent",
						color: "#dc2626",
						created_at: "2026-04-26T00:00:00Z",
						source: "user",
					},
				]}
				onLabelFilterChange={onLabelFilterChange}
				onSelect={() => {}}
				onUnreadToggle={() => {}}
				onUnrespondedToggle={() => {}}
				selectedId={null}
				unreadOnly={false}
				unrespondedOnly={false}
			>
				<div />
			</InboxSidebar>,
		);

		const labelFilterButtons = screen.getAllByRole("button", {
			name: "Labels: All",
		});
		fireEvent.click(labelFilterButtons[labelFilterButtons.length - 1]);
		const urgentButtons = screen.getAllByRole("button", { name: /Urgent/ });
		fireEvent.click(urgentButtons[urgentButtons.length - 1]);

		expect(onLabelFilterChange).toHaveBeenCalledWith(["label-urgent"]);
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
				onUnrespondedToggle={() => {}}
				selectedId="selected"
				unreadOnly={false}
				unrespondedOnly={false}
			>
				<div />
			</InboxSidebar>,
		);

		const unreadSelectedRow = screen
			.getAllByTestId("conversation-row")
			.find((row) => row.textContent?.includes("Contact selected"));
		expect(unreadSelectedRow).toBeTruthy();
		expect(unreadSelectedRow?.getAttribute("data-selected")).toBe("true");
		expect(unreadSelectedRow?.getAttribute("data-unread")).toBe("true");
		// Selected rows get the emerald ring (not the unread emerald left border,
		// which is neutralised to border-l-transparent so the edge doesn't double up).
		expect(unreadSelectedRow?.className).toContain("ring-emerald-500");
		expect(unreadSelectedRow?.className).toContain("border-l-transparent");
		expect(unreadSelectedRow?.className).not.toContain("border-l-emerald-500");
		expect(unreadSelectedRow?.className).toContain("bg-emerald-50/75");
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
					onUnrespondedToggle={() => {}}
					selectedId="selected"
					unreadOnly={false}
					unrespondedOnly={false}
				>
					<div />
				</InboxSidebar>
			</NextIntlClientProvider>,
		);

		const readSelectedRow = screen
			.getAllByTestId("conversation-row")
			.find((row) => row.textContent?.includes("Contact selected"));

		expect(readSelectedRow).toBeTruthy();
		expect(readSelectedRow?.getAttribute("data-selected")).toBe("true");
		expect(readSelectedRow?.getAttribute("data-unread")).toBeNull();
		expect(readSelectedRow?.className).toContain("bg-card");
		expect(readSelectedRow?.className).toContain("border-l-transparent");
		expect(readSelectedRow?.className).not.toContain("border-l-emerald-500");
		expect(readSelectedRow?.className).not.toContain("bg-emerald-50/75");
		expect(
			within(readSelectedRow as HTMLElement).queryByLabelText(/unread$/),
		).toBeNull();
	});

	it("filters out conversations where the last message is outbound when unrespondedOnly is on", () => {
		renderWithIntl(
			<InboxSidebar
				conversations={[
					makeConversation({
						id: "awaiting-reply",
						lastMessageAt: "2026-04-26T10:00:00Z",
						messages: [
							{
								id: "m-awaiting-1",
								direction: "outbound",
								deliveryStatus: "delivered",
								authorLabel: "Agent",
								body: "Earlier agent reply",
								createdAt: "2026-04-26T09:00:00Z",
							},
							{
								id: "m-awaiting-2",
								direction: "inbound",
								deliveryStatus: "delivered",
								authorLabel: "Customer",
								body: "Thanks, one more question",
								createdAt: "2026-04-26T10:00:00Z",
							},
						],
					}),
					makeConversation({
						id: "already-answered",
						lastMessageAt: "2026-04-26T11:00:00Z",
						messages: [
							{
								id: "m-answered-1",
								direction: "inbound",
								deliveryStatus: "delivered",
								authorLabel: "Customer",
								body: "Hi",
								createdAt: "2026-04-26T10:30:00Z",
							},
							{
								id: "m-answered-2",
								direction: "outbound",
								deliveryStatus: "delivered",
								authorLabel: "Agent",
								body: "Hello, how can we help?",
								createdAt: "2026-04-26T11:00:00Z",
							},
						],
					}),
				]}
				onSelect={() => {}}
				onUnreadToggle={() => {}}
				onUnrespondedToggle={() => {}}
				selectedId={null}
				unreadOnly={false}
				unrespondedOnly={true}
			>
				<div />
			</InboxSidebar>,
		);

		const rows = screen.getAllByTestId("conversation-row");
		expect(
			rows.some((row) => row.textContent?.includes("Contact awaiting-reply")),
		).toBe(true);
		expect(
			rows.some((row) => row.textContent?.includes("Contact already-answered")),
		).toBe(false);
	});

	it("hides system labels from the label filter pane but keeps user labels", () => {
		renderWithIntl(
			<InboxSidebar
				conversations={[
					makeConversation({
						id: "conv-1",
						lastMessageAt: "2026-04-26T10:00:00Z",
					}),
				]}
				workspaceLabels={[
					{
						id: "label-user",
						workspace_id: "ws-1",
						name: "VIP Customer",
						color: "#dc2626",
						created_at: "2026-04-26T00:00:00Z",
						source: "user",
					},
					{
						id: "label-system-meta",
						workspace_id: "ws-1",
						name: "meta",
						color: "#1877F2",
						created_at: "2026-04-26T00:00:00Z",
						source: "system",
					},
					{
						id: "label-system-campaign",
						workspace_id: "ws-1",
						name: "secret price switch",
						color: "#6366f1",
						created_at: "2026-04-26T00:00:00Z",
						source: "system",
					},
				]}
				onLabelFilterChange={() => {}}
				selectedLabelIds={[]}
				onSelect={() => {}}
				onUnreadToggle={() => {}}
				onUnrespondedToggle={() => {}}
				selectedId={null}
				unreadOnly={false}
				unrespondedOnly={false}
			>
				<div />
			</InboxSidebar>,
		);

		// Open the label filter popover. The sidebar renders mobile + desktop
		// variants; the proven pattern is to click the last "Labels: All" trigger.
		const labelFilterButtons = screen.getAllByRole("button", {
			name: "Labels: All",
		});
		fireEvent.click(labelFilterButtons[labelFilterButtons.length - 1]);

		// User-defined label is selectable.
		expect(
			screen.getAllByRole("button", { name: /VIP Customer/ }).length,
		).toBeGreaterThan(0);
		// Auto-generated/system labels are kept out of the filter pane.
		expect(
			screen.queryAllByRole("button", { name: /secret price switch/ }),
		).toHaveLength(0);
		expect(screen.queryAllByRole("button", { name: /^meta$/ })).toHaveLength(0);
	});
});
