import { describe, expect, test } from "vitest";
import { parseControlPlaneEnv, parseWorkerEnv } from "./env";

describe("env parser", () => {
	test("provides defaults and validates required values for control plane", () => {
		const env = parseControlPlaneEnv({
			NODE_ENV: "production",
			WEBHOOK_SIGNATURE_SECRET: "super-secret-value-123",
			CONTROL_PLANE_PORT: "5000",
		});

		expect(env.NODE_ENV).toBe("production");
		expect(env.CONTROL_PLANE_PORT).toBe(5000);
		expect(env.WEBHOOK_SIGNATURE_SECRET).toBe("super-secret-value-123");
	});

	test("fails when required value missing", () => {
		expect(() => parseControlPlaneEnv({})).toThrow();
	});

	test("worker parser uses poll interval and observability defaults", () => {
		const env = parseWorkerEnv({ NODE_ENV: "development" });
		expect(env.WORKER_OUTBOX_OBSERVABILITY_INTERVAL_MS).toBe(60_000);
		expect(env.WORKER_POLL_INTERVAL_MS).toBe(1000);
	});

	test("worker parser coerces outbox observability interval override", () => {
		const env = parseWorkerEnv({
			NODE_ENV: "production",
			WORKER_OUTBOX_OBSERVABILITY_INTERVAL_MS: "30000",
		});
		expect(env.WORKER_OUTBOX_OBSERVABILITY_INTERVAL_MS).toBe(30_000);
	});

	test("worker parser rejects non-positive observability intervals", () => {
		expect(() =>
			parseWorkerEnv({
				NODE_ENV: "production",
				WORKER_OUTBOX_OBSERVABILITY_INTERVAL_MS: "0",
			}),
		).toThrow();
	});
});
