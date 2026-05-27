import { auth } from "@repo/auth/server";
import {
	createAdminClient,
	getGbAgentAccessDecision,
	rejectDraftInSupabase,
} from "@repo/database";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";
import { POST } from "./route";

vi.mock("@repo/auth/server", () => ({ auth: vi.fn() }));
vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest: vi.fn(),
}));
vi.mock("@repo/database", () => ({
	createAdminClient: vi.fn(),
	getGbAgentAccessDecision: vi.fn(),
	rejectDraftInSupabase: vi.fn(),
}));

const authMock = vi.mocked(auth);
const resolveAccessMock = vi.mocked(resolveOperatorWorkspaceAccessForRequest);
const createAdminClientMock = vi.mocked(createAdminClient);
const getGbAgentAccessDecisionMock = vi.mocked(getGbAgentAccessDecision);
const rejectDraftMock = vi.mocked(rejectDraftInSupabase);

const createFakeAdmin = () => ({
	from: vi.fn(() => ({
		select: vi.fn().mockReturnThis(),
		eq: vi.fn().mockReturnThis(),
		maybeSingle: vi.fn().mockResolvedValue({
			data: {
				route: "human_review",
				metadata: { connectorResponse: { connectorId: "gb-customer-agent" } },
			},
			error: null,
		}),
	})),
});

describe("reject GB-Agent draft access gate", () => {
	beforeEach(() => {
		authMock.mockReset();
		resolveAccessMock.mockReset();
		createAdminClientMock.mockReset();
		getGbAgentAccessDecisionMock.mockReset();
		rejectDraftMock.mockReset();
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

	it("blocks connectorResponse-only human_review drafts before reject transition", async () => {
		getGbAgentAccessDecisionMock.mockResolvedValue({
			allowed: false,
			reason: "mode_disabled",
			mode: "human_review_preview",
		} as never);

		const response = await POST(
			new Request("http://localhost", { method: "POST", body: "{}" }),
			{
				params: Promise.resolve({
					conversationId: "conv-1",
					draftId: "draft-1",
				}),
			},
		);

		expect(response.status).toBe(403);
		await expect(response.json()).resolves.toEqual({
			error: "gb_agent_access_denied",
		});
		expect(getGbAgentAccessDecisionMock).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			userId: "user-1",
			mode: "human_review_preview",
		});
		expect(rejectDraftMock).not.toHaveBeenCalled();
	});

	it("allows rejecting human_review GB-Agent drafts (dismiss without send)", async () => {
		getGbAgentAccessDecisionMock.mockResolvedValue({
			allowed: true,
			mode: "human_review_preview",
		} as never);
		rejectDraftMock.mockResolvedValue({
			action: "rejected",
			draftId: "draft-1",
		} as never);

		const response = await POST(
			new Request("http://localhost", { method: "POST", body: "{}" }),
			{
				params: Promise.resolve({
					conversationId: "conv-1",
					draftId: "draft-1",
				}),
			},
		);

		expect(response.status).toBeLessThan(400);
		expect(rejectDraftMock).toHaveBeenCalled();
	});
});
