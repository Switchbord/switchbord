import { describe, expect, it } from "vitest";
import { DEFAULT_NODE_CONFIG, journeyNodeDataSchema } from "./journey-nodes";

describe("journey node contracts", () => {
	it("supports archiving a conversation after prior journey steps", () => {
		expect(DEFAULT_NODE_CONFIG.archive_conversation).toEqual({
			reason: "journey_completed",
		});
		expect(
			journeyNodeDataSchema.parse({
				type: "archive_conversation",
				label: "Archive after ack",
				config: { reason: "opted_out_ack_sent" },
			}),
		).toEqual({
			type: "archive_conversation",
			label: "Archive after ack",
			config: { reason: "opted_out_ack_sent" },
		});
	});
});
