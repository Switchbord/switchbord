import { beforeEach, describe, expect, it, vi } from "vitest";

const requireDeveloperConfigAccessMock = vi.hoisted(() => vi.fn());
const getGbAgentAccessDecisionMock = vi.hoisted(() => vi.fn());
const runGbAgentBulkRetryMock = vi.hoisted(() => vi.fn());
const getConversationByIdMock = vi.hoisted(() => vi.fn());
const queueOutboxJobMock = vi.hoisted(() => vi.fn());
const buildRetryRegenerationDedupeKeyMock = vi.hoisted(() =>
	vi.fn(() => "connector-draft-run:retry:deadbeef"),
);

const getConfiguredGbAgentIntegrationMock = vi.hoisted(() => vi.fn());
const parseTrustedEndpointUrlMock = vi.hoisted(() => vi.fn());
const assertPublicEndpointHostMock = vi.hoisted(() => vi.fn());
const buildPayloadMock = vi.hoisted(() => vi.fn(() => ({ built: true })));

vi.mock("@/lib/settings-auth", () => ({
	requireDeveloperConfigAccess: requireDeveloperConfigAccessMock,
}));

vi.mock("@repo/database", () => ({
	getGbAgentAccessDecision: getGbAgentAccessDecisionMock,
	runGbAgentBulkRetry: runGbAgentBulkRetryMock,
	getConversationById: getConversationByIdMock,
	queueOutboxJob: queueOutboxJobMock,
	buildRetryRegenerationDedupeKey: buildRetryRegenerationDedupeKeyMock,
}));

vi.mock("@repo/domain", () => ({
	CONNECTOR_DRAFT_RUN_JOB_TYPE: "connector.draft_run",
}));

vi.mock("@repo/observability/error", () => ({
	captureException: vi.fn(),
}));

vi.mock("@/lib/gb-agent-connector-request", () => ({
	getConfiguredGbAgentIntegration: getConfiguredGbAgentIntegrationMock,
	parseTrustedEndpointUrl: parseTrustedEndpointUrlMock,
	assertPublicEndpointHost: assertPublicEndpointHostMock,
	buildPayload: buildPayloadMock,
	isRecord: (value: unknown): value is Record<string, unknown> =>
		typeof value === "object" && value !== null && !Array.isArray(value),
}));

import { POST } from "./route";

const postRequest = (body?: unknown) =>
	new Request(
		"http://localhost/api/settings/connectors/gb-agent/retry-failed",
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		},
	);

const allowedDecision = {
	allowed: true,
	reason: null,
	settings: { includeCustomerTravelContext: false },
};

