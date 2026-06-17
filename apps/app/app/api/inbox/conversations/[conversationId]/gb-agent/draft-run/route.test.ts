import { beforeEach, describe, expect, it, vi } from "vitest";

const dnsLookupMock = vi.hoisted(() => vi.fn());
const authMock = vi.hoisted(() => vi.fn());
const resolveAccessMock = vi.hoisted(() => vi.fn());
const getSettingsOverviewMock = vi.hoisted(() => vi.fn());
const getGbAgentAccessDecisionMock = vi.hoisted(() => vi.fn());
const getConversationByIdMock = vi.hoisted(() => vi.fn());
const readWorkspaceSecretMock = vi.hoisted(() => vi.fn());
const upstreamFetchMock = vi.hoisted(() => vi.fn());

vi.mock("node:dns/promises", () => ({
	default: { lookup: dnsLookupMock },
	lookup: dnsLookupMock,
}));

vi.mock("@repo/auth/server", () => ({ auth: authMock }));

vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest: resolveAccessMock,
}));

vi.mock("@repo/database", () => ({
	getConversationById: getConversationByIdMock,
	getGbAgentAccessDecision: getGbAgentAccessDecisionMock,
	getSettingsOverview: getSettingsOverviewMock,
	readWorkspaceSecret: readWorkspaceSecretMock,
}));

import { maxDuration, POST, UPSTREAM_TIMEOUT_MS } from "./route";

const configuredOverview = {
	developer: {
		integrations: [
			{
				id: "gb-customer-agent",
				status: "configured",
				enabled: true,
				endpointUrl: "https://gb-agent.example.com/api/agent/draft-run",
			},
		],
	},
};

const inboundMessage = {
	id: "msg-inbound-1",
	direction: "inbound",
	deliveryStatus: "read",
	authorLabel: "Maria Rossi",
	body: "Sent",
	createdAt: "2026-05-19T07:00:00.000Z",
	phoneE164: "+155****4567",
};

const conversation = {
	id: "conv-1",
	channel: { id: "channel-1", provider: "meta_whatsapp_cloud" },
	contact: { id: "contact-1", name: "Maria Rossi", locale: "it" },
	messages: [inboundMessage],
};

const activeAccess = { status: "active", workspace: { id: "ws-1" } };

const routeContext = (conversationId = "conv-1") => ({
	params: Promise.resolve({ conversationId }),
});

const request = (body: unknown, pathConversationId = "conv-1") =>
	new Request(
		`http://localhost/api/inbox/conversations/${pathConversationId}/gb-agent/draft-run`,
		{
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		},
	);

const jsonUpstream = (payload: unknown, ok = true, status = 200) => ({
	ok,
	status,
	json: async () => payload,
});

