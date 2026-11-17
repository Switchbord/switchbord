// BORD-1105: Vercel Cron invokes every scheduled path with GET and, when the
// project defines CRON_SECRET, `Authorization: Bearer <CRON_SECRET>`.
// sync-billing only exported POST (405 for the scheduler) and the middleware
// only accepted INTERNAL_API_KEY on /api/* (401 before the handler ran), so
// the 02:30 billing sync never ran. Pin the scheduler's request shape end to
// end: middleware gate + route handler.

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const createAdminClientMock = vi.hoisted(() => vi.fn());
const syncAllWorkspacesBillingMetricsMock = vi.hoisted(() => vi.fn());
const executeDailyRollupMock = vi.hoisted(() => vi.fn());
const checkTokenSpendSpikeMock = vi.hoisted(() => vi.fn());
const executeRetentionSweepMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/database", () => ({
	createAdminClient: createAdminClientMock,
	syncAllWorkspacesBillingMetrics: syncAllWorkspacesBillingMetricsMock,
	executeDailyRollup: executeDailyRollupMock,
	checkTokenSpendSpike: checkTokenSpendSpikeMock,
	executeRetentionSweep: executeRetentionSweepMock,
}));
vi.mock("@repo/observability/error", () => ({ captureException: vi.fn() }));

import * as dailyRollupRoute from "../app/api/internal/cron/daily-rollup/route";
import * as retentionSweepRoute from "../app/api/internal/cron/retention-sweep/route";
import * as spikeAlertRoute from "../app/api/internal/cron/spike-alert/route";
import * as syncBillingRoute from "../app/api/internal/cron/sync-billing/route";
import { middleware } from "../middleware";

const CRON_SECRET = "test-cron-secret";
const INTERNAL_KEY = "test-internal-key";

type RouteModule = {
	readonly GET?: (request: Request) => Promise<Response>;
	readonly POST?: (request: Request) => Promise<Response>;
};

const request = (
	path: string,
	options: { readonly method?: string; readonly bearer?: string | null } = {},
) => {
	const bearer = options.bearer === undefined ? CRON_SECRET : options.bearer;
	return new NextRequest(`https://api.switchbord.ai${path}`, {
		method: options.method ?? "GET",
		headers: {
			"user-agent": "vercel-cron/1.0",
			...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
		},
	});
};

const isPassthrough = (response: Response) =>
	response.status === 200 && response.headers.get("x-middleware-next") === "1";

beforeEach(() => {
	vi.stubEnv("INTERNAL_API_KEY", INTERNAL_KEY);
	vi.stubEnv("CRON_SECRET", CRON_SECRET);
	vi.stubEnv("NODE_ENV", "production");
	vi.stubEnv("VERCEL_ENV", "production");
	createAdminClientMock.mockReset().mockReturnValue({ admin: true });
	syncAllWorkspacesBillingMetricsMock
		.mockReset()
		.mockResolvedValue({ workspacesProcessed: 2, totalDaysIngested: 60 });
	executeDailyRollupMock
		.mockReset()
		.mockResolvedValue({ date: "2026-11-16", workspacesProcessed: 3 });
	checkTokenSpendSpikeMock.mockReset().mockResolvedValue({
		spikeDetected: false,
		currentSpend: 0.5,
		averageSpend: 0.4,
		factor: 1.25,
	});
	executeRetentionSweepMock.mockReset().mockResolvedValue({
		workspacesProcessed: 1,
		totalRowsDeleted: { messaging_events: 4, conversations: 1, audit_logs: 2 },
	});
});

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("middleware gate for Vercel Cron requests", () => {
	test("lets the CRON_SECRET bearer reach /api/internal/cron/*", async () => {
		const response = await middleware(
			request("/api/internal/cron/sync-billing"),
		);

		expect(isPassthrough(response)).toBe(true);
	});

	test("still accepts the internal API key on cron routes", async () => {
		const response = await middleware(
			request("/api/internal/cron/sync-billing", { bearer: INTERNAL_KEY }),
		);

		expect(isPassthrough(response)).toBe(true);
	});

	test.each([
		"/internal/conversations/conversation-1",
		"/api/internal/replay",
		"/api/internal/cronjobs",
	])("rejects the CRON_SECRET bearer outside the cron routes (%s)", async (path) => {
		const response = await middleware(request(path));

		expect(response.status).toBe(401);
	});

	test("rejects a wrong or missing bearer on cron routes", async () => {
		const wrong = await middleware(
			request("/api/internal/cron/sync-billing", { bearer: "wrong-secret" }),
		);
		const missing = await middleware(
			request("/api/internal/cron/sync-billing", { bearer: null }),
		);

		expect(wrong.status).toBe(401);
		expect(missing.status).toBe(401);
	});

	test("without CRON_SECRET configured, cron routes still need the internal key", async () => {
		vi.stubEnv("CRON_SECRET", "");

		const empty = await middleware(
			new NextRequest(
				"https://api.switchbord.ai/api/internal/cron/sync-billing",
				{
					headers: { authorization: "Bearer " },
				},
			),
		);
		const internal = await middleware(
			request("/api/internal/cron/sync-billing", { bearer: INTERNAL_KEY }),
		);

		expect(empty.status).toBe(401);
		expect(isPassthrough(internal)).toBe(true);
	});
});

