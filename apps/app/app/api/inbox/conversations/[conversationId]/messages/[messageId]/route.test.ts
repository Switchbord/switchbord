import { beforeEach, describe, expect, it, vi } from "vitest";

const analyticsCaptureMock = vi.hoisted(() => vi.fn());
const analyticsShutdownMock = vi.hoisted(() => vi.fn());
const flushAnalyticsBackgroundMock = vi.hoisted(() => vi.fn());
const authMock = vi.hoisted(() => vi.fn());
const createAdminClientMock = vi.hoisted(() => vi.fn());
const resolveAccessMock = vi.hoisted(() => vi.fn());
const softDeleteMessageMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/analytics/server", () => ({
	analytics: { capture: analyticsCaptureMock, shutdown: analyticsShutdownMock },
	flushAnalyticsBackground: flushAnalyticsBackgroundMock,
}));

vi.mock("@repo/auth/server", () => ({
	auth: authMock,
}));

vi.mock("@repo/database", () => ({
	createAdminClient: createAdminClientMock,
	softDeleteMessageInSupabase: softDeleteMessageMock,
}));

vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest: resolveAccessMock,
}));

import { DELETE } from "./route";

const createQueryBuilder = () => {
	const builder = {
		select: vi.fn(() => builder),
		eq: vi.fn(() => builder),
		maybeSingle: vi.fn(),
	};
	return builder;
};

describe("DELETE inbox conversation message", () => {
	beforeEach(() => {
		analyticsCaptureMock.mockReset();
		analyticsShutdownMock.mockReset();
		authMock.mockReset();
		createAdminClientMock.mockReset();
		resolveAccessMock.mockReset();
		softDeleteMessageMock.mockReset();
		createAdminClientMock.mockReturnValue({ marker: "admin" });
		authMock.mockResolvedValue({
			userId: "user-1",
			user: { email: "nadia@example.com", email_confirmed_at: "now" },
		});
		resolveAccessMock.mockResolvedValue({
			status: "active",
			workspace: { id: "ws-1" },
		});
		softDeleteMessageMock.mockResolvedValue({
			id: "11111111-1111-4111-8111-111111111111",
			body: "Hidden",
			meta: {
				deletedAt: "2026-04-28T10:10:00.000Z",
				deletedBy: "user-1",
			},
		});
	});

	it("soft deletes a non-draft message via workspace-scoped adapter call", async () => {
		const response = await DELETE(
			new Request(
				"http://localhost/api/inbox/conversations/conv-1/messages/11111111-1111-4111-8111-111111111111",
				{
					method: "DELETE",
				},
			),
			{
				params: Promise.resolve({
					conversationId: "conv-1",
					messageId: "11111111-1111-4111-8111-111111111111",
				}),
			},
		);

		expect(response.status).toBe(200);
		expect(softDeleteMessageMock).toHaveBeenCalledWith(
			expect.objectContaining({ marker: "admin" }),
			expect.objectContaining({
				workspaceId: "ws-1",
				conversationId: "conv-1",
				messageId: "11111111-1111-4111-8111-111111111111",
				deletedBy: "user-1",
			}),
		);
		expect(await response.json()).toMatchObject({
			deleted: true,
			message: {
				id: "11111111-1111-4111-8111-111111111111",
				meta: { deletedBy: "user-1" },
			},
		});
	});

	it("rejects approval for soft-deleted drafts", async () => {
		const messagesQuery = createQueryBuilder();
		messagesQuery.maybeSingle.mockResolvedValueOnce({
			data: {
				id: "11111111-1111-4111-8111-111111111111",
				status: "draft",
				body: "Hidden draft",
				conversation_id: "conv-1",
				workspace_id: "ws-1",
				channel_id: "channel-1",
				contact_id: "contact-1",
				send_mode: "freeform",
				template_name: null,
				payload: { deletedAt: "2026-04-28T10:10:00.000Z" },
			},
			error: null,
		});
		createAdminClientMock.mockReturnValueOnce({
			from: vi.fn((table: string) => {
				if (table === "messages") return messagesQuery;
				throw new Error(`unexpected table ${table}`);
			}),
		});
		const { PATCH } = await import("./route");
		const response = await PATCH(
			new Request(
				"http://localhost/api/inbox/conversations/conv-1/messages/11111111-1111-4111-8111-111111111111",
				{
					method: "PATCH",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ action: "approve" }),
				},
			),
			{
				params: Promise.resolve({
					conversationId: "conv-1",
					messageId: "11111111-1111-4111-8111-111111111111",
				}),
			},
		);

		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({ error: "message_deleted" });
	});
});
