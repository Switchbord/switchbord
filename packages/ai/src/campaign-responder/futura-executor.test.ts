/**
 * BORD-565: Unit tests for the Futura campaign responder AI executor.
 *
 * All LLM calls are mocked — no real API calls are made.
 */

import {
	RESPONDER_OUTPUT_V1_VERSION,
	type FuturaClassifierResult,
	type ResponderOutputV1,
} from "@repo/domain";
import { generateObject, generateText } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	type FuturaResponderExecutorInput,
	runFuturaResponderExecutor,
} from "./futura-executor";
import type { CampaignResponderContextResult } from "@repo/database";

// ---------------------------------------------------------------------------
// Mock the AI SDK
// ---------------------------------------------------------------------------

vi.mock("ai", async (importOriginal) => {
	const actual = await importOriginal<typeof import("ai")>();
	return {
		...actual,
		generateObject: vi.fn(),
		generateText: vi.fn(),
	};
});

const mockGenerateObject = vi.mocked(generateObject);
const mockGenerateText = vi.mocked(generateText);

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const INBOUND_MESSAGE_ID = "msg-inbound-001";

const baseModel = {
	provider: "anthropic" as const,
	modelId: "claude-haiku-3-5",
	apiKey: "sk-test-key",
};

const baseContact = {
	id: "contact-001",
	name: "Marco Rossi",
	phoneE164: null, // not included in prompt
	waId: null,
	locale: "it",
	subscriberStatus: "active",
	consentState: "opted_in",
};

const baseConversation = {
	id: "conv-001",
	channelId: "channel-001",
	contactId: "contact-001",
	status: "open",
	queue: null,
	serviceWindowState: "open",
	serviceWindowClosesAt: null,
	needsHuman: false,
};

const baseCampaignContext: CampaignResponderContextResult = {
	kind: "campaign",
	workspaceId: "workspace-001",
	inbound: {
		id: INBOUND_MESSAGE_ID,
		providerMessageId: "wa-msg-001",
		conversationId: "conv-001",
		contactId: "contact-001",
		channelId: "channel-001",
		body: "Sì, idee",
		createdAt: "2025-01-01T10:00:00Z",
		messageType: "text",
		buttonId: null,
	},
	contact: baseContact,
	conversation: baseConversation,
	evidence: [{ type: "recent_campaign_outbound", messageId: "msg-out-001", campaignId: "campaign-001", windowHours: 72 }],
	serviceWindowOpen: true,
	needsHuman: false,
	consentOk: true,
	campaign: {
		id: "campaign-001",
		name: "Futura Summer 2025",
		status: "active",
		slug: "futura-summer-2025",
	},
	campaignRecipient: {
		id: "recipient-001",
		campaignId: "campaign-001",
		contactId: "contact-001",
		messageId: "msg-out-001",
		status: "delivered",
		deliveredAt: "2025-01-01T09:00:00Z",
		readAt: null,
	},
	outboundMessage: {
		id: "msg-out-001",
		providerMessageId: "wa-out-001",
		body: "Ciao! Hai idee per le vacanze estive? Scopri le offerte Futura Vacanze.",
		createdAt: "2025-01-01T09:00:00Z",
		sendMode: "campaign",
		status: "delivered",
		templateName: "futura_summer_promo",
	},
	template: {
		id: "template-001",
		name: "futura_summer_promo",
		prettyName: "Futura Summer Promo",
		locale: "it",
		status: "approved",
		preview: "Ciao {{1}}! Hai idee per le vacanze estive?",
	},
	campaignSlug: "futura-summer-2025",
	candidateCampaigns: [],
};

const siIdeeClassifierResult: FuturaClassifierResult = {
	resolved: false,
	route: "draft_reply",
	intent: "high_intent_ideas",
	confidence: 0.9,
	qualification: {
		status: "qualified",
		interestLevel: "high",
		bookingStatus: "unknown",
		requestedFollowUp: true,
		reasons: [],
	},
};

