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
});
