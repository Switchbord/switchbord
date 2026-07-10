import { beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.hoisted(() => vi.fn());
const resolveAccessMock = vi.hoisted(() => vi.fn());
const createAdminClientMock = vi.hoisted(() => vi.fn());
const captureExceptionMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/auth/server", () => ({ auth: authMock }));
vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest: resolveAccessMock,
}));
vi.mock("@repo/database", () => ({ createAdminClient: createAdminClientMock }));
vi.mock("@repo/observability/error", () => ({
	captureException: captureExceptionMock,
}));

const context = { params: Promise.resolve({ conversationId: "conv-1" }) };

const adminForUnflag = () => {
	const update = vi.fn(() => ({
		eq: vi.fn(() => ({
			eq: vi.fn(() => ({
				is: vi.fn(() => ({
					select: vi.fn(async () => ({
						data: [{ id: "flag-1" }],
						error: null,
					})),
				})),
			})),
		})),
	}));
	return {
		from: vi.fn((table: string) => {
			if (table === "conversations") {
				return {
					select: vi.fn(() => ({
						eq: vi.fn(() => ({
							eq: vi.fn(() => ({
								maybeSingle: vi.fn(async () => ({
									data: { id: "conv-1", workspace_id: "ws-1" },
									error: null,
								})),
							})),
						})),
					})),
				};
			}
			if (table === "conversation_flag_instances") return { update };
			throw new Error(`unexpected table ${table}`);
		}),
		update,
	};
};

describe("PATCH /api/inbox/conversations/[conversationId]/actions unflag", () => {
	beforeEach(() => {
		authMock.mockReset();
		resolveAccessMock.mockReset();
		createAdminClientMock.mockReset();
		captureExceptionMock.mockReset();
		authMock.mockResolvedValue({
			userId: "user-1",
			user: { email: "operator@example.com", email_confirmed_at: "now" },
		});
		resolveAccessMock.mockResolvedValue({
			status: "active",
			workspace: { id: "ws-1" },
		});
	});

	it("deactivates only active instances in the operator workspace and returns an explicit empty flag list", async () => {
		const admin = adminForUnflag();
		createAdminClientMock.mockReturnValue(admin);
		const { PATCH } = await import("./route");
		const response = await PATCH(
			new Request("http://localhost/api/inbox/conversations/conv-1/actions", {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "unflag" }),
			}),
			context,
		);
		expect(response.status).toBe(200);
		await expect(response.json()).resolves.toMatchObject({
			ok: true,
			conversation: { id: "conv-1", activeFlags: [] },
			unflaggedCount: 1,
		});
		expect(admin.update).toHaveBeenCalledWith(
			expect.objectContaining({ deactivated_by_user_id: "user-1" }),
		);
	});
});
