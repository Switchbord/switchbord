import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { JourneyGraph } from "./journeys";
import { validateJourneyGraph } from "./journeys/validator";

type FuturaJourneyPlan = {
	routing: Record<string, { step1: string; nextState: string; tag?: string }>;
	mediaFallbacks: Record<string, string>;
	graph: JourneyGraph;
};

const plan = JSON.parse(
	readFileSync(
		join(
			process.cwd(),
			"../../planning/campaigns/futura-flow-followup-journey.json",
		),
		"utf8",
	),
) as FuturaJourneyPlan;

const expectedRoutes = {
	V1_YES_PROPOSALS: {
		step1:
			"Perfetto 😊 Per iniziare, in che periodo indicativo vorresti partire?",
		nextState: "WAITING_FOR_DATES",
	},
	V2_CHECK: {
		step1:
			"Volentieri. Mi scrivi il mese o la settimana in cui vorresti viaggiare?",
		nextState: "WAITING_FOR_DATES",
	},
	V3_SAME_RESORT: {
		step1:
			"Ottima scelta. Stesse date dell'ultima volta o hai già in mente un mese preciso?",
		nextState: "WAITING_FOR_DATES",
	},
	V4_SEND_SELECTION: {
		step1:
			"Con piacere 😊 Preferisci una meta che conosci già o ti va di scoprire un resort nuovo?",
		nextState: "WAITING_FOR_PREFERENCE",
	},
	V6_FAMILY_YES: {
		step1:
			"Perfetto 😊 Per iniziare, in che mese o periodo indicativo vorreste partire?",
		nextState: "WAITING_FOR_DATES",
		tag: "WA_FAMILY_LEAD",
	},
	V8_TAILORED: {
		step1:
			"Perfetto. Per poterti fare una selezione accurata, in che periodo vorresti partire?",
		nextState: "WAITING_FOR_DATES",
	},
	V8_CALL_ME: {
		step1:
			"Certo. Quale fascia oraria preferisci per una chiamata veloce: mattina, pranzo o pomeriggio?",
		nextState: "WAITING_FOR_CALL_TIME",
	},
	V10_SEND_IDEAS: {
		step1:
			"Certo 😊 Per mandarti le foto giuste, mi diresti solo in che periodo vorreste andare?",
		nextState: "WAITING_FOR_DATES",
	},
	V11_CHECK_BONUS: {
		step1:
			"Certo. Il bonus fedeltà si applica su diverse date. In che mese pensavi di viaggiare?",
		nextState: "WAITING_FOR_DATES",
	},
} as const;

const countQuestionMarks = (text: string) => (text.match(/\?/g) ?? []).length;

describe("Futura PRD v1.1 sequential follow-up state machine", () => {
	it("declares the required immediate Step 1 routing table", () => {
		expect(plan.routing).toEqual(expectedRoutes);
	});

	it("keeps every first outbound route message to one question", () => {
		for (const [route, config] of Object.entries(plan.routing)) {
			expect(countQuestionMarks(config.step1), route).toBeLessThanOrEqual(1);
		}
	});

	it("uses a valid journey graph with plain text sends and 24h wait sessions", () => {
		const result = validateJourneyGraph(plan.graph);
		if (!result.ok) {
			expect.fail(result.errors.map((error) => error.message).join("\n"));
		}
		expect(result).toMatchObject({ ok: true });

		const waitNodes = plan.graph.nodes.filter(
			(node) => node.data.type === "wait_for_reply",
		);
		expect(waitNodes.length).toBeGreaterThanOrEqual(3);
		for (const waitNode of waitNodes) {
			if (waitNode.data.type !== "wait_for_reply") continue;
			expect(waitNode.data.config.timeoutHours).toBe(24);
		}

		expect(
			plan.graph.nodes.some((node) => node.data.type === "send_text"),
		).toBe(true);
	});

	it("captures dates before asking party size and handles unexpected media while waiting for dates", () => {
		expect(plan.mediaFallbacks.WAITING_FOR_DATES).toBe(
			"Scusami, non riesco ancora ad ascoltare gli audio/aprire le immagini. Potresti scrivermi il periodo qui in chat? 🙏",
		);

		const saveDates = plan.graph.nodes.find((node) => node.id === "save_dates");
		expect(saveDates?.data).toMatchObject({
			type: "set_attribute",
			config: { key: "futura_temp_dates", value: "{{replyText}}" },
		});

		const savePartySize = plan.graph.nodes.find(
			(node) => node.id === "save_party_size",
		);
		expect(savePartySize?.data).toMatchObject({
			type: "set_attribute",
			config: { key: "futura_temp_party_size", value: "{{replyText}}" },
		});

		expect(plan.graph.edges).toContainEqual(
			expect.objectContaining({
				source: "save_dates",
				target: "ask_party_size",
			}),
		);
	});
});
