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

	test("worker parser uses poll interval default", () => {
		const env = parseWorkerEnv({ NODE_ENV: "development" });
		expect(env.WORKER_POLL_INTERVAL_MS).toBe(5000);
	});
});
