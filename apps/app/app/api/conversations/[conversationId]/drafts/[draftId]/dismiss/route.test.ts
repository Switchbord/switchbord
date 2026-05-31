import { auth } from "@repo/auth/server";
import {
	createAdminClient,
	getGbAgentAccessDecision,
	recordResponderRunOutcomeInSupabase,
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
	recordResponderRunOutcomeInSupabase: vi.fn(),
}));

const authMock = vi.mocked(auth);
const resolveAccessMock = vi.mocked(resolveOperatorWorkspaceAccessForRequest);
const createAdminClientMock = vi.mocked(createAdminClient);
const getGbAgentAccessDecisionMock = vi.mocked(getGbAgentAccessDecision);
const recordOutcomeMock = vi.mocked(recordResponderRunOutcomeInSupabase);

// Captures every table touched so we can assert the dismiss path never writes
// to message_drafts (it must not transition the draft).
const touchedTables: string[] = [];

const createFakeAdmin = () => ({
	from: vi.fn((table: string) => {
		touchedTables.push(table);
		return {
			select: vi.fn().mockReturnThis(),
			eq: vi.fn().mockReturnThis(),
			maybeSingle: vi.fn().mockResolvedValue({
				data: {
					route: "human_review",
					metadata: { connectorResponse: { connectorId: "gb-customer-agent" } },
				},
				error: null,
			}),
		};
	}),
});

describe("dismiss GB-Agent draft access gate", () => {
	beforeEach(() => {
		authMock.mockReset();
		resolveAccessMock.mockReset();
		createAdminClientMock.mockReset();
		getGbAgentAccessDecisionMock.mockReset();
		recordOutcomeMock.mockReset();
		touchedTables.length = 0;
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

	it("blocks dismiss before recording when access is denied", async () => {
		getGbAgentAccessDecisionMock.mockResolvedValue({
			allowed: false,
			reason: "mode_disabled",
			mode: "human_review_preview",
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
			mode: "human_review_preview",
		});
		expect(recordOutcomeMock).not.toHaveBeenCalled();
	});

	it("records a dismissed outcome when access is allowed without transitioning the draft", async () => {
		getGbAgentAccessDecisionMock.mockResolvedValue({
			allowed: true,
			mode: "human_review_preview",
		} as never);
		recordOutcomeMock.mockResolvedValue({
			action: "recorded",
			outcome: "dismissed",
		} as never);

		const response = await POST(new Request("http://localhost"), {
			params: Promise.resolve({ conversationId: "conv-1", draftId: "draft-1" }),
		});

		expect(response.status).toBeLessThan(400);
		await expect(response.json()).resolves.toEqual({
			ok: true,
			action: "recorded",
		});
		expect(recordOutcomeMock).toHaveBeenCalledWith(expect.anything(), {
			workspaceId: "ws-1",
			draftId: "draft-1",
			outcome: "dismissed",
			reviewedBy: "user-1",
		});
		// The route only reads message_drafts for the access gate; the outcome
		// write goes through the mocked adapter, so no draft transition occurs.
		expect(touchedTables).toEqual(["message_drafts"]);
	});
});
