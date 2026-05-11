import {
	createAdminClient,
	getResponderReviewMetricsInSupabase,
} from "@repo/database";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { requireOperationsAccess } from "@/lib/settings-auth";
import { GET } from "./route";

vi.mock("@repo/database", () => ({
	createAdminClient: vi.fn(),
	getResponderReviewMetricsInSupabase: vi.fn(),
}));

vi.mock("@/lib/settings-auth", () => ({
	requireOperationsAccess: vi.fn(),
}));

const requireOperationsAccessMock = vi.mocked(requireOperationsAccess);
const createAdminClientMock = vi.mocked(createAdminClient);
const getResponderReviewMetricsMock = vi.mocked(
	getResponderReviewMetricsInSupabase,
);

describe("GET /api/insights/responder", () => {
	beforeEach(() => {
		vi.resetAllMocks();
		requireOperationsAccessMock.mockResolvedValue({
			workspaceId: "ws-1",
			userId: "user-1",
			role: "admin",
		});
		createAdminClientMock.mockReturnValue({ from: vi.fn() } as never);
		getResponderReviewMetricsMock.mockResolvedValue({
			period: {
				sinceDays: 14,
				from: "2026-05-01T00:00:00.000Z",
				to: "2026-05-10T00:00:00.000Z",
			},
			summary: {
				totalRuns: 3,
				draftCount: 2,
				pending: 0,
				accepted: 1,
				rejected: 1,
				expired: 0,
				reviewed: 2,
				acceptanceRate: 0.5,
				handoffCount: 1,
				handoffRate: 1 / 3,
				lowConfidenceCount: 1,
				lowConfidenceRate: 1 / 3,
				avgConfidence: 0.73,
				avgLatencyMs: 1500,
				estimatedCostUsd: 0.0003,
			},
			rejectionReasons: [{ reason: "wrong_tone", count: 1 }],
			safety: {
				blockedBy: [{ reason: "consent_not_ok", count: 1 }],
				handoffReasons: [{ reason: "opt_out", count: 1 }],
			},
			byRoute: [],
			byIntent: [],
		} as never);
	});

	it("returns workspace-scoped responder metrics with clamped query params", async () => {
		const response = await GET(
			new Request(
				"http://localhost/api/insights/responder?sinceDays=14&lowConfidenceThreshold=0.4",
			),
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			summary: { totalRuns: 3, acceptanceRate: 0.5 },
		});
		expect(getResponderReviewMetricsMock).toHaveBeenCalledWith(
			expect.anything(),
			"ws-1",
			{ sinceDays: 14, lowConfidenceThreshold: 0.4 },
		);
	});

	it("returns 401 for unauthenticated callers", async () => {
		requireOperationsAccessMock.mockRejectedValue(new Error("unauthenticated"));

		const response = await GET(
			new Request("http://localhost/api/insights/responder"),
		);

		expect(response.status).toBe(401);
		expect(await response.json()).toEqual({ error: "unauthenticated" });
	});
});
