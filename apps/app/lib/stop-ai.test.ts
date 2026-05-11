import { describe, expect, it } from "vitest";
import { formatStopAiResult } from "./stop-ai";

describe("formatStopAiResult", () => {
	it("summarizes the kill-switch result for operators", () => {
		expect(
			formatStopAiResult({
				ok: true,
				activeJobsCancelled: 2,
				pendingDraftsRejected: 1,
				conversationsMarkedNeedsHuman: 3,
			}),
		).toBe(
			"AI stopped. Cancelled 2 automation jobs, rejected 1 pending drafts, and marked 3 conversations for human review.",
		);
	});
});
