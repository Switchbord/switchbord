import type { Message } from "@repo/domain";
import { describe, expect, it } from "vitest";
import {
	getFlowResponseEntries,
	getFlowResponseForMessage,
	shouldRenderFlowResponseBubble,
} from "./inbox-flow-response";

const baseMessage = (overrides: Partial<Message> = {}): Message => ({
	id: "msg-1",
	direction: "inbound",
	deliveryStatus: "delivered",
	authorLabel: "Customer",
	body: "Sent",
	createdAt: "2026-05-09T16:43:24Z",
	...overrides,
});

describe("inbox Flow response helpers", () => {
	it("uses only redacted Flow response metadata for inbox rendering", () => {
		const message = baseMessage({
			meta: {
				replyKind: "interactive_flow",
				flowResponseRedacted: { email: "[redacted]", party: "2 adulti" },
			},
		});

		expect(getFlowResponseForMessage(message)).toEqual({
			email: "[redacted]",
			party: "2 adulti",
		});
	});

	it("normalizes useful Flow fields into operator-readable entries", () => {
		const message = baseMessage({
			meta: {
				replyKind: "interactive_flow",
				flowResponseRedacted: {
					party: "2 adulti e 1 bimbo di 7 anni",
					dates: "12-19 luglio",
					destinations: ["Puglia", "Basilicata"],
					preferences: { meal_plan: "All inclusive", budget: "1000 euro" },
					flow_token: "hidden-token",
				},
			},
		});

		expect(getFlowResponseEntries(message)).toEqual([
			{
				key: "party",
				label: "In quanti siete? Età bambini/ragazzi?",
				value: "2 adulti e 1 bimbo di 7 anni",
			},
			{
				key: "dates",
				label: "Quando vorrebbe partire?",
				value: "12-19 luglio",
			},
			{
				key: "destinations",
				label: "Dove vorrebbe andare?",
				value: "Puglia, Basilicata",
			},
			{
				key: "preferences",
				label: "Preferenze importanti",
				value:
					"Che trattamento preferisce?: All inclusive · Budget indicativo: 1000 euro",
			},
		]);
		expect(shouldRenderFlowResponseBubble(message)).toBe(true);
	});

	it("does not render non-Flow messages", () => {
		expect(
			shouldRenderFlowResponseBubble(
				baseMessage({ meta: { replyKind: "template_button" } }),
			),
		).toBe(false);
	});
});
