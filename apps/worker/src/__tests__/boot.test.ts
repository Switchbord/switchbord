/**
 * BORD-615 / BORD-617 (post-incident hardening): worker boot smoke test.
 *
 * The 2026-05-05 production outage was caused by `packages/database/src/adapters/audio-transcription.ts`
 * statically importing `@repo/storage`, while `packages/storage/package.json` was
 * missing `"type": "module"`. Node's ESM loader treated `@repo/storage` as a
 * CJS module without named exports, and the worker crashed at boot with
 * `SyntaxError: The requested module '@repo/storage' does not provide an
 * export named 'downloadFile'`. 31 outbound operator messages sat in
 * `queued` for ~50 minutes before the bad commit was reverted.
 *
 * This test exists to make that class of regression impossible to merge.
 *
 * **Important:** vitest's Vite resolver is more permissive than Node's ESM
 * loader, so a plain `await import("@repo/database")` inside vitest does NOT
 * exercise the same code path the production worker uses. We have to spawn
 * `tsx` in a subprocess (the same binary Railway runs via `pnpm start`) so
 * any ESM resolution bug surfaces.
 */
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

describe("worker boot smoke test", () => {
	it("loads @repo/database via tsx (the same loader Railway uses) without throwing", () => {
		// Spawn `tsx -e "import('@repo/database')..."` so we exercise Node's
		// real ESM resolver, not vitest's Vite-backed resolver. A failure here
		// — e.g. `does not provide an export named 'X'` — must fail the test.
		const result = spawnSync(
			"pnpm",
			[
				"exec",
				"tsx",
				"-e",
				`import("@repo/database").then((m) => {
					if (typeof m.executeOutboxJob !== "function") {
						console.error("missing executeOutboxJob");
						process.exit(2);
					}
					if (typeof m.queueOutboxJob !== "function") {
						console.error("missing queueOutboxJob");
						process.exit(2);
					}
					if (typeof m.recordWebhookEvent !== "function") {
						console.error("missing recordWebhookEvent");
						process.exit(2);
					}
					console.log("BOOT_OK");
				}).catch((err) => {
					console.error("BOOT_ERR", err.message);
					process.exit(1);
				});`,
			],
			{ encoding: "utf8", timeout: 30_000 },
		);

		const stdout = result.stdout ?? "";
		const stderr = result.stderr ?? "";

		// Helpful failure output — the original crash signature was very
		// specific so make sure this test surfaces it.
		if (result.status !== 0 || !stdout.includes("BOOT_OK")) {
			throw new Error(
				`Worker boot smoke test failed.\n--- stdout ---\n${stdout}\n--- stderr ---\n${stderr}`,
			);
		}

		expect(stdout).toContain("BOOT_OK");
	}, 45_000);
});
