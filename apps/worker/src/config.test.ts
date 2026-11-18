import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import workerPackage from "../package.json" with { type: "json" };

const workerRoot = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"..",
);
const repoRoot = path.resolve(workerRoot, "../..");
const read = (file: string) => readFileSync(path.join(repoRoot, file), "utf8");

describe("worker production runtime config", () => {
	test("starts the index entrypoint with node itself as the process (no tsx CLI wrapper)", () => {
		expect(workerPackage.scripts.start).toBe("node --import tsx src/index.ts");
		expect(workerPackage.scripts.dev).toBe("tsx watch src/index.ts");
		expect(workerPackage.scripts.healthcheck).toBe("node healthcheck.mjs");
		expect(
			readFileSync(path.join(workerRoot, "tsup.config.ts"), "utf8"),
		).toContain('entry: ["src/index.ts"]');
		expect(
			readFileSync(path.join(workerRoot, "src/worker.ts"), "utf8"),
		).not.toContain("import.meta.main");
	});

	test("the Supabase Realtime wakeup is gone (BORD-1089, BORD-835)", () => {
		const index = read("apps/worker/src/index.ts");
		expect(index).not.toMatch(
			/realtime-job-listener|realtime-wakeup-scheduler/,
		);
		expect(index).not.toContain("postgres_changes");
		expect(index).toContain("createGracefulShutdown");
		expect(index).toContain("startHealthServer");
	});

	test("Dockerfile.worker builds a production image with a health check and node as the main process", () => {
		const dockerfile = read("Dockerfile.worker");
		expect(dockerfile).toMatch(/^FROM node:22-/m);
		expect(dockerfile).toContain("--frozen-lockfile");
		expect(dockerfile).toContain("NODE_ENV=production");
		expect(dockerfile).toMatch(/^USER node$/m);
		expect(dockerfile).toContain(
			'HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 CMD ["node", "/app/apps/worker/healthcheck.mjs"]',
		);
		expect(dockerfile).toContain(
			'CMD ["node", "--import", "tsx", "src/index.ts"]',
		);
		// Every workspace package the worker imports (directly or through
		// @repo/database) must have its manifest copied before install.
		for (const manifest of [
			"apps/worker/package.json",
			"packages/ai/package.json",
			"packages/database/package.json",
			"packages/domain/package.json",
			"packages/email/package.json",
			"packages/observability/package.json",
			"packages/queue/package.json",
			"packages/storage/package.json",
			"packages/typescript-config/package.json",
			"packages/whatsapp/package.json",
		]) {
			expect(dockerfile).toContain(`COPY ${manifest} ${manifest}`);
		}
	});
});
