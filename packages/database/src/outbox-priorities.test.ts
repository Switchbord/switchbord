import { describe, expect, it } from "vitest";
import { OUTBOX_PRIORITY } from "./outbox-priorities";

describe("OUTBOX_PRIORITY", () => {
	it("treats operator-typed dispatch as a real-time tier (same as webhook ingest)", () => {
		// BORD-616: operator messages must NOT be deprioritised below incoming
		// webhook events. Equal priority + scheduled_at FIFO ensures fair
		// interleaving so a webhook backlog can never starve outbound replies.
		expect(OUTBOX_PRIORITY.OPERATOR_DISPATCH).toBe(
			OUTBOX_PRIORITY.WEBHOOK_INGEST,
		);
		expect(OUTBOX_PRIORITY.WEBHOOK_REPLAY).toBe(OUTBOX_PRIORITY.WEBHOOK_INGEST);
	});

	it("keeps template/campaign sends behind real-time traffic", () => {
		// Campaign blasts must not preempt a single operator's reply.
		expect(OUTBOX_PRIORITY.TEMPLATE_DISPATCH).toBeGreaterThan(
			OUTBOX_PRIORITY.OPERATOR_DISPATCH,
		);
	});

	it("uses the convention lower=higher priority (matches claim_next_outbox_job)", () => {
		// `claim_next_outbox_job` orders by `priority ASC, scheduled_at ASC`.
		// Sanity-check that the constants are integers in the documented range.
		for (const value of Object.values(OUTBOX_PRIORITY)) {
			expect(Number.isInteger(value)).toBe(true);
			expect(value).toBeGreaterThan(0);
			expect(value).toBeLessThan(1000);
		}
	});
});
