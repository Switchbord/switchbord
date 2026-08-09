import { beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.hoisted(() => vi.fn());
const resolveAccessMock = vi.hoisted(() => vi.fn());
const createAdminClientMock = vi.hoisted(() => vi.fn());
const captureExceptionMock = vi.hoisted(() => vi.fn());
const cancelPendingProactiveDraftsMock = vi.hoisted(() => vi.fn());
const expirePendingConversationDraftsMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/auth/server", () => ({ auth: authMock }));
vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest: resolveAccessMock,
}));
vi.mock("@repo/database", () => ({
	createAdminClient: createAdminClientMock,
	cancelPendingProactiveDraftsInSupabase: cancelPendingProactiveDraftsMock,
	expirePendingConversationDraftsInSupabase:
		expirePendingConversationDraftsMock,
}));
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

const adminForConversationPatch = (updatedRow: Record<string, unknown>) => {
	const single = vi.fn(async () => ({ data: updatedRow, error: null }));
	const select = vi.fn(() => ({ single }));
	const eq2 = vi.fn(() => ({ select }));
	const eq1 = vi.fn(() => ({ eq: eq2 }));
	const update = vi.fn(() => ({ eq: eq1 }));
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
					update,
				};
			}
			throw new Error(`unexpected table ${table}`);
		}),
		update,
		lastEq2: eq2,
		lastSelect: select,
	};
};

const patchRequest = (body: Record<string, unknown>) =>
	new Request("http://localhost/api/inbox/conversations/conv-1/actions", {
		method: "PATCH",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});

