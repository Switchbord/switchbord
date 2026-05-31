import { auth } from "@repo/auth/server";
import {
	claimAcceptDraftInSupabase,
	createAdminClient,
	getGbAgentAccessDecision,
} from "@repo/database";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";
import { POST } from "./route";

vi.mock("@repo/auth/server", () => ({ auth: vi.fn() }));
vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest: vi.fn(),
}));
vi.mock("@repo/database", () => ({
	claimAcceptDraftInSupabase: vi.fn(),
	createAdminClient: vi.fn(),
	getGbAgentAccessDecision: vi.fn(),
}));

const authMock = vi.mocked(auth);
const resolveAccessMock = vi.mocked(resolveOperatorWorkspaceAccessForRequest);
const createAdminClientMock = vi.mocked(createAdminClient);
const getGbAgentAccessDecisionMock = vi.mocked(getGbAgentAccessDecision);
const claimAcceptDraftMock = vi.mocked(claimAcceptDraftInSupabase);

const createFakeAdmin = () => ({
	from: vi.fn(() => ({
		select: vi.fn().mockReturnThis(),
		eq: vi.fn().mockReturnThis(),
		maybeSingle: vi.fn().mockResolvedValue({
			data: {
				route: "draft_reply",
				metadata: { connectorResponse: { connectorId: "gb-customer-agent" } },
			},
			error: null,
		}),
	})),
});

