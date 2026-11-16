/**
 * BORD-1089 container health (WRK-12): GET /healthz on WORKER_HEALTH_PORT.
 *
 * Liveness of the outbox loop: healthy while some dispatch loop completed a
 * claim round-trip (job or empty claim) or a running job's lease heartbeat
 * succeeded within WORKER_HEALTH_STALE_MS. A wedged process, or one that cannot
 * claim at all (database unreachable, lease migration not applied), stops
 * ticking and reports 503 so ECS replaces the task. While draining after
 * SIGTERM it reports 200 "draining". The check command is ../healthcheck.mjs.
 */
import { createServer, type Server } from "node:http";
import type { Logger } from "@repo/observability";

export type WorkerHealthSnapshot = {
	readonly status: "ok" | "stale" | "draining";
	readonly healthy: boolean;
	readonly lastTickAt: string;
	readonly lastTickAgeMs: number;
	readonly staleAfterMs: number;
	readonly inFlightJobs: number;
};

export type WorkerHealth = {
	readonly tick: () => void;
	readonly setShuttingDown: () => void;
	readonly snapshot: () => WorkerHealthSnapshot;
};

export const createWorkerHealth = (input: {
	readonly staleMs: number;
	readonly now?: () => number;
	readonly inFlightJobs?: () => number;
}): WorkerHealth => {
	const now = input.now ?? Date.now;
	// Startup counts as a tick so the first stale window starts at boot.
	let lastTickMs = now();
	let shuttingDown = false;
	return {
		tick: () => {
			lastTickMs = now();
		},
		setShuttingDown: () => {
			shuttingDown = true;
		},
		snapshot: () => {
			const ageMs = Math.max(0, now() - lastTickMs);
			const stale = ageMs > input.staleMs;
			const status = shuttingDown ? "draining" : stale ? "stale" : "ok";
			return {
				status,
				healthy: status !== "stale",
				lastTickAt: new Date(lastTickMs).toISOString(),
				lastTickAgeMs: ageMs,
				staleAfterMs: input.staleMs,
				inFlightJobs: input.inFlightJobs?.() ?? 0,
			};
		},
	};
};

export type HealthServerHandle = {
	readonly port: number;
	readonly close: () => Promise<void>;
};

/**
 * Starts the health endpoint. A bind failure (e.g. port in use during local
 * development) is logged and leaves the worker running without the endpoint.
 */
export const startHealthServer = (input: {
	readonly port: number;
	readonly host?: string;
	readonly health: WorkerHealth;
	readonly logger: Pick<Logger, "info" | "error">;
}): Promise<HealthServerHandle> =>
	new Promise((resolve) => {
		const server: Server = createServer((request, response) => {
			const path = (request.url ?? "/").split("?")[0];
			if (request.method !== "GET" || path !== "/healthz") {
				response.writeHead(404, { "content-type": "application/json" });
				response.end('{"status":"not_found"}');
				return;
			}
			const snapshot = input.health.snapshot();
			response.writeHead(snapshot.healthy ? 200 : 503, {
				"cache-control": "no-store",
				"content-type": "application/json",
			});
			response.end(JSON.stringify(snapshot));
		});
		const close = () =>
			new Promise<void>((done) => {
				if (!server.listening) {
					done();
					return;
				}
				server.close(() => done());
				server.closeAllConnections?.();
			});
		server.once("error", (error) => {
			input.logger.error("Worker health server failed to start", {
				err: error,
				port: input.port,
			});
			resolve({ port: input.port, close });
		});
		server.listen(input.port, input.host ?? "0.0.0.0", () => {
			const address = server.address();
			const port =
				typeof address === "object" && address ? address.port : input.port;
			// The endpoint must never keep a draining process alive.
			server.unref();
			input.logger.info("Worker health server listening", {
				port,
				path: "/healthz",
			});
			resolve({ port, close });
		});
	});
