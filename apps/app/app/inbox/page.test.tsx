import { render, screen } from "@testing-library/react";
import { redirect } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { INITIAL_INBOX_PAGE_SIZE } from "@/lib/inbox-page-size";

const authMock = vi.hoisted(() => vi.fn());
const resolveAccessMock = vi.hoisted(() => vi.fn());
const getConversationByIdMock = vi.hoisted(() => vi.fn());
const getRuntimeStatusMock = vi.hoisted(() => vi.fn());
const getSettingsOverviewMock = vi.hoisted(() => vi.fn());
const listConversationsMock = vi.hoisted(() => vi.fn());
const listTemplateMenuMock = vi.hoisted(() => vi.fn());
const inboxWorkspaceMock = vi.hoisted(() => vi.fn());
const resolveGbAgentInboxAccessMock = vi.hoisted(() => vi.fn());
const getUserSettingsProfileMock = vi.hoisted(() =>
	vi.fn<() => Promise<Record<string, unknown>>>(async () => ({
		displayName: "Operator",
	})),
);

vi.mock("@repo/auth/server", () => ({
	auth: authMock,
}));

vi.mock("@repo/database", () => ({
	getConversationById: getConversationByIdMock,
	getRuntimeStatus: getRuntimeStatusMock,
	getRuntimeIdentity: vi.fn(() => ({
		buildVersion: "test",
		environment: "development",
	})),
	getUserSettingsProfile: getUserSettingsProfileMock,
	getUserWorkspaces: vi.fn(async () => []),
	getSettingsOverview: getSettingsOverviewMock,
	listConversations: listConversationsMock,
	listTemplateMenu: listTemplateMenuMock,
}));

vi.mock("next/navigation", () => ({
	redirect: vi.fn((path: string) => {
		throw new Error(`redirect:${path}`);
	}),
}));

vi.mock("next-intl/server", () => ({
	getTranslations: vi.fn(async () => (key: string) => key),
}));

vi.mock("@/components/app-shell", () => ({
	AppShell: ({ children }: { children: React.ReactNode }) => (
		<div>{children}</div>
	),
}));

vi.mock("@/components/inbox-workspace", () => ({
	InboxWorkspace: (props: Record<string, unknown>) => {
		inboxWorkspaceMock(props);
		return <div data-testid="inbox-workspace" />;
	},
}));

vi.mock("@/lib/onboarding-access", () => ({
	shouldShowGettingStartedFlow: vi.fn(() => false),
}));

vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest: resolveAccessMock,
}));

vi.mock("@/lib/gb-agent-inbox-access", () => ({
	resolveGbAgentInboxAccess: resolveGbAgentInboxAccessMock,
}));

const runtimeStatus = { connected: true };
const settingsOverview = {
	onboarding: { complete: true, checklist: {} },
	channels: [],
};
const activeAccess = {
	status: "active",
	workspace: { id: "ws-1" },
	role: "admin",
};
const recentConversation = { id: "recent", messages: [] };
const deepLinkedConversation = {
	id: "2c366a3f-8f13-4fd7-a7a9-44f0af4a8c8e",
	messages: [{ id: "message-older" }],
};