describe("POST /api/inbox/conversations/[conversationId]/gb-agent/draft-run", () => {
	it("allows enough serverless duration to match the long GBCA draft-run", () => {
		expect(maxDuration).toBeGreaterThanOrEqual(240);
		expect(UPSTREAM_TIMEOUT_MS).toBeGreaterThanOrEqual(240_000);
	});

	beforeEach(() => {
		dnsLookupMock.mockReset();
		dnsLookupMock.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
		authMock.mockReset();
		resolveAccessMock.mockReset();
		getSettingsOverviewMock.mockReset();
		getGbAgentAccessDecisionMock.mockReset();
		getConversationByIdMock.mockReset();
		readWorkspaceSecretMock.mockReset();
		upstreamFetchMock.mockReset();
		vi.unstubAllGlobals();
		vi.stubGlobal("fetch", upstreamFetchMock);

		authMock.mockResolvedValue({
			userId: "user-1",
			user: {
				email: "op@example.com",
				email_confirmed_at: "now",
				user_metadata: {},
			},
		});
		resolveAccessMock.mockResolvedValue(activeAccess);
		getSettingsOverviewMock.mockResolvedValue(configuredOverview);
		getGbAgentAccessDecisionMock.mockResolvedValue({
			allowed: true,
			reason: null,
			mode: "draft_with_me",
		});
		getConversationByIdMock.mockResolvedValue(conversation);
		readWorkspaceSecretMock.mockResolvedValue("super-secret-bearer");
	});

	it("returns a sanitized draft on a draft_created response and never leaks the bearer", async () => {
		upstreamFetchMock.mockResolvedValueOnce(
			jsonUpstream({
				version: "connector:draft-run-response:v1",
				connectorId: "gb-customer-agent",
				runId: "run-1",
				status: "draft_created",
				draft: {
					body: "Deterministic fallback reply",
					language: "it",
					safeToAutoSend: true, // upstream lie — must be re-asserted false
					requiresHumanApproval: false,
					internalNote: "drop me",
				},
				evidence: [{ type: "message", id: "msg-1" }],
				extraUpstreamField: "should-not-pass-through",
			}),
		);

		const response = await POST(
			request({ inboundMessageId: "msg-inbound-1" }),
			routeContext(),
		);
		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body.status).toBe("draft_created");
		expect(body.draft.body).toBe("Deterministic fallback reply");
		// Contractually-fixed flags are re-asserted regardless of upstream values.
		expect(body.draft.safeToAutoSend).toBe(false);
		expect(body.draft.requiresHumanApproval).toBe(true);
		expect(body.requiresHumanApproval).toBe(true);
		// Extra upstream fields are dropped.
		expect(body.draft.internalNote).toBeUndefined();
		expect(body.extraUpstreamField).toBeUndefined();

		// The Vault bearer is sent ONLY on the outbound upstream request.
		const init = upstreamFetchMock.mock.calls[0][1] as RequestInit;
		expect((init.headers as Record<string, string>).Authorization).toBe(
			"Bearer super-secret-bearer",
		);
		// The endpoint hit is the deterministic draft-run, not the stream.
		expect(String(upstreamFetchMock.mock.calls[0][0])).toContain(
			"/api/agent/draft-run",
		);
	});

	it("returns the handoff status (no draft) on a human_review response", async () => {
		upstreamFetchMock.mockResolvedValueOnce(
			jsonUpstream({
				version: "connector:draft-run-response:v1",
				connectorId: "gb-customer-agent",
				runId: "run-1",
				status: "human_review",
				handoffReason: "needs_pricing_confirmation",
				evidence: [{ type: "message", id: "msg-1" }],
			}),
		);

		const response = await POST(
			request({ inboundMessageId: "msg-inbound-1" }),
			routeContext(),
		);
		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body.status).toBe("human_review");
		expect(body.handoffReason).toBe("needs_pricing_confirmation");
		expect(body.draft).toBeUndefined();
	});

	it("returns 403 when draft_with_me access is denied (flag off)", async () => {
		getGbAgentAccessDecisionMock.mockResolvedValueOnce({
			allowed: false,
			reason: "mode_disabled",
			mode: "draft_with_me",
		});
		const response = await POST(
			request({ inboundMessageId: "msg-inbound-1" }),
			routeContext(),
		);
		expect(response.status).toBe(403);
		expect(upstreamFetchMock).not.toHaveBeenCalled();
	});

	it("returns 502 when the upstream draft-run fails", async () => {
		upstreamFetchMock.mockResolvedValueOnce(jsonUpstream({}, false, 500));
		const response = await POST(
			request({ inboundMessageId: "msg-inbound-1" }),
			routeContext(),
		);
		expect(response.status).toBe(502);
		const body = await response.json();
		expect(body.error).toBe("gb_agent_connector_draft_run_failed");
	});

	it("returns 404 when the inbound message id is unknown", async () => {
		const response = await POST(
			request({ inboundMessageId: "msg-does-not-exist" }),
			routeContext(),
		);
		expect(response.status).toBe(404);
		expect(upstreamFetchMock).not.toHaveBeenCalled();
	});
});
