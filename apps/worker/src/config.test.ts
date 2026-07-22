import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import workerPackage from "../package.json" with { type: "json" };

const workerRoot = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"..",
);

describe("worker production runtime config", () => {
	test("starts the index entrypoint so realtime wakeups and schedulers are active", () => {
		expect(workerPackage.scripts.start).toBe("tsx src/index.ts");
		expect(workerPackage.scripts.dev).toBe("tsx watch src/index.ts");
		expect(
			readFileSync(path.join(workerRoot, "tsup.config.ts"), "utf8"),
		).toContain('entry: ["src/index.ts"]');
		expect(
			readFileSync(path.join(workerRoot, "src/worker.ts"), "utf8"),
		).not.toContain("import.meta.main");
		expect(
			readFileSync(path.join(workerRoot, "src/index.ts"), "utf8"),
		).toContain("{ onlyRealtimeJobs: true }");
	});
});