describe("InboxPage conversation handoff links", () => {
	beforeEach(() => {
		authMock.mockReset();
		resolveAccessMock.mockReset();
		getConversationByIdMock.mockReset();
		getRuntimeStatusMock.mockReset();
		getSettingsOverviewMock.mockReset();
		listConversationsMock.mockReset();
		listTemplateMenuMock.mockReset();
		inboxWorkspaceMock.mockReset();
		getUserSettingsProfileMock.mockReset();
		getUserSettingsProfileMock.mockResolvedValue({ displayName: "Operator" });

		authMock.mockResolvedValue({
			userId: "user-1",
			user: { email: "operator@example.com", email_confirmed_at: "now" },
		});
		resolveAccessMock.mockResolvedValue(activeAccess);
		listConversationsMock.mockResolvedValue([recentConversation]);
		listTemplateMenuMock.mockResolvedValue([]);
		getRuntimeStatusMock.mockResolvedValue(runtimeStatus);
		getSettingsOverviewMock.mockResolvedValue(settingsOverview);
		getConversationByIdMock.mockResolvedValue(deepLinkedConversation);
		resolveGbAgentInboxAccessMock.mockResolvedValue({
			anyAllowed: true,
			humanReview: false,
		});
	});

	it("hydrates a shared conversation link even when it is outside the initial inbox page", async () => {
		const { default: InboxPage } = await import("./page");

		render(
			await InboxPage({
				searchParams: Promise.resolve({
					conversation: "2c366a3f-8f13-4fd7-a7a9-44f0af4a8c8e",
				}),
			}),
		);

		expect(screen.getByTestId("inbox-workspace")).toBeDefined();
		// SSR page-size guard: the initial payload must fetch exactly
		// INITIAL_INBOX_PAGE_SIZE conversations (shared constant in
		// lib/inbox-page-size.ts — keep the server fetch and the client's
		// exactly-full-page load-more comparison in lockstep) and a slim
		// 100-template menu (BORD-995: no components jsonb in the payload); the
		// client keyset load-more (re-armed by the mount-time broad refresh,
		// which derives hasMoreConversations from the server nextCursor) pages
		// in the rest on demand.
		// inboxSortOrder only takes effect with INBOX_SORT_KEY=inbox_sort_at.
		expect(listConversationsMock).toHaveBeenCalledWith(
			INITIAL_INBOX_PAGE_SIZE,
			0,
			"ws-1",
			{ inboxSortOrder: true },
		);
		expect(listTemplateMenuMock).toHaveBeenCalledWith(100, 0, "ws-1");
		expect(getConversationByIdMock).toHaveBeenCalledWith(
			"2c366a3f-8f13-4fd7-a7a9-44f0af4a8c8e",
			"ws-1",
		);
		expect(inboxWorkspaceMock).toHaveBeenCalledWith(
			expect.objectContaining({
				initialConversationId: "2c366a3f-8f13-4fd7-a7a9-44f0af4a8c8e",
				initialConversations: [deepLinkedConversation, recentConversation],
			}),
		);
	});

	it("resolves the GB-Agent UI gate server-side and hands it to InboxWorkspace", async () => {
		const { default: InboxPage } = await import("./page");

		render(
			await InboxPage({
				searchParams: Promise.resolve({}),
			}),
		);

		// BORD-PERF (a2): the gate is computed from the SSR settingsOverview +
		// operator identity, not a client mount fetch.
		expect(resolveGbAgentInboxAccessMock).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			userId: "user-1",
			settingsOverview,
		});
		expect(inboxWorkspaceMock).toHaveBeenCalledWith(
			expect.objectContaining({
				initialGbAgentAccess: { anyAllowed: true, humanReview: false },
			}),
		);
	});

	it("hands the saved preferences from the profile read to InboxWorkspace (frontend audit #8)", async () => {
		const preferences = {
			inbox: {
				assignedToMe: true,
				assigneeIds: [],
				campaignIds: [],
				labelIds: ["label-1"],
				groupsOnly: false,
				showArchived: false,
			},
			notifications: {
				popupEnabled: true,
				soundEnabled: false,
				soundVariant: "pop",
				visualEnabled: true,
			},
		};
		getUserSettingsProfileMock.mockResolvedValue({
			displayName: "Operator",
			preferences,
		});
		const { default: InboxPage } = await import("./page");

		render(await InboxPage({ searchParams: Promise.resolve({}) }));

		expect(getUserSettingsProfileMock).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			userId: "user-1",
			email: "operator@example.com",
		});
		expect(inboxWorkspaceMock).toHaveBeenCalledWith(
			expect.objectContaining({ initialPreferences: preferences }),
		);
	});

	it("leaves initialPreferences unset when the profile read fails, so the client fetches them", async () => {
		getUserSettingsProfileMock.mockRejectedValue(new Error("profile down"));
		const { default: InboxPage } = await import("./page");

		render(await InboxPage({ searchParams: Promise.resolve({}) }));

		expect(inboxWorkspaceMock).toHaveBeenCalledWith(
			expect.objectContaining({ initialPreferences: undefined }),
		);
	});

	it("falls back to the normal inbox page when a shared conversation is not in the caller workspace", async () => {
		getConversationByIdMock.mockResolvedValue(null);
		const { default: InboxPage } = await import("./page");

		render(
			await InboxPage({
				searchParams: Promise.resolve({
					conversation: "2c366a3f-8f13-4fd7-a7a9-44f0af4a8c8e",
				}),
			}),
		);

		expect(redirect).not.toHaveBeenCalled();
		expect(inboxWorkspaceMock).toHaveBeenCalledWith(
			expect.objectContaining({
				initialConversationId: "2c366a3f-8f13-4fd7-a7a9-44f0af4a8c8e",
				initialConversations: [recentConversation],
			}),
		);
	});

	it("ignores malformed conversation query params before hitting the database", async () => {
		const { default: InboxPage } = await import("./page");

		render(
			await InboxPage({
				searchParams: Promise.resolve({ conversation: "not-a-uuid" }),
			}),
		);

		expect(redirect).not.toHaveBeenCalled();
		expect(getConversationByIdMock).not.toHaveBeenCalled();
		expect(inboxWorkspaceMock).toHaveBeenCalledWith(
			expect.objectContaining({
				initialConversationId: undefined,
				initialConversations: [recentConversation],
			}),
		);
	});
});