const validDraftReplyOutput: ResponderOutputV1 = {
	version: RESPONDER_OUTPUT_V1_VERSION,
	route: "draft_reply",
	intent: "high_intent_ideas",
	confidence: 0.9,
	replyDraft:
		"Ciao Marco! Che bello sentirsi! Dimmi, dove vorresti andare quest'estate? Hai già un'idea sulla destinazione, il periodo e quanti siete?",
	qualification: {
		status: "qualified",
		interestLevel: "high",
		bookingStatus: "unknown",
		requestedFollowUp: true,
		reasons: ["customer_expressed_interest"],
		destination: undefined,
		dateWindow: undefined,
	},
	handoff: {
		required: false,
		reason: "none",
	},
	evidenceRefs: [
		{
			type: "message",
			id: INBOUND_MESSAGE_ID,
		},
	],
};

const validHumanReviewOutput: ResponderOutputV1 = {
	version: RESPONDER_OUTPUT_V1_VERSION,
	route: "human_review",
	intent: "needs_human",
	confidence: 0.5,
	qualification: {
		status: "unknown",
		interestLevel: "unknown",
		bookingStatus: "unknown",
		requestedFollowUp: false,
		reasons: ["ambiguous_message"],
	},
	handoff: {
		required: true,
		reason: "needs_human",
	},
	evidenceRefs: [{ type: "message", id: INBOUND_MESSAGE_ID }],
};

const validOptOutOutput: ResponderOutputV1 = {
	version: RESPONDER_OUTPUT_V1_VERSION,
	route: "opt_out",
	intent: "opt_out_stop",
	confidence: 1.0,
	qualification: {
		status: "unqualified",
		interestLevel: "none",
		bookingStatus: "unknown",
		requestedFollowUp: false,
		reasons: ["customer_opted_out"],
	},
	handoff: {
		required: true,
		reason: "opt_out",
	},
	evidenceRefs: [{ type: "message", id: INBOUND_MESSAGE_ID }],
};

