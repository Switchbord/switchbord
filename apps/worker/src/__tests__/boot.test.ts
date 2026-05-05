/**
 * BORD-615 / BORD-617 (post-incident hardening): worker boot smoke test.
 *
 * The 2026-05-05 production outage was caused by `packages/database/src/adapters/audio-transcription.ts`
 * statically importing `@repo/storage` while `apps/worker/package.json` did not
 * declare `@repo/storage` as a workspace dependency. The worker crashed at
 * boot with `SyntaxError: The requested module '@repo/storage' does not
 * provide an export named 'downloadFile'` and 31 outbound operator messages
 * sat in `queued` for ~50 minutes before the bad commit was reverted.
 *
 * This test exists to make that class of regression impossible to merge. It
 * imports `@repo/database` end-to-end (the same module graph the running
 * worker loads) and asserts:
 *   1) the import does not throw,
 *   2) a representative public function (`executeOutboxJob`) is available.
 *
 * If a future change adds a top-level static import in `@repo/database` for a
 * package the worker doesn't depend on, this test fails locally and in CI
 * before reaching production.
 */
import { describe, expect, it } from "vitest";

describe("worker boot smoke test", () => {
	it("loads @repo/database without throwing (catches missing workspace deps)", async () => {
		const mod = await import("@repo/database");
		expect(typeof mod.executeOutboxJob).toBe("function");
		expect(typeof mod.createAdminClient).toBe("function");
		// Spot-check a handful of other widely-used exports so a partial
		// loader regression (e.g. one re-export silently dropping) shows up.
		expect(typeof mod.queueOutboxJob).toBe("function");
		expect(typeof mod.recordWebhookEvent).toBe("function");
	});
});
