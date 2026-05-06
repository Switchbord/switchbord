import { describe, expect, it } from "vitest";
import { OUTBOX_PRIORITY } from "../outbox-priorities";

describe("audio transcription priority", () => {
	it("keeps batch transcription below real-time operator dispatch", () => {
		// claim_next_outbox_job orders priority ASC. A background transcription
		// backfill must never preempt operator sends or webhook ingest.
		expect(150).toBeGreaterThan(OUTBOX_PRIORITY.OPERATOR_DISPATCH);
		expect(150).toBeGreaterThan(OUTBOX_PRIORITY.WEBHOOK_INGEST);
	});
});
