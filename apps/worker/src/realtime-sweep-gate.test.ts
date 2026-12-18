// @vitest-environment node
/**
 * BORD-1102 (ADR RT §4.4): the worker's realtime relay sweep is flag-gated.
 *
 * Boots the real `index.ts` with every collaborator faked except
 * `@repo/database` (the real package, only `createAdminClient` swapped for a
 * fake client), so the real flag gate, interval resolver and sweep tick run.
 * Records every `setInterval` period. The modules `@repo/database` loads
 * lazily (`@repo/realtime/server`, `/v2`) and the package entries are mocked
 * by file with evaluation counters.
 *
 * Off: today's intervals only, and no `@repo/realtime` module is evaluated.
 * On: exactly one more interval, ≥ 30 s. The off cases run first, before any
 * realtime module was evaluated (the module registry caches factories).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
	intervals: [] as number[],
	realtimeModules: [] as string[],
	sweeps: 0,
}));

vi.mock("../../../packages/realtime/server", () => {
	calls.realtimeModules.push("@repo/realtime/server");
	return {
		runRealtimeRelaySweep: async () => {
			calls.sweeps += 1;
			return {
				ok: true,
				pending: 0,
				published: 0,
				idle: 0,
				busy: 0,
				errors: 0,
				changes: 0,
				skipped: 0,
			};
		},
	};
});
vi.mock("../../../packages/realtime/v2", () => {
	calls.realtimeModules.push("@repo/realtime/v2");
	return {};
});
vi.mock("../../../packages/realtime/src/index", () => {
	calls.realtimeModules.push("@repo/realtime");
	return {};
});
vi.mock("../../../packages/realtime/src/server/index", () => {
	calls.realtimeModules.push("realtime/src/server");
	return {};
});
vi.mock("../../../packages/realtime/src/v2/index", () => {
	calls.realtimeModules.push("realtime/src/v2");
	return {};
});

vi.mock("@repo/database", async (importOriginal) => ({
	...(await importOriginal<typeof import("@repo/database")>()),
	createAdminClient: () => ({
		rpc: async () => ({ data: 0, error: null }),
	}),
}));
vi.mock("./load-env", () => ({}));
vi.mock("./sentry", () => ({
	initWorkerSentry: () => {},
	Sentry: { flush: async () => true, captureException: () => {} },
}));
vi.mock("@repo/observability", () => ({
	createLogger: () => ({
		info: () => {},
		warn: () => {},
		error: () => {},
		debug: () => {},
	}),
}));
vi.mock("./health", () => ({
	createWorkerHealth: () => ({ tick: () => {}, setShuttingDown: () => {} }),
	startHealthServer: async () => ({ close: async () => {} }),
}));
vi.mock("./jobs/auto-archive-sweep", () => ({
	runAutoArchiveSweep: async () => {},
}));
vi.mock("./jobs/stale-lease-sweep", () => ({
	runStaleOutboxLeaseSweep: async () => {},
}));
vi.mock("./processors/campaign-scheduler", () => ({
	processScheduledCampaigns: async () => {},
}));
vi.mock("./shutdown", () => ({
	createGracefulShutdown: () => async () => {},
}));
vi.mock("./worker", () => ({
	startWorker: () => ({
		inFlightCount: () => 0,
		stop: () => {},
		shutdown: async () => ({ drained: true, inFlight: 0 }),
	}),
}));
vi.mock("./worker-config", () => ({
	parseWorkerRuntimeConfig: () => ({
		healthStaleMs: 1,
		healthPort: 0,
		leaseSweepIntervalMs: 120_000,
		shutdownGraceMs: 1,
	}),
}));

/** Campaign scheduler, auto-archive sweep, outbox lease sweep (faked config). */
// Campaign scheduler, auto-archive, outbox lease sweep, reply triage sweep.
const TODAY = [60_000, 900_000, 120_000, 5_000];
const REALTIME_ENV = [
	"REALTIME_BACKEND",
	"REALTIME_SWEEP_INTERVAL_MS",
] as const;

/** Boots a fresh copy of index.ts under `env`; returns the interval periods. */
const boot = async (
	env: Partial<Record<(typeof REALTIME_ENV)[number], string>>,
): Promise<number[]> => {
	const saved = REALTIME_ENV.map((key) => [key, process.env[key]] as const);
	for (const key of REALTIME_ENV) {
		const value = env[key];
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	vi.resetModules();
	calls.intervals = [];
	const intervalSpy = vi.spyOn(globalThis, "setInterval").mockImplementation(((
		_task: () => void,
		ms?: number,
	) => {
		calls.intervals.push(Number(ms));
		return 0 as unknown as ReturnType<typeof setInterval>;
	}) as typeof setInterval);
	const onSpy = vi
		.spyOn(process, "on")
		.mockImplementation((() => process) as typeof process.on);
	try {
		await import("./index");
		// Let the immediate first runs of every() settle.
		await new Promise((resolve) => setTimeout(resolve, 20));
		return [...calls.intervals];
	} finally {
		intervalSpy.mockRestore();
		onSpy.mockRestore();
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
};

describe("worker realtime relay sweep gate (index.ts)", () => {
	it("REALTIME_BACKEND unset (or supabase / unknown): no new interval, no @repo/realtime module evaluated", async () => {
		expect(await boot({})).toEqual(TODAY);
		expect(await boot({ REALTIME_BACKEND: "" })).toEqual(TODAY);
		expect(await boot({ REALTIME_BACKEND: "supabase" })).toEqual(TODAY);
		expect(
			await boot({
				REALTIME_BACKEND: "appsync-v2",
				REALTIME_SWEEP_INTERVAL_MS: "1000",
			}),
		).toEqual(TODAY);
		expect(calls.realtimeModules).toEqual([]);
		expect(calls.sweeps).toBe(0);
	}, 60_000);

	it("REALTIME_BACKEND=both: exactly one more interval, at ≥ 30 s (clamped), running the sweep", async () => {
		const on = await boot({ REALTIME_BACKEND: "both" });
		expect(on.slice(0, TODAY.length)).toEqual(TODAY);
		expect(on).toHaveLength(TODAY.length + 1);
		expect(on[TODAY.length]).toBeGreaterThanOrEqual(30_000);
		expect(on[TODAY.length]).toBe(30_000);
		// Positive control for the off case: the counters do see the lazy import.
		await vi.waitFor(() => expect(calls.sweeps).toBe(1));
		expect(calls.realtimeModules).toContain("@repo/realtime/server");
		const clamped = await boot({
			REALTIME_BACKEND: "both",
			REALTIME_SWEEP_INTERVAL_MS: "1000",
		});
		expect(clamped).toEqual([...TODAY, 30_000]);
		const slower = await boot({
			REALTIME_BACKEND: "appsync",
			REALTIME_SWEEP_INTERVAL_MS: "45000",
		});
		expect(slower).toEqual([...TODAY, 45_000]);
	}, 60_000);

	it("index.ts never names a realtime module: the relay is reached only through @repo/database", () => {
		const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
		expect(source).not.toMatch(/["']@repo\/realtime(?:\/[^"']*)?["']/);
		expect(source).not.toMatch(/packages\/realtime/);
		expect(source).not.toMatch(/realtime-relay["']/);
	});
});