describe("accept GB-Agent draft access gate", () => {
	beforeEach(() => {
		authMock.mockReset();
		resolveAccessMock.mockReset();
		createAdminClientMock.mockReset();
		getGbAgentAccessDecisionMock.mockReset();
		claimAcceptDraftMock.mockReset();
		authMock.mockResolvedValue({
			userId: "user-1",
			user: { email: "operator@example.com", email_confirmed_at: "now" },
		} as never);
		resolveAccessMock.mockResolvedValue({
			status: "active",
			workspace: { id: "ws-1" },
		} as never);
		createAdminClientMock.mockReturnValue(createFakeAdmin() as never);
	});

	it("blocks connectorResponse-only GB-Agent drafts before claim/transition", async () => {
		getGbAgentAccessDecisionMock.mockResolvedValue({
			allowed: false,
			reason: "not_allowlisted",
			mode: "draft_reply",
		} as never);

		const response = await POST(new Request("http://localhost"), {
			params: Promise.resolve({ conversationId: "conv-1", draftId: "draft-1" }),
		});

		expect(response.status).toBe(403);
		await expect(response.json()).resolves.toEqual({
			error: "gb_agent_access_denied",
		});
		expect(getGbAgentAccessDecisionMock).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			userId: "user-1",
			mode: "draft_reply",
		});
		expect(claimAcceptDraftMock).not.toHaveBeenCalled();
	});

	it("blocks accept for human_review GB-Agent drafts even when access is allowed", async () => {
		createAdminClientMock.mockReturnValue({
			from: vi.fn(() => ({
				select: vi.fn().mockReturnThis(),
				eq: vi.fn().mockReturnThis(),
				maybeSingle: vi.fn().mockResolvedValue({
					data: {
						route: "human_review",
						metadata: {
							connector: { id: "gb-customer-agent" },
							status: "human_review",
						},
					},
					error: null,
				}),
			})),
		} as never);
		getGbAgentAccessDecisionMock.mockResolvedValue({
			allowed: true,
			mode: "human_review_preview",
		} as never);

		const response = await POST(new Request("http://localhost"), {
			params: Promise.resolve({ conversationId: "conv-1", draftId: "draft-1" }),
		});

		expect(response.status).toBe(409);
		await expect(response.json()).resolves.toEqual({
			error: "human_review_not_sendable",
		});
		expect(claimAcceptDraftMock).not.toHaveBeenCalled();
	});

	it("blocks human_review even when a finalContent body is supplied, and never calls claim", async () => {
		createAdminClientMock.mockReturnValue({
			from: vi.fn(() => ({
				select: vi.fn().mockReturnThis(),
				eq: vi.fn().mockReturnThis(),
				maybeSingle: vi.fn().mockResolvedValue({
					data: {
						route: "human_review",
						metadata: {
							connector: { id: "gb-customer-agent" },
							status: "human_review",
						},
					},
					error: null,
				}),
			})),
		} as never);
		getGbAgentAccessDecisionMock.mockResolvedValue({
			allowed: true,
			mode: "human_review_preview",
		} as never);

		const response = await POST(
			new Request("http://localhost", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ finalContent: "Operator override text" }),
			}),
			{
				params: Promise.resolve({
					conversationId: "conv-1",
					draftId: "draft-1",
				}),
			},
		);

		expect(response.status).toBe(409);
		await expect(response.json()).resolves.toEqual({
			error: "human_review_not_sendable",
		});
		expect(claimAcceptDraftMock).not.toHaveBeenCalled();
	});

	it("forwards finalContent to the claim adapter and returns the outcome", async () => {
		getGbAgentAccessDecisionMock.mockResolvedValue({
			allowed: true,
			mode: "draft_reply",
		} as never);
		claimAcceptDraftMock.mockResolvedValue({
			action: "accepted",
			draftId: "draft-1",
			messageId: "message-1",
			outboxJobId: "job-1",
			outcome: "accepted_edited",
			edited: true,
			editDistance: 4,
			editDistanceRatio: 0.2,
		} as never);

		const response = await POST(
			new Request("http://localhost", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ finalContent: "Edited final body" }),
			}),
			{
				params: Promise.resolve({
					conversationId: "conv-1",
					draftId: "draft-1",
				}),
			},
		);

		expect(response.status).toBe(201);
		await expect(response.json()).resolves.toEqual({
			messageId: "message-1",
			outcome: "accepted_edited",
		});
		expect(claimAcceptDraftMock).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ finalContent: "Edited final body" }),
		);
	});

	it("does not forward blank finalContent", async () => {
		getGbAgentAccessDecisionMock.mockResolvedValue({
			allowed: true,
			mode: "draft_reply",
		} as never);
		claimAcceptDraftMock.mockResolvedValue({
			action: "accepted",
			draftId: "draft-1",
			messageId: "message-1",
			outboxJobId: "job-1",
			outcome: "accepted",
			edited: false,
		} as never);

		await POST(
			new Request("http://localhost", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ finalContent: "   " }),
			}),
			{
				params: Promise.resolve({
					conversationId: "conv-1",
					draftId: "draft-1",
				}),
			},
		);

		const args = claimAcceptDraftMock.mock.calls[0]?.[1] as Record<
			string,
			unknown
		>;
		expect(args).not.toHaveProperty("finalContent");
	});

	it("does not forward oversized finalContent (> 8000 chars)", async () => {
		getGbAgentAccessDecisionMock.mockResolvedValue({
			allowed: true,
			mode: "draft_reply",
		} as never);
		claimAcceptDraftMock.mockResolvedValue({
			action: "accepted",
			draftId: "draft-1",
			messageId: "message-1",
			outboxJobId: "job-1",
			outcome: "accepted",
			edited: false,
		} as never);

		await POST(
			new Request("http://localhost", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ finalContent: "a".repeat(8001) }),
			}),
			{
				params: Promise.resolve({
					conversationId: "conv-1",
					draftId: "draft-1",
				}),
			},
		);

		const args = claimAcceptDraftMock.mock.calls[0]?.[1] as Record<
			string,
			unknown
		>;
		expect(args).not.toHaveProperty("finalContent");
	});

	it("does not 500 on a bodyless POST and returns the accepted outcome", async () => {
		getGbAgentAccessDecisionMock.mockResolvedValue({
			allowed: true,
			mode: "draft_reply",
		} as never);
		claimAcceptDraftMock.mockResolvedValue({
			action: "accepted",
			draftId: "draft-1",
			messageId: "message-1",
			outboxJobId: "job-1",
			outcome: "accepted",
			edited: false,
		} as never);

		const response = await POST(new Request("http://localhost"), {
			params: Promise.resolve({ conversationId: "conv-1", draftId: "draft-1" }),
		});

		expect(response.status).toBe(201);
		await expect(response.json()).resolves.toEqual({
			messageId: "message-1",
			outcome: "accepted",
		});
		const args = claimAcceptDraftMock.mock.calls[0]?.[1] as Record<
			string,
			unknown
		>;
		expect(args).not.toHaveProperty("finalContent");
	});
});