describe("PATCH /api/inbox/conversations/[conversationId]/actions unflag", () => {
	beforeEach(() => {
		authMock.mockReset();
		resolveAccessMock.mockReset();
		createAdminClientMock.mockReset();
		captureExceptionMock.mockReset();
		cancelPendingProactiveDraftsMock.mockReset();
		expirePendingConversationDraftsMock.mockReset();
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
		const response = await PATCH(patchRequest({ action: "unflag" }), context);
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

describe("PATCH /api/inbox/conversations/[conversationId]/actions pause_robot", () => {
	beforeEach(() => {
		authMock.mockReset();
		resolveAccessMock.mockReset();
		createAdminClientMock.mockReset();
		captureExceptionMock.mockReset();
		cancelPendingProactiveDraftsMock.mockReset();
		expirePendingConversationDraftsMock.mockReset();
		cancelPendingProactiveDraftsMock.mockResolvedValue({ cancelledCount: 1 });
		expirePendingConversationDraftsMock.mockResolvedValue({ expiredCount: 2 });
		authMock.mockResolvedValue({
			userId: "user-1",
			user: { email: "operator@example.com", email_confirmed_at: "now" },
		});
		resolveAccessMock.mockResolvedValue({
			status: "active",
			workspace: { id: "ws-1" },
		});
		// Fresh module so PATCH sees latest mocks after vi.mock of database.
		vi.resetModules();
	});

	it("pauses for a timed ISO until and cancels pending proactive drafts", async () => {
		const until = "2026-07-19T12:10:00.000Z";
		const admin = adminForConversationPatch({
			id: "conv-1",
			pinned_at: null,
			muted_until: null,
			robot_paused_until: until,
			closed_at: null,
			archived_at: null,
		});
		createAdminClientMock.mockReturnValue(admin);
		const { PATCH } = await import("./route");
		const response = await PATCH(
			patchRequest({ action: "pause_robot", robotPauseUntil: until }),
			context,
		);
		expect(response.status).toBe(200);
		await expect(response.json()).resolves.toMatchObject({
			ok: true,
			conversation: { id: "conv-1", robot_paused_until: until },
		});
		expect(admin.update).toHaveBeenCalledWith({
			robot_paused_until: until,
		});
		expect(cancelPendingProactiveDraftsMock).toHaveBeenCalledWith(
			admin,
			expect.objectContaining({
				workspaceId: "ws-1",
				conversationId: "conv-1",
			}),
		);
		expect(expirePendingConversationDraftsMock).toHaveBeenCalledWith(
			admin,
			expect.objectContaining({
				workspaceId: "ws-1",
				conversationId: "conv-1",
				reason: "robot_paused",
			}),
		);
	});

	it("pauses forever with infinity", async () => {
		const admin = adminForConversationPatch({
			id: "conv-1",
			robot_paused_until: "infinity",
		});
		createAdminClientMock.mockReturnValue(admin);
		const { PATCH } = await import("./route");
		const response = await PATCH(
			patchRequest({ action: "pause_robot", robotPauseUntil: "infinity" }),
			context,
		);
		expect(response.status).toBe(200);
		expect(admin.update).toHaveBeenCalledWith({
			robot_paused_until: "infinity",
		});
		expect(cancelPendingProactiveDraftsMock).toHaveBeenCalled();
		expect(expirePendingConversationDraftsMock).toHaveBeenCalledWith(
			admin,
			expect.objectContaining({ reason: "robot_paused" }),
		);
	});

	it("unpauses by clearing robot_paused_until and does not cancel drafts", async () => {
		const admin = adminForConversationPatch({
			id: "conv-1",
			robot_paused_until: null,
		});
		createAdminClientMock.mockReturnValue(admin);
		const { PATCH } = await import("./route");
		const response = await PATCH(
			patchRequest({ action: "unpause_robot" }),
			context,
		);
		expect(response.status).toBe(200);
		expect(admin.update).toHaveBeenCalledWith({
			robot_paused_until: null,
		});
		expect(cancelPendingProactiveDraftsMock).not.toHaveBeenCalled();
		expect(expirePendingConversationDraftsMock).not.toHaveBeenCalled();
	});

	it("returns 400 when pause_robot is missing robotPauseUntil", async () => {
		createAdminClientMock.mockReturnValue(adminForConversationPatch({}));
		const { PATCH } = await import("./route");
		const response = await PATCH(
			patchRequest({ action: "pause_robot" }),
			context,
		);
		expect(response.status).toBe(400);
		await expect(response.json()).resolves.toMatchObject({
			error: "invalid_payload",
		});
		expect(cancelPendingProactiveDraftsMock).not.toHaveBeenCalled();
		expect(expirePendingConversationDraftsMock).not.toHaveBeenCalled();
	});

	it("returns 404 for a conversation outside the operator workspace", async () => {
		const admin = {
			from: vi.fn(() => ({
				select: vi.fn(() => ({
					eq: vi.fn(() => ({
						eq: vi.fn(() => ({
							maybeSingle: vi.fn(async () => ({
								data: null,
								error: null,
							})),
						})),
					})),
				})),
			})),
		};
		createAdminClientMock.mockReturnValue(admin);
		const { PATCH } = await import("./route");
		const response = await PATCH(
			patchRequest({
				action: "pause_robot",
				robotPauseUntil: "infinity",
			}),
			context,
		);
		expect(response.status).toBe(404);
	});

	it("still returns ok when cancel pending drafts fails after pause", async () => {
		const until = "infinity";
		const admin = adminForConversationPatch({
			id: "conv-1",
			robot_paused_until: until,
		});
		createAdminClientMock.mockReturnValue(admin);
		cancelPendingProactiveDraftsMock.mockRejectedValue(
			new Error("cancel boom"),
		);
		const { PATCH } = await import("./route");
		const response = await PATCH(
			patchRequest({ action: "pause_robot", robotPauseUntil: until }),
			context,
		);
		expect(response.status).toBe(200);
		expect(captureExceptionMock).toHaveBeenCalled();
		// Message-draft expire still attempted after proactive cancel fails.
		expect(expirePendingConversationDraftsMock).toHaveBeenCalled();
	});

	it("still returns ok when expire pending message drafts fails after pause", async () => {
		const until = "infinity";
		const admin = adminForConversationPatch({
			id: "conv-1",
			robot_paused_until: until,
		});
		createAdminClientMock.mockReturnValue(admin);
		expirePendingConversationDraftsMock.mockRejectedValue(
			new Error("expire boom"),
		);
		const { PATCH } = await import("./route");
		const response = await PATCH(
			patchRequest({ action: "pause_robot", robotPauseUntil: until }),
			context,
		);
		expect(response.status).toBe(200);
		expect(captureExceptionMock).toHaveBeenCalled();
	});
});

describe("PATCH /api/inbox/conversations/[conversationId]/actions block_inbound", () => {
	beforeEach(() => {
		authMock.mockReset();
		resolveAccessMock.mockReset();
		createAdminClientMock.mockReset();
		captureExceptionMock.mockReset();
		cancelPendingProactiveDraftsMock.mockReset();
		expirePendingConversationDraftsMock.mockReset();
		cancelPendingProactiveDraftsMock.mockResolvedValue({ cancelledCount: 1 });
		expirePendingConversationDraftsMock.mockResolvedValue({ expiredCount: 1 });
		authMock.mockResolvedValue({
			userId: "user-1",
			user: { email: "operator@example.com", email_confirmed_at: "now" },
		});
		resolveAccessMock.mockResolvedValue({
			status: "active",
			workspace: { id: "ws-1" },
		});
		vi.resetModules();
	});

	const adminForBlock = (updatedRow: Record<string, unknown>) => {
		const single = vi.fn(async () => ({ data: updatedRow, error: null }));
		const select = vi.fn(() => ({ single }));
		const eq2 = vi.fn(() => ({ select }));
		const eq1 = vi.fn(() => ({ eq: eq2 }));
		const update = vi.fn(() => ({ eq: eq1 }));
		const auditInsert = vi.fn(async () => ({ data: null, error: null }));
		const agentUpdateChain = {
			eq: vi.fn(function agentEq() {
				return agentUpdateChain;
			}),
			in: vi.fn(function agentIn() {
				return agentUpdateChain;
			}),
			like: vi.fn(function agentLike() {
				return agentUpdateChain;
			}),
		};
		const agentUpdate = vi.fn(() => agentUpdateChain);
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
						update,
					};
				}
				if (table === "audit_logs") {
					return { insert: auditInsert };
				}
				if (table === "outbox_jobs") {
					return { update: agentUpdate };
				}
				throw new Error(`unexpected table ${table}`);
			}),
			update,
			auditInsert,
			agentUpdate,
		};
	};

	it("blocks inbound, audits actor+conversation, and cancels pending robot work", async () => {
		const blockedAt = "2026-08-09T12:00:00.000Z";
		const admin = adminForBlock({
			id: "conv-1",
			inbound_blocked_at: blockedAt,
			pinned_at: null,
			muted_until: null,
			robot_paused_until: null,
			closed_at: null,
			archived_at: null,
		});
		createAdminClientMock.mockReturnValue(admin);
		const { PATCH } = await import("./route");
		const response = await PATCH(
			patchRequest({ action: "block_inbound" }),
			context,
		);
		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body.ok).toBe(true);
		expect(body.conversation).toMatchObject({
			id: "conv-1",
			inbound_blocked_at: expect.any(String),
		});
		expect(admin.update).toHaveBeenCalledWith(
			expect.objectContaining({
				inbound_blocked_at: expect.any(String),
			}),
		);
		expect(admin.auditInsert).toHaveBeenCalledWith(
			expect.objectContaining({
				workspace_id: "ws-1",
				actor_user_id: "user-1",
				action: expect.stringMatching(/block_inbound|inbound\.block/),
				entity_id: "conv-1",
			}),
		);
		expect(cancelPendingProactiveDraftsMock).toHaveBeenCalledWith(
			admin,
			expect.objectContaining({
				workspaceId: "ws-1",
				conversationId: "conv-1",
			}),
		);
		expect(expirePendingConversationDraftsMock).toHaveBeenCalledWith(
			admin,
			expect.objectContaining({
				workspaceId: "ws-1",
				conversationId: "conv-1",
				reason: expect.stringMatching(/inbound_blocked|blocked/),
			}),
		);
		expect(admin.agentUpdate).toHaveBeenCalled();
	});

	it("unblocks inbound, audits, and does not cancel drafts", async () => {
		const admin = adminForBlock({
			id: "conv-1",
			inbound_blocked_at: null,
		});
		createAdminClientMock.mockReturnValue(admin);
		const { PATCH } = await import("./route");
		const response = await PATCH(
			patchRequest({ action: "unblock_inbound" }),
			context,
		);
		expect(response.status).toBe(200);
		expect(admin.update).toHaveBeenCalledWith({ inbound_blocked_at: null });
		expect(admin.auditInsert).toHaveBeenCalledWith(
			expect.objectContaining({
				actor_user_id: "user-1",
				entity_id: "conv-1",
				action: expect.stringMatching(/unblock_inbound|inbound\.unblock/),
			}),
		);
		expect(cancelPendingProactiveDraftsMock).not.toHaveBeenCalled();
		expect(expirePendingConversationDraftsMock).not.toHaveBeenCalled();
	});

	it("returns 404 for block_inbound outside the operator workspace", async () => {
		const admin = {
			from: vi.fn(() => ({
				select: vi.fn(() => ({
					eq: vi.fn(() => ({
						eq: vi.fn(() => ({
							maybeSingle: vi.fn(async () => ({
								data: null,
								error: null,
							})),
						})),
					})),
				})),
			})),
		};
		createAdminClientMock.mockReturnValue(admin);
		const { PATCH } = await import("./route");
		const response = await PATCH(
			patchRequest({ action: "block_inbound" }),
			context,
		);
		expect(response.status).toBe(404);
	});

	it("returns 401 when unauthenticated for block_inbound", async () => {
		authMock.mockResolvedValue({ userId: null, user: null });
		createAdminClientMock.mockReturnValue(adminForBlock({}));
		const { PATCH } = await import("./route");
		const response = await PATCH(
			patchRequest({ action: "block_inbound" }),
			context,
		);
		expect(response.status).toBe(401);
	});
});