function makeInput(
	overrides: Partial<FuturaResponderExecutorInput> = {},
): FuturaResponderExecutorInput {
	return {
		campaignContext: baseCampaignContext,
		classifierResult: siIdeeClassifierResult,
		inboundText: "Sì, idee",
		inboundMessageId: INBOUND_MESSAGE_ID,
		model: baseModel,
		...overrides,
	};
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("runFuturaResponderExecutor", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	// Test 1: draft_reply golden case
	it("returns validated ResponderOutputV1 for a draft_reply golden case", async () => {
		mockGenerateObject.mockResolvedValueOnce({
			object: validDraftReplyOutput,
		} as Awaited<ReturnType<typeof generateObject>>);

		const result = await runFuturaResponderExecutor(makeInput());

		expect(mockGenerateObject).toHaveBeenCalledOnce();
		expect(result).toMatchObject({
			version: RESPONDER_OUTPUT_V1_VERSION,
			route: "draft_reply",
			intent: "high_intent_ideas",
		});
		expect((result as ResponderOutputV1).replyDraft).toBeTruthy();
	});

	// Test 2: human_review case
	it("returns human_review output when model returns human_review route", async () => {
		mockGenerateObject.mockResolvedValueOnce({
			object: validHumanReviewOutput,
		} as Awaited<ReturnType<typeof generateObject>>);

		const result = await runFuturaResponderExecutor(
			makeInput({
				inboundText: "Non so, forse, magari...",
				classifierResult: { resolved: false, intent: "unknown" },
			}),
		);

		expect(result).toMatchObject({
			version: RESPONDER_OUTPUT_V1_VERSION,
			route: "human_review",
		});
		expect((result as ResponderOutputV1).handoff.required).toBe(true);
	});

	// Test 3: opt_out case
	it("returns opt_out output when model returns opt_out route", async () => {
		mockGenerateObject.mockResolvedValueOnce({
			object: validOptOutOutput,
		} as Awaited<ReturnType<typeof generateObject>>);

		const result = await runFuturaResponderExecutor(
			makeInput({
				inboundText: "Stop, non contattarmi più",
				classifierResult: {
					resolved: false,
					intent: "opt_out_stop",
				},
			}),
		);

		expect(result).toMatchObject({
			version: RESPONDER_OUTPUT_V1_VERSION,
			route: "opt_out",
			intent: "opt_out_stop",
		});
		expect((result as ResponderOutputV1).handoff.reason).toBe("opt_out");
	});

	// Test 4: invalid model output → human_review fallback
	it("returns human_review fallback when model output is invalid/unparseable", async () => {
		// generateObject throws (e.g. schema validation error)
		mockGenerateObject.mockRejectedValueOnce(new Error("schema validation failed"));
		// generateText also fails (e.g. malformed JSON)
		mockGenerateText.mockResolvedValueOnce({
			text: "questo non è JSON valido!!!",
		} as Awaited<ReturnType<typeof generateText>>);

		const result = await runFuturaResponderExecutor(makeInput());

		// Should NOT throw — should return human_review fallback
		expect(result).toMatchObject({
			version: RESPONDER_OUTPUT_V1_VERSION,
			route: "human_review",
			confidence: 0,
			intent: "low_confidence",
		});
		expect((result as ResponderOutputV1).handoff.reason).toBe("low_confidence");
		expect((result as ResponderOutputV1).evidenceRefs[0]?.id).toBe(
			INBOUND_MESSAGE_ID,
		);
	});

	// Test 5: classifier resolved opt_out — short-circuit, no LLM call
	it("short-circuits to opt_out when classifier resolved=true, route=opt_out, confidence=1", async () => {
		const optOutClassifier: FuturaClassifierResult = {
			resolved: true,
			route: "opt_out",
			intent: "opt_out_button",
			confidence: 1.0,
		};

		const result = await runFuturaResponderExecutor(
			makeInput({
				inboundText: "",
				classifierResult: optOutClassifier,
			}),
		);

		// LLM should NOT be called
		expect(mockGenerateObject).not.toHaveBeenCalled();
		expect(mockGenerateText).not.toHaveBeenCalled();

		expect(result).toMatchObject({
			version: RESPONDER_OUTPUT_V1_VERSION,
			route: "opt_out",
			intent: "opt_out_button",
			confidence: 1.0,
		});
		expect((result as ResponderOutputV1).handoff.reason).toBe("opt_out");
	});

	// Test 6: prompt includes partialSignals when classifierResult.resolved=false
	it("includes partialSignals in the prompt when classifier is not resolved", async () => {
		const partialClassifier: FuturaClassifierResult = {
			resolved: false,
			intent: "free_text_inquiry",
			partialSignals: {
				extractedDestination: "Grecia",
				extractedDateWindow: "Luglio",
				extractedPartySize: 4,
			},
		};

		mockGenerateObject.mockResolvedValueOnce({
			object: validDraftReplyOutput,
		} as Awaited<ReturnType<typeof generateObject>>);

		await runFuturaResponderExecutor(
			makeInput({
				inboundText: "Ciao, pensavo alla Grecia in luglio per 4 persone",
				classifierResult: partialClassifier,
			}),
		);

		expect(mockGenerateObject).toHaveBeenCalledOnce();
		const callArgs = mockGenerateObject.mock.calls[0]?.[0] as {
			prompt: string;
			system: string;
		};
		expect(callArgs.prompt).toContain("Grecia");
		expect(callArgs.prompt).toContain("Luglio");
		expect(callArgs.prompt).toContain("4");
		expect(callArgs.prompt).toContain("italiano casuale da WhatsApp");
		expect(callArgs.prompt).toContain("non legnoso");
		expect(callArgs.prompt).toContain("Gentile cliente");
	});

	// Bonus: generateObject fallback to generateText + JSON parse
	it("falls back to generateText when generateObject fails, and parses JSON successfully", async () => {
		mockGenerateObject.mockRejectedValueOnce(new Error("generateObject not supported"));
		mockGenerateText.mockResolvedValueOnce({
			text: JSON.stringify(validHumanReviewOutput),
		} as Awaited<ReturnType<typeof generateText>>);

		const result = await runFuturaResponderExecutor(makeInput());

		expect(mockGenerateText).toHaveBeenCalledOnce();
		expect(result).toMatchObject({
			version: RESPONDER_OUTPUT_V1_VERSION,
			route: "human_review",
		});
	});

	// Bonus: handles JSON wrapped in markdown code fences
	it("extracts JSON from markdown code fences in generateText fallback", async () => {
		mockGenerateObject.mockRejectedValueOnce(new Error("not supported"));
		mockGenerateText.mockResolvedValueOnce({
			text: `Here is the JSON:\n\`\`\`json\n${JSON.stringify(validHumanReviewOutput)}\n\`\`\``,
		} as Awaited<ReturnType<typeof generateText>>);

		const result = await runFuturaResponderExecutor(makeInput());

		expect(result).toMatchObject({
			version: RESPONDER_OUTPUT_V1_VERSION,
			route: "human_review",
		});
	});
});
