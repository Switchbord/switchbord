import {
	RESPONDER_OUTPUT_V1_VERSION,
	type ResponderOutputV1,
	responderOutputV1Schema,
} from "@repo/domain";

type AgentExecutionResult = Record<string, unknown>;

const defaultQualification = (
	reason: string,
): ResponderOutputV1["qualification"] => ({
	status: "unknown",
	interestLevel: "unknown",
	bookingStatus: "unknown",
	requestedFollowUp: false,
	reasons: [reason],
});

const defaultEvidenceRefs = (
	conversationId: string,
	inboundMessageId: string,
): ResponderOutputV1["evidenceRefs"] => [
	{ type: "conversation", id: conversationId },
	{ type: "message", id: inboundMessageId },
];

const parseJsonObject = (text: string): unknown => {
	try {
		return JSON.parse(text);
	} catch {
		const fenced = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/i)?.[1];
		if (fenced) return JSON.parse(fenced);
		const first = text.indexOf("{");
		const last = text.lastIndexOf("}");
		if (first >= 0 && last > first)
			return JSON.parse(text.slice(first, last + 1));
		throw new Error("response_ai_structured_output_not_json");
	}
};

export const coerceGenericAgentResultToResponderOutput = (input: {
	readonly result: AgentExecutionResult;
	readonly conversationId: string;
	readonly inboundMessageId: string;
}): ResponderOutputV1 => {
	const result = input.result;
	const structured = result.responderOutput ?? result.structuredOutput ?? null;
	const candidate =
		structured && typeof structured === "object"
			? structured
			: typeof result.text === "string"
				? parseJsonObject(result.text)
				: null;
	const parsed = responderOutputV1Schema.safeParse(candidate);
	if (!parsed.success) {
		throw new Error(
			`invalid generic responder structured output: ${parsed.error.issues
				.map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`)
				.join("; ")}`,
		);
	}
	return parsed.data;
};

export const fallbackTextToResponderOutput = (input: {
	readonly text: string;
	readonly conversationId: string;
	readonly inboundMessageId: string;
	readonly confidence?: number;
	readonly handoff?: boolean;
}): ResponderOutputV1 => {
	const text = input.text.trim();
	const handoffRequired = input.handoff === true;
	const route = handoffRequired ? "human_review" : "draft_reply";
	return {
		version: RESPONDER_OUTPUT_V1_VERSION,
		route,
		intent: handoffRequired ? "generic_handoff" : "generic_reply",
		confidence:
			typeof input.confidence === "number" && Number.isFinite(input.confidence)
				? Math.max(0, Math.min(1, input.confidence))
				: 0.5,
		replyDraft: text,
		qualification: defaultQualification("legacy_text_response"),
		handoff: handoffRequired
			? { required: true, reason: "needs_human" }
			: { required: false, reason: "none" },
		evidenceRefs: defaultEvidenceRefs(
			input.conversationId,
			input.inboundMessageId,
		),
	};
};