describe("GET /api/internal/cron/sync-billing (Vercel Cron)", () => {
	const route = syncBillingRoute as RouteModule;

	test("exports GET, the method Vercel Cron sends", () => {
		expect(route.GET).toBeTypeOf("function");
	});

	test("runs the billing sync for the scheduler's request (200)", async () => {
		const response = await route.GET?.(
			request("/api/internal/cron/sync-billing"),
		);

		expect(response?.status).toBe(200);
		expect(await response?.json()).toEqual({
			success: true,
			workspacesProcessed: 2,
			totalDaysIngested: 60,
		});
		expect(syncAllWorkspacesBillingMetricsMock).toHaveBeenCalledWith(
			{ admin: true },
			{ sinceDays: 30 },
		);
	});

	test("rejects a wrong bearer without syncing (401)", async () => {
		const response = await route.GET?.(
			request("/api/internal/cron/sync-billing", { bearer: "wrong-secret" }),
		);

		expect(response?.status).toBe(401);
		expect(syncAllWorkspacesBillingMetricsMock).not.toHaveBeenCalled();
	});

	test("refuses to run in production without CRON_SECRET (503)", async () => {
		vi.stubEnv("CRON_SECRET", "");

		const response = await route.GET?.(
			request("/api/internal/cron/sync-billing"),
		);

		expect(response?.status).toBe(503);
		expect(syncAllWorkspacesBillingMetricsMock).not.toHaveBeenCalled();
	});

	test("keeps POST for manual triggers", async () => {
		const response = await route.POST?.(
			request("/api/internal/cron/sync-billing", { method: "POST" }),
		);

		expect(response?.status).toBe(200);
	});
});

// BORD-1105: daily-rollup, spike-alert and retention-sweep had handlers but
// no schedule, and only exported POST. They now answer the scheduler's GET.
describe.each([
	{
		name: "daily-rollup",
		route: dailyRollupRoute as RouteModule,
		job: executeDailyRollupMock,
		body: { success: true, date: "2026-11-16", workspacesProcessed: 3 },
	},
	{
		name: "spike-alert",
		route: spikeAlertRoute as RouteModule,
		job: checkTokenSpendSpikeMock,
		body: {
			success: true,
			spikeDetected: false,
			currentSpend: 0.5,
			averageSpend: 0.4,
			factor: 1.25,
		},
	},
])("GET /api/internal/cron/$name (Vercel Cron)", ({
	name,
	route,
	job,
	body,
}) => {
	const path = `/api/internal/cron/${name}`;

	test("runs the job for the scheduler's request (200)", async () => {
		const response = await route.GET?.(request(path));

		expect(response?.status).toBe(200);
		expect(await response?.json()).toEqual(body);
		expect(job).toHaveBeenCalledTimes(1);
	});

	test("rejects a wrong bearer without running (401)", async () => {
		const response = await route.GET?.(request(path, { bearer: "wrong" }));

		expect(response?.status).toBe(401);
		expect(job).not.toHaveBeenCalled();
	});

	test("refuses to run in production without CRON_SECRET (503)", async () => {
		vi.stubEnv("CRON_SECRET", "");

		const response = await route.GET?.(request(path));

		expect(response?.status).toBe(503);
		expect(job).not.toHaveBeenCalled();
	});

	test("keeps POST for manual triggers", async () => {
		const response = await route.POST?.(request(path, { method: "POST" }));

		expect(response?.status).toBe(200);
	});
});

describe("GET /api/internal/cron/retention-sweep (deletes data: off by default)", () => {
	const route = retentionSweepRoute as RouteModule;
	const path = "/api/internal/cron/retention-sweep";

	test("is a no-op unless RETENTION_SWEEP_ENABLED=true", async () => {
		for (const value of [undefined, "", "false", "1", "TRUE "]) {
			if (value === undefined) {
				vi.stubEnv("RETENTION_SWEEP_ENABLED", undefined as unknown as string);
			} else {
				vi.stubEnv("RETENTION_SWEEP_ENABLED", value);
			}
			const response = await route.GET?.(request(path));

			expect(response?.status).toBe(200);
			expect(await response?.json()).toEqual({
				success: true,
				skipped: true,
				reason: "retention_sweep_disabled",
			});
		}
		expect(executeRetentionSweepMock).not.toHaveBeenCalled();
	});

	test("runs the sweep when RETENTION_SWEEP_ENABLED=true", async () => {
		vi.stubEnv("RETENTION_SWEEP_ENABLED", "true");

		const response = await route.GET?.(request(path));

		expect(response?.status).toBe(200);
		expect(await response?.json()).toEqual({
			success: true,
			workspacesProcessed: 1,
			totalRowsDeleted: {
				messaging_events: 4,
				conversations: 1,
				audit_logs: 2,
			},
		});
		expect(executeRetentionSweepMock).toHaveBeenCalledTimes(1);
	});

	test("checks auth before the flag (401 on a wrong bearer)", async () => {
		const response = await route.GET?.(request(path, { bearer: "wrong" }));

		expect(response?.status).toBe(401);
	});
});
