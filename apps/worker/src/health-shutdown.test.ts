import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createWorkerHealth, startHealthServer } from "./health";
import { createGracefulShutdown } from "./shutdown";

const healthcheckScript = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"../healthcheck.mjs",
);

// Async spawn: the health server lives in this process, so a blocking
// spawnSync would stall it and time the check out.
const runHealthcheck = (port: number) =>
	new Promise<{ status: number | null }>((resolve) => {
		const child = spawn(process.execPath, [healthcheckScript], {
			env: { ...process.env, WORKER_HEALTH_PORT: String(port) },
			stdio: "ignore",
		});
		child.on("exit", (status) => resolve({ status }));
	});

const silentLogger = () => ({
	debug: vi.fn(),
	error: vi.fn(),
	info: vi.fn(),
	warn: vi.fn(),
});

describe("worker health", () => {
	const servers: Array<{ close: () => Promise<void> }> = [];
	afterEach(async () => {
		await Promise.all(servers.splice(0).map((server) => server.close()));
	});

	test("GET /healthz is 200 while loops tick and 503 once they go stale", async () => {
		let nowMs = 1_000_000;
		const health = createWorkerHealth({
			staleMs: 30_000,
			now: () => nowMs,
			inFlightJobs: () => 3,
		});
		const server = await startHealthServer({
			port: 0,
			host: "127.0.0.1",
			health,
			logger: silentLogger(),
		});
		servers.push(server);
		const url = `http://127.0.0.1:${server.port}/healthz`;

		const fresh = await fetch(url);
		expect(fresh.status).toBe(200);
		expect(await fresh.json()).toMatchObject({
			status: "ok",
			inFlightJobs: 3,
			staleAfterMs: 30_000,
		});

		nowMs += 30_001;
		const stale = await fetch(url);
		expect(stale.status).toBe(503);
		expect(await stale.json()).toMatchObject({ status: "stale" });

		health.tick();
		expect((await fetch(url)).status).toBe(200);

		nowMs += 60_000;
		health.setShuttingDown();
		const draining = await fetch(url);
		expect(draining.status).toBe(200);
		expect(await draining.json()).toMatchObject({ status: "draining" });

		expect((await fetch(`http://127.0.0.1:${server.port}/other`)).status).toBe(
			404,
		);
	});

	test("healthcheck.mjs exits 0 when healthy, 1 when stale or unreachable", async () => {
		let nowMs = 0;
		const health = createWorkerHealth({ staleMs: 1_000, now: () => nowMs });
		const server = await startHealthServer({
			port: 0,
			host: "127.0.0.1",
			health,
			logger: silentLogger(),
		});
		servers.push(server);

		expect((await runHealthcheck(server.port)).status).toBe(0);
		nowMs = 5_000;
		expect((await runHealthcheck(server.port)).status).toBe(1);
		await servers.splice(0)[0]?.close();
		expect((await runHealthcheck(server.port)).status).toBe(1);
	}, 20_000);

	test("a port already in use is logged, not fatal", async () => {
		const health = createWorkerHealth({ staleMs: 1_000 });
		const first = await startHealthServer({
			port: 0,
			host: "127.0.0.1",
			health,
			logger: silentLogger(),
		});
		servers.push(first);
		const logger = silentLogger();
		const second = await startHealthServer({
			port: first.port,
			host: "127.0.0.1",
			health,
			logger,
		});
		servers.push(second);
		expect(logger.error).toHaveBeenCalledWith(
			"Worker health server failed to start",
			expect.objectContaining({ port: first.port }),
		);
	});
});

describe("graceful shutdown", () => {
	const makeDeps = (
		drain: (graceMs: number) => Promise<{ drained: boolean; inFlight: number }>,
	) => {
		const order: string[] = [];
		const deps = {
			logger: silentLogger(),
			graceMs: 90_000,
			stopSchedulers: vi.fn(() => order.push("stopSchedulers")),
			drainWorker: vi.fn(async (graceMs: number) => {
				order.push(`drain:${graceMs}`);
				return drain(graceMs);
			}),
			beforeExit: vi.fn(async () => {
				order.push("beforeExit");
			}),
			exit: vi.fn((code: number) => {
				order.push(`exit:${code}`);
			}),
		};
		return { deps, order };
	};

	test("stops schedulers, drains in-flight jobs within the grace period, then exits 0", async () => {
		const { deps, order } = makeDeps(async () => ({
			drained: true,
			inFlight: 0,
		}));
		const shutdown = createGracefulShutdown(deps);

		await shutdown("SIGTERM");

		expect(order).toEqual([
			"stopSchedulers",
			"drain:90000",
			"beforeExit",
			"exit:0",
		]);
		expect(deps.logger.info).toHaveBeenCalledWith(
			"Worker drained; exiting",
			expect.objectContaining({ reason: "SIGTERM" }),
		);
	});

	test("is re-entrant: a second signal does not start a second drain", async () => {
		const { deps } = makeDeps(async () => ({ drained: true, inFlight: 0 }));
		const shutdown = createGracefulShutdown(deps);

		await Promise.all([shutdown("SIGTERM"), shutdown("SIGINT")]);

		expect(deps.drainWorker).toHaveBeenCalledTimes(1);
		expect(deps.exit).toHaveBeenCalledTimes(1);
	});

	test("leaves unfinished jobs for lease expiry and still exits when the grace period elapses", async () => {
		const { deps } = makeDeps(async () => ({ drained: false, inFlight: 2 }));
		const shutdown = createGracefulShutdown(deps);

		await shutdown("SIGTERM");

		expect(deps.logger.warn).toHaveBeenCalledWith(
			"Worker shutdown grace period elapsed; leaving in-flight jobs for lease expiry",
			expect.objectContaining({ inFlight: 2 }),
		);
		expect(deps.exit).toHaveBeenCalledWith(0);
	});

	test("exits with the requested code even when draining throws", async () => {
		const { deps } = makeDeps(async () => {
			throw new Error("boom");
		});
		const shutdown = createGracefulShutdown(deps);

		await shutdown("uncaughtException", 1);

		expect(deps.beforeExit).toHaveBeenCalled();
		expect(deps.exit).toHaveBeenCalledWith(1);
	});
});
