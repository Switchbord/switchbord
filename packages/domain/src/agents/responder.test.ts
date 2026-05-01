import { describe, expect, it } from "vitest";
import { RESPONDER_DRAFT_ROUTES, responderOutputV1Schema } from "./responder";

const validResponderOutput = {
	version: "responder_output_v1",
	route: "draft_reply",
	intent: "interested_booking",
	confidence: 0.82,
	replyDraft:
		"Grazie per il messaggio! Ho preparato alcune proposte e un operatore le controllerà prima dell'invio.",
	qualification: {
		status: "qualified",
		interestLevel: "high",
		bookingStatus: "not_booked",
		requestedFollowUp: true,
		reasons: ["Il contatto chiede proposte per le vacanze"],
	},
	handoff: {
		required: false,
		reason: "none",
		note: "Draft ready for operator review.",
	},
	evidenceRefs: [
		{
			type: "message",
			id: "msg-inbound-1",
			quote: "Vorrei ricevere qualche proposta",
		},
		{
			type: "campaign",
			id: "campaign-futura-1",
		},
	],
} as const;

describe("responderOutputV1Schema", () => {
	it("accepts valid draft-only structured responder output", () => {
		expect(responderOutputV1Schema.parse(validResponderOutput)).toEqual(
			validResponderOutput,
		);
		expect(RESPONDER_DRAFT_ROUTES).toContain(validResponderOutput.route);
	});

	it("rejects confidence outside the inclusive 0..1 range", () => {
		expect(
			responderOutputV1Schema.safeParse({
				...validResponderOutput,
				confidence: 1.01,
			}).success,
		).toBe(false);

		expect(
			responderOutputV1Schema.safeParse({
				...validResponderOutput,
				confidence: -0.01,
			}).success,
		).toBe(false);
	});

	it("requires a non-empty reply draft when the route creates an operator draft", () => {
		const { replyDraft: _replyDraft, ...withoutDraft } = validResponderOutput;

		expect(responderOutputV1Schema.safeParse(withoutDraft).success).toBe(false);
		expect(
			responderOutputV1Schema.safeParse({
				...validResponderOutput,
				replyDraft: "",
			}).success,
		).toBe(false);
	});

	it("rejects unsafe unknown routes instead of accepting arbitrary model actions", () => {
		expect(
			responderOutputV1Schema.safeParse({
				...validResponderOutput,
				route: "auto_send_whatsapp",
			}).success,
		).toBe(false);
	});

	it("rejects malformed qualification fields", () => {
		expect(
			responderOutputV1Schema.safeParse({
				...validResponderOutput,
				qualification: {
					...validResponderOutput.qualification,
					interestLevel: "very_hot",
				},
			}).success,
		).toBe(false);

		expect(
			responderOutputV1Schema.safeParse({
				...validResponderOutput,
				qualification: {
					...validResponderOutput.qualification,
					requestedFollowUp: "yes",
				},
			}).success,
		).toBe(false);
	});

	it("rejects unknown keys at every contract level", () => {
		expect(
			responderOutputV1Schema.safeParse({
				...validResponderOutput,
				sendNow: true,
			}).success,
		).toBe(false);

		expect(
			responderOutputV1Schema.safeParse({
				...validResponderOutput,
				qualification: {
					...validResponderOutput.qualification,
					autoSendEligible: true,
				},
			}).success,
		).toBe(false);
	});
});
