import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	validateWhatsappFlowJson,
	type WhatsappFlowJson,
	whatsappFlowJsonSchema,
} from "./whatsapp-flows";

const validFlow = (): WhatsappFlowJson => ({
	version: "5.0",
	screens: [
		{
			id: "QUOTE_INTEREST",
			title: "Richiesta proposta",
			terminal: true,
			success: true,
			data: {},
			layout: {
				type: "SingleColumnLayout",
				children: [
					{ type: "TextHeading", text: "Prepariamo una proposta Futura" },
					{
						type: "Footer",
						label: "Invia",
						"on-click-action": {
							name: "complete",
							payload: { interest: `\${form.interest}` },
						},
					},
				],
			},
		},
	],
});

const codesFor = (flow: unknown) =>
	validateWhatsappFlowJson(flow).map((issue) => issue.code);

describe("whatsappFlowJsonSchema", () => {
	it("parses a minimal valid Flow JSON", () => {
		expect(whatsappFlowJsonSchema.parse(validFlow()).version).toBe("5.0");
	});
});

describe("validateWhatsappFlowJson", () => {
	it("accepts the Futura starter Flow JSON", () => {
		const flow = JSON.parse(
			readFileSync(
				join(
					process.cwd(),
					"../../planning/flows/futura_quote_interest.flow.json",
				),
				"utf8",
			),
		) as unknown;

		expect(validateWhatsappFlowJson(flow)).toEqual([]);
	});

	it("rejects reserved SUCCESS screen IDs", () => {
		const flow = validFlow();
		flow.screens[0].id = "SUCCESS";

		expect(codesFor(flow)).toContain("reserved_screen_id");
	});

	it("rejects duplicate screen IDs", () => {
		const flow = validFlow();
		flow.screens.push({ ...flow.screens[0], title: "Duplicate" });

		expect(codesFor(flow)).toContain("duplicate_screen_id");
	});

	it("rejects flows without a terminal screen", () => {
		const flow = validFlow();
		flow.screens[0] = { ...flow.screens[0], terminal: false, success: false };

		expect(codesFor(flow)).toContain("missing_terminal_screen");
	});

	it("rejects invalid routing targets", () => {
		const flow = validFlow();
		flow.routing_model = { QUOTE_INTEREST: ["MISSING_SCREEN"] };

		expect(codesFor(flow)).toContain("invalid_routing_target");
	});

	it("rejects self-routes", () => {
		const flow = validFlow();
		flow.routing_model = { QUOTE_INTEREST: ["QUOTE_INTEREST"] };

		expect(codesFor(flow)).toContain("self_route");
	});

	it("rejects non-terminal screens that cannot reach a terminal screen", () => {
		const flow: WhatsappFlowJson = {
			version: "5.0",
			routing_model: { START: [] },
			screens: [
				{
					id: "START",
					layout: {
						type: "SingleColumnLayout",
						children: [{ type: "TextBody", text: "Start" }],
					},
				},
				validFlow().screens[0],
			],
		};

		expect(codesFor(flow)).toContain("non_terminal_without_terminal_path");
	});

	it("rejects terminal screens missing a complete Footer", () => {
		const flow = validFlow();
		flow.screens[0].layout.children = [{ type: "TextBody", text: "No footer" }];

		expect(codesFor(flow)).toContain("terminal_missing_complete_footer");
	});

	it("rejects explicit null values", () => {
		const flow = validFlow() as unknown as Record<string, unknown>;
		flow.data_api_version = null;

		expect(codesFor(flow)).toContain("null_value");
	});

	it("rejects unsupported components", () => {
		const flow = validFlow();
		flow.screens[0].layout.children.unshift({ type: "CalendarPicker" });

		expect(codesFor(flow)).toContain("unsupported_component_type");
	});
});
