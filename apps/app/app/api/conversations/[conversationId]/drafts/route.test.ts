import { auth } from "@repo/auth/server";
import { createAdminClient, getGbAgentAccessDecision } from "@repo/database";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";
import { GET } from "./route";

vi.mock("@repo/auth/server", () => ({ auth: vi.fn() }));
vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest: vi.fn(),
}));
vi.mock("@repo/database", () => ({
	createAdminClient: vi.fn(),
	getGbAgentAccessDecision: vi.fn(),
}));

const authMock = vi.mocked(auth);
const resolveAccessMock = vi.mocked(resolveOperatorWorkspaceAccessForRequest);
const createAdminClientMock = vi.mocked(createAdminClient);
const getGbAgentAccessDecisionMock = vi.mocked(getGbAgentAccessDecision);

const routeContext = { params: Promise.resolve({ conversationId: "conv-1" }) };
const request = new Request("http://localhost/api/conversations/conv-1/drafts");

const createFakeAdmin = (rows: unknown[]) => ({
	from: vi.fn(() => ({
		select: vi.fn().mockReturnThis(),
		eq: vi.fn().mockReturnThis(),
		order: vi.fn().mockResolvedValue({ data: rows, error: null }),
	})),
});

describe("GET /api/conversations/[conversationId]/drafts", () => {
	beforeEach(() => {
		authMock.mockReset();
		resolveAccessMock.mockReset();
		createAdminClientMock.mockReset();
		getGbAgentAccessDecisionMock.mockReset();
		authMock.mockResolvedValue({
			userId: "user-1",
			user: { email: "operator@example.com", email_confirmed_at: "now" },
		} as never);
		resolveAccessMock.mockResolvedValue({
			status: "active",
			workspace: { id: "ws-1" },
		} as never);
	});

	it("filters GB-Agent drafts for operators without matching mode access", async () => {
		createAdminClientMock.mockReturnValue(
			createFakeAdmin([
				{
					id: "gb-draft",
					route: "draft_reply",
					metadata: { connector: { id: "gb-customer-agent" } },
				},
				{
					id: "gb-draft-legacy",
					route: "draft_reply",
					metadata: {
						connectorResponse: { connectorId: "gb-customer-agent" },
					},
				},
				{
					id: "human-review",
					route: "human_review",
					metadata: { connector: { id: "gb-customer-agent" } },
				},
				{
					id: "other-draft",
					route: "draft_reply",
					metadata: { connector: { id: "other-agent" } },
				},
			]) as never,
		);
		getGbAgentAccessDecisionMock.mockImplementation(
			async ({ mode }) =>
				({
					workspaceId: "ws-1",
					userId: "user-1",
					mode: mode as "draft_reply" | "human_review_preview",
					allowed: mode === "human_review_preview",
					reason: mode === "human_review_preview" ? null : "not_allowlisted",
					settings: {},
				}) as never,
		);

		const response = await GET(request, routeContext);

		expect(response.status).toBe(200);
		await expect(response.json()).resolves.toEqual({
			drafts: [
				{
					id: "human-review",
					route: "human_review",
					metadata: { connector: { id: "gb-customer-agent" } },
				},
				{
					id: "other-draft",
					route: "draft_reply",
					metadata: { connector: { id: "other-agent" } },
				},
			],
		});
		expect(getGbAgentAccessDecisionMock).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			userId: "user-1",
			mode: "draft_reply",
		});
		expect(getGbAgentAccessDecisionMock).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			userId: "user-1",
			mode: "human_review_preview",
		});
	});

	it("returns human_review GB-Agent drafts to operators with human_review_preview access", async () => {
		createAdminClientMock.mockReturnValue(
			createFakeAdmin([
				{
					id: "human-review-1",
					route: "human_review",
					metadata: {
						connector: { id: "gb-customer-agent" },
						status: "human_review",
					},
					content: "[gb-agent:human_review] non-sendable handoff packet",
				},
			]) as never,
		);
		getGbAgentAccessDecisionMock.mockResolvedValue({
			workspaceId: "ws-1",
			userId: "user-1",
			mode: "human_review_preview",
			allowed: true,
			reason: null,
			settings: {},
		} as never);

		const response = await GET(request, routeContext);

		expect(response.status).toBe(200);
		const body = (await response.json()) as { drafts: unknown[] };
		expect(body.drafts).toHaveLength(1);
		expect(getGbAgentAccessDecisionMock).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			userId: "user-1",
			mode: "human_review_preview",
		});
	});

	it("hides human_review GB-Agent drafts from operators without human_review_preview access", async () => {
		createAdminClientMock.mockReturnValue(
			createFakeAdmin([
				{
					id: "human-review-2",
					route: "human_review",
					metadata: {
						connector: { id: "gb-customer-agent" },
						status: "human_review",
					},
					content: "[gb-agent:human_review] non-sendable handoff packet",
				},
			]) as never,
		);
		getGbAgentAccessDecisionMock.mockResolvedValue({
			workspaceId: "ws-1",
			userId: "user-1",
			mode: "human_review_preview",
			allowed: false,
			reason: "mode_disabled",
			settings: {},
		} as never);

		const response = await GET(request, routeContext);

		expect(response.status).toBe(200);
		const body = (await response.json()) as { drafts: unknown[] };
		expect(body.drafts).toHaveLength(0);
	});
});
