import { beforeEach, describe, expect, it, vi } from "vitest";

const resolveInboxAccessMock = vi.hoisted(() => vi.fn());
const getGbAgentAccessDecisionMock = vi.hoisted(() => vi.fn());
const getConversationByIdMock = vi.hoisted(() => vi.fn());
const recordArtifactsMock = vi.hoisted(() => vi.fn());
const createAdminClientMock = vi.hoisted(() => vi.fn(() => ({})));

vi.mock("@/lib/gb-agent-connector-request", () => ({
	resolveInboxAccess: resolveInboxAccessMock,
	parseJsonBody: async (request: Request) => {
		try {
			return await request.json();
		} catch {
			throw new Error("invalid_json");
		}
	},
	validateIdentifier: (value: string) => value,
	MAX_IDENTIFIER_LENGTH: 200,
}));

vi.mock("@repo/database", () => ({
	createAdminClient: createAdminClientMock,
	getConversationById: getConversationByIdMock,
	getGbAgentAccessDecision: getGbAgentAccessDecisionMock,
	recordDraftWithMeArtifactsInSupabase: recordArtifactsMock,
}));

vi.mock("@repo/observability/error", () => ({ captureException: vi.fn() }));

import { POST } from "./route";

const CONV = "11111111-1111-1111-1111-111111111111";
const ctx = { params: Promise.resolve({ conversationId: CONV }) };

const inboundMessage = { id: "msg-in-1", direction: "inbound", body: "Ciao" };

const body = {
	inboundMessageId: "msg-in-1",
	sessionId: "sess-1",
	status: "final" as const,
	trace: [{ label: "resolved product", detailType: "decision" as const }],
	finalDraft: "Ecco la proposta...",
};

const makeRequest = (payload: unknown = body) =>
	new Request(
		`https://app.test/api/inbox/conversations/${CONV}/gb-agent/draft-with-me/artifacts`,
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(payload),
		},
	);

describe("POST draft-with-me artifacts (BORD-740)", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		resolveInboxAccessMock.mockResolvedValue({
			userId: "user-1",
			workspaceId: "ws-1",
		});
		getGbAgentAccessDecisionMock.mockResolvedValue({ allowed: true });
		getConversationByIdMock.mockResolvedValue({
			id: CONV,
			messages: [inboundMessage],
		});
		recordArtifactsMock.mockResolvedValue({
			action: "created",
			runId: "run-1",
			idempotencyKey: "k1",
		});
	});

	it("persists artifacts and returns the action + runId (200)", async () => {
		const res = await POST(makeRequest(), ctx);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ action: "created", runId: "run-1" });
		// Operator-private: the initiating user id is forwarded to the finalizer.
		expect(recordArtifactsMock).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				workspaceId: "ws-1",
				conversationId: CONV,
				operatorUserId: "user-1",
				sessionId: "sess-1",
				status: "final",
			}),
		);
	});

	it("returns 401 when unauthenticated", async () => {
		resolveInboxAccessMock.mockRejectedValue(new Error("unauthenticated"));
		const res = await POST(makeRequest(), ctx);
		expect(res.status).toBe(401);
		expect(recordArtifactsMock).not.toHaveBeenCalled();
	});

	it("returns 403 when draft_with_me is not allowed for the operator", async () => {
		getGbAgentAccessDecisionMock.mockResolvedValue({
			allowed: false,
			reason: "mode_disabled",
		});
		const res = await POST(makeRequest(), ctx);
		expect(res.status).toBe(403);
		expect(recordArtifactsMock).not.toHaveBeenCalled();
	});

	it("returns 404 when the conversation is not found in the workspace", async () => {
		getConversationByIdMock.mockResolvedValue(null);
		const res = await POST(makeRequest(), ctx);
		expect(res.status).toBe(404);
		expect(recordArtifactsMock).not.toHaveBeenCalled();
	});

	it("returns 404 when the referenced inbound message is absent", async () => {
		getConversationByIdMock.mockResolvedValue({ id: CONV, messages: [] });
		const res = await POST(makeRequest(), ctx);
		expect(res.status).toBe(404);
		expect(recordArtifactsMock).not.toHaveBeenCalled();
	});

	it("returns 400 for an invalid payload (bad status enum)", async () => {
		const res = await POST(makeRequest({ ...body, status: "bogus" }), ctx);
		expect(res.status).toBe(400);
		expect(recordArtifactsMock).not.toHaveBeenCalled();
	});
});
