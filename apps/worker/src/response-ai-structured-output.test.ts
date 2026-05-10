import { describe, expect, it } from "vitest";
import {
	coerceGenericAgentResultToResponderOutput,
	fallbackTextToResponderOutput,
} from "./response-ai-structured-output";

const validStructuredOutput = {
	version: "responder_output_v1",
	route: "draft_reply",
	intent: "generic_reply",
	confidence: 0.76,
	replyDraft: "Certo, preparo una proposta.",
	qualification: {
		status: "unknown",
		interestLevel: "medium",
		bookingStatus: "unknown",
		requestedFollowUp: true,
		reasons: ["customer asked for help"],
	},
	handoff: { required: false, reason: "none" },
	evidenceRefs: [{ type: "message", id: "message-1" }],
} as const;

describe("generic Response AI structured output", () => {
	it("accepts schema-valid responder output from an agent result object", () => {
		expect(
			coerceGenericAgentResultToResponderOutput({
				result: { responderOutput: validStructuredOutput },
				conversationId: "conversation-1",
				inboundMessageId: "message-1",
			}),
		).toEqual(validStructuredOutput);
	});

	it("parses schema-valid responder output from model JSON text", () => {
		expect(
			coerceGenericAgentResultToResponderOutput({
				result: { text: JSON.stringify(validStructuredOutput) },
				conversationId: "conversation-1",
				inboundMessageId: "message-1",
			}),
		).toMatchObject({
			route: "draft_reply",
			replyDraft: "Certo, preparo una proposta.",
		});
	});

	it("rejects unsafe routes instead of treating arbitrary text as a send instruction", () => {
		expect(() =>
			coerceGenericAgentResultToResponderOutput({
				result: {
					responderOutput: {
						...validStructuredOutput,
						route: "auto_send_whatsapp",
					},
				},
				conversationId: "conversation-1",
				inboundMessageId: "message-1",
			}),
		).toThrow("invalid generic responder structured output");
	});

	it("wraps legacy text as a schema-valid draft-only output", () => {
		const output = fallbackTextToResponderOutput({
			text: "Legacy draft text",
			conversationId: "conversation-1",
			inboundMessageId: "message-1",
			confidence: 0.42,
		});

		expect(output).toMatchObject({
			version: "responder_output_v1",
			route: "draft_reply",
			intent: "generic_reply",
			confidence: 0.42,
			replyDraft: "Legacy draft text",
			handoff: { required: false, reason: "none" },
		});
	});
});