describe("/api/settings/connectors/gb-agent/retry-failed", () => {
	beforeEach(() => {
		requireDeveloperConfigAccessMock.mockReset();
		getGbAgentAccessDecisionMock.mockReset();
		runGbAgentBulkRetryMock.mockReset();
		getConversationByIdMock.mockReset();
		queueOutboxJobMock.mockReset();
		getConfiguredGbAgentIntegrationMock.mockReset();
		parseTrustedEndpointUrlMock.mockReset();
		assertPublicEndpointHostMock.mockReset();

		getConfiguredGbAgentIntegrationMock.mockResolvedValue({
			endpointUrl: "https://gbca.example/api/agent/draft-run",
		});
		parseTrustedEndpointUrlMock.mockReturnValue(
			new URL("https://gbca.example/api/agent/draft-run"),
		);
		assertPublicEndpointHostMock.mockResolvedValue(undefined);
	});

	it("maps unauthenticated requests to 401", async () => {
		requireDeveloperConfigAccessMock.mockRejectedValue(
			new Error("unauthenticated"),
		);

		const response = await POST(postRequest({}));

		expect(response.status).toBe(401);
		expect(await response.json()).toEqual({ error: "unauthenticated" });
		expect(runGbAgentBulkRetryMock).not.toHaveBeenCalled();
	});

	it("maps forbidden requests to 403", async () => {
		requireDeveloperConfigAccessMock.mockRejectedValue(new Error("forbidden"));

		const response = await POST(postRequest({}));

		expect(response.status).toBe(403);
		expect(await response.json()).toEqual({ error: "forbidden" });
		expect(runGbAgentBulkRetryMock).not.toHaveBeenCalled();
	});

	it("returns 403 when the GB-Agent access gate denies the workspace", async () => {
		requireDeveloperConfigAccessMock.mockResolvedValue({
			userId: "user-1",
			workspaceId: "ws-1",
		});
		getGbAgentAccessDecisionMock.mockResolvedValue({
			allowed: false,
			reason: "workspace_disabled",
		});

		const response = await POST(postRequest({}));

		expect(response.status).toBe(403);
		expect(await response.json()).toEqual({
			error: "gb_agent_access_denied",
			reason: "workspace_disabled",
		});
		expect(runGbAgentBulkRetryMock).not.toHaveBeenCalled();
	});

	it("rejects an invalid payload with 400", async () => {
		requireDeveloperConfigAccessMock.mockResolvedValue({
			userId: "user-1",
			workspaceId: "ws-1",
		});
		getGbAgentAccessDecisionMock.mockResolvedValue(allowedDecision);

		const response = await POST(postRequest({ limit: 9999 }));

		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({ error: "invalid_payload" });
		expect(runGbAgentBulkRetryMock).not.toHaveBeenCalled();
	});

	it("returns 409 when the connector is not configured", async () => {
		requireDeveloperConfigAccessMock.mockResolvedValue({
			userId: "user-1",
			workspaceId: "ws-1",
		});
		getGbAgentAccessDecisionMock.mockResolvedValue(allowedDecision);
		getConfiguredGbAgentIntegrationMock.mockResolvedValue(null);

		const response = await POST(postRequest({}));

		expect(response.status).toBe(409);
		expect(await response.json()).toEqual({
			error: "gb_agent_connector_not_configured",
		});
		expect(runGbAgentBulkRetryMock).not.toHaveBeenCalled();
	});

	it("returns the counts JSON on the happy path (empty body is valid)", async () => {
		requireDeveloperConfigAccessMock.mockResolvedValue({
			userId: "user-1",
			workspaceId: "ws-1",
		});
		getGbAgentAccessDecisionMock.mockResolvedValue(allowedDecision);
		const counts = {
			redsRegenerated: 12,
			ambersAccepted: 34,
			blocked: { opted_out: 8, human_review: 2, other: 1 },
			skipped: 11,
		};
		runGbAgentBulkRetryMock.mockResolvedValue(counts);

		const response = await POST(postRequest());

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual(counts);
		expect(runGbAgentBulkRetryMock).toHaveBeenCalledTimes(1);
		const call = runGbAgentBulkRetryMock.mock.calls[0][0];
		expect(call.workspaceId).toBe("ws-1");
		expect(typeof call.regenerateRun).toBe("function");
	});

	it("wires regenerateRun to build a payload and enqueue with the retry-nonce dedupe key", async () => {
		requireDeveloperConfigAccessMock.mockResolvedValue({
			userId: "user-1",
			workspaceId: "ws-1",
		});
		getGbAgentAccessDecisionMock.mockResolvedValue(allowedDecision);
		getConversationByIdMock.mockResolvedValue({
			id: "conv-1",
			messages: [{ id: "in-1", direction: "inbound" }],
		});
		queueOutboxJobMock.mockResolvedValue({ id: "job-1" });

		let captured:
			| ((target: {
					runId: string;
					conversationId: string;
					inboundMessageId: string;
			  }) => Promise<{ enqueued: boolean; dedupeKey?: string }>)
			| undefined;
		runGbAgentBulkRetryMock.mockImplementation(async (input) => {
			captured = input.regenerateRun;
			const result = await input.regenerateRun({
				runId: "run-1",
				conversationId: "conv-1",
				inboundMessageId: "in-1",
			});
			return {
				redsRegenerated: result.enqueued ? 1 : 0,
				ambersAccepted: 0,
				blocked: { opted_out: 0, human_review: 0, other: 0 },
				skipped: result.enqueued ? 0 : 1,
			};
		});

		const response = await POST(postRequest({}));

		expect(response.status).toBe(200);
		expect(captured).toBeTypeOf("function");
		expect(buildRetryRegenerationDedupeKeyMock).toHaveBeenCalledWith(
			expect.objectContaining({
				workspaceId: "ws-1",
				conversationId: "conv-1",
				inboundMessageId: "in-1",
			}),
		);
		expect(queueOutboxJobMock).toHaveBeenCalledWith(
			expect.objectContaining({
				workspaceId: "ws-1",
				jobType: "connector.draft_run",
				dedupeKey: "connector-draft-run:retry:deadbeef",
			}),
		);
		expect(await response.json()).toMatchObject({ redsRegenerated: 1 });
	});

	it("regenerateRun reports no enqueue when the conversation is missing", async () => {
		requireDeveloperConfigAccessMock.mockResolvedValue({
			userId: "user-1",
			workspaceId: "ws-1",
		});
		getGbAgentAccessDecisionMock.mockResolvedValue(allowedDecision);
		getConversationByIdMock.mockResolvedValue(null);

		runGbAgentBulkRetryMock.mockImplementation(async (input) => {
			const result = await input.regenerateRun({
				runId: "run-1",
				conversationId: "missing",
				inboundMessageId: "in-1",
			});
			expect(result.enqueued).toBe(false);
			return {
				redsRegenerated: 0,
				ambersAccepted: 0,
				blocked: { opted_out: 0, human_review: 0, other: 0 },
				skipped: 1,
			};
		});

		const response = await POST(postRequest({}));

		expect(response.status).toBe(200);
		expect(queueOutboxJobMock).not.toHaveBeenCalled();
	});
});
