import {
	createAdminClient,
	getGbAgentInsightsFromSupabase,
} from "@repo/database";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { requireOperationsAccess } from "@/lib/settings-auth";
import { GET } from "./route";

vi.mock("@repo/database", () => ({
	createAdminClient: vi.fn(),
	getGbAgentInsightsFromSupabase: vi.fn(),
}));

vi.mock("@/lib/settings-auth", () => ({
	requireOperationsAccess: vi.fn(),
}));

const requireOperationsAccessMock = vi.mocked(requireOperationsAccess);
const createAdminClientMock = vi.mocked(createAdminClient);
const getGbAgentInsightsMock = vi.mocked(getGbAgentInsightsFromSupabase);

describe("GET /api/insights/gb-agent", () => {
	beforeEach(() => {
		vi.resetAllMocks();
		requireOperationsAccessMock.mockResolvedValue({
			workspaceId: "ws-1",
			userId: "user-1",
			role: "admin",
		});
		createAdminClientMock.mockReturnValue({ from: vi.fn() } as never);
		getGbAgentInsightsMock.mockResolvedValue({
			period: {
				sinceDays: 14,
				from: "2026-05-01T00:00:00.000Z",
				to: "2026-05-15T00:00:00.000Z",
			},
			summary: {
				requests: 5,
				completions: 3,
				timeouts: 1,
				failures: 1,
				completionRate: 0.6,
				timeoutRate: 0.2,
				failureRate: 0.2,
			},
			outcomes: {
				sentUnmodified: 1,
				sentModified: 2,
				rejected: 0,
				abandoned: 0,
				timeout: 1,
				failed: 1,
				modificationRate: 2 / 3,
				rejectionRate: 0,
			},
			editDistance: { buckets: [], avgRatio: 0.1, editedCount: 2 },
			timeToSendMs: { p50: 1000, p90: 2000, p99: 2000, avg: 1500, count: 3 },
			byOperator: [],
			byMode: [],
			byWorkspace: [],
		} as never);
	});

	it("returns workspace-scoped GB-Agent metrics with clamped query params", async () => {
		const response = await GET(
			new Request("http://localhost/api/insights/gb-agent?sinceDays=14"),
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			summary: { requests: 5, completions: 3 },
		});
		expect(getGbAgentInsightsMock).toHaveBeenCalledWith(
			expect.anything(),
			"ws-1",
			{ sinceDays: 14, fromIso: undefined, toIso: undefined },
		);
	});

	it("returns 401 for unauthenticated callers", async () => {
		requireOperationsAccessMock.mockRejectedValue(new Error("unauthenticated"));

		const response = await GET(
			new Request("http://localhost/api/insights/gb-agent"),
		);

		expect(response.status).toBe(401);
		expect(await response.json()).toEqual({ error: "unauthenticated" });
	});

	it("returns 403 for callers without operations access", async () => {
		requireOperationsAccessMock.mockRejectedValue(new Error("forbidden"));

		const response = await GET(
			new Request("http://localhost/api/insights/gb-agent"),
		);

		expect(response.status).toBe(403);
		expect(await response.json()).toEqual({ error: "forbidden" });
	});
});
