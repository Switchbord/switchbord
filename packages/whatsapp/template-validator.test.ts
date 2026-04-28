// ---------------------------------------------------------------------------
// packages/whatsapp/template-validator.test.ts (BORD-335)
// ---------------------------------------------------------------------------
//
// One passing + one failing case per rule. ≥ 20 cases total.
// Also a sanity pass over STARTER_TEMPLATES confirming every seed entry
// passes the validator after the BORD-336 rewrite.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import futuraRepeatGuestV2 from "../../planning/futura/templates/futura_repeat_guest_check_it.v2.json" with {
	type: "json",
};
import futuraV11BonusExample from "../../planning/futura/templates/futura_v11_bonus_example.it.json" with {
	type: "json",
};
import { STARTER_TEMPLATES } from "./starter-templates";
import {
	type ValidationErrorCode,
	validateTemplate,
} from "./template-validator";
import type { MetaTemplateCreateInput } from "./templates";

const bodyOnly = (
	text: string,
	exampleRow?: string[],
): MetaTemplateCreateInput => ({
	name: "valid_name",
	language: "en",
	category: "UTILITY",
	components: [
		exampleRow
			? { type: "BODY", text, example: { body_text: [exampleRow] } }
			: { type: "BODY", text },
	],
});

const expectFailWith = (
	result: ReturnType<typeof validateTemplate>,
	code: ValidationErrorCode,
) => {
	expect(result.ok).toBe(false);
	if (!result.ok) {
		const codes = result.errors.map((e) => e.code);
		expect(codes).toContain(code);
	}
};

const expectPass = (result: ReturnType<typeof validateTemplate>) => {
	if (!result.ok) {
		// Surface the errors in the assertion for fast debugging.
		throw new Error(
			`expected validation to pass, got:\n${result.errors
				.map((e) => `  - ${e.code} @ ${e.field}: ${e.message}`)
				.join("\n")}`,
		);
	}
	expect(result.ok).toBe(true);
};

describe("validateTemplate — name", () => {
	it("passes a conforming snake_case name", () => {
		expectPass(
			validateTemplate(bodyOnly("Hello Marco, welcome aboard today.")),
		);
	});
	it("fails when name has uppercase letters (name_regex)", () => {
		expectFailWith(
			validateTemplate({
				...bodyOnly("Hello Marco, welcome aboard today."),
				name: "BadName",
			}),
			"name_regex",
		);
	});
	it("fails when name starts with a digit (name_regex)", () => {
		expectFailWith(
			validateTemplate({
				...bodyOnly("Hello Marco, welcome aboard today."),
				name: "1bad",
			}),
			"name_regex",
		);
	});
	it("fails when name exceeds 512 characters (name_too_long)", () => {
		expectFailWith(
			validateTemplate({
				...bodyOnly("Hello Marco, welcome aboard today."),
				name: `a${"x".repeat(600)}`,
			}),
			"name_too_long",
		);
	});
});

describe("validateTemplate — body text", () => {
	it("fails when body starts with a variable (leading_variable)", () => {
		expectFailWith(
			validateTemplate(
				bodyOnly("{{1}} is here for you today friend.", ["Marco"]),
			),
			"leading_variable",
		);
	});
	it("fails when body ends with a variable (trailing_variable)", () => {
		expectFailWith(
			validateTemplate(
				bodyOnly("Welcome back to the platform, dear {{1}}", ["Marco"]),
			),
			"trailing_variable",
		);
	});
	it("fails when two variables are adjacent (adjacent_variables)", () => {
		expectFailWith(
			validateTemplate(
				bodyOnly("Hi {{1}}, {{2}} today awaits you dearly.", ["Marco", "Rome"]),
			),
			"adjacent_variables",
		);
	});
	it("fails when variable numbering is non-sequential (sequential_numbering)", () => {
		expectFailWith(
			validateTemplate(
				bodyOnly("Hello {{1}} and greetings to {{3}} from us.", [
					"Marco",
					"Luca",
				]),
			),
			"sequential_numbering",
		);
	});
	it("fails when body exceeds 1024 chars (body_too_long)", () => {
		expectFailWith(
			validateTemplate(bodyOnly("a".repeat(1100))),
			"body_too_long",
		);
	});
	it("fails when body is missing (body_missing)", () => {
		const input: MetaTemplateCreateInput = {
			name: "valid_name",
			language: "en",
			category: "UTILITY",
			components: [{ type: "FOOTER", text: "footer" }],
		};
		expectFailWith(validateTemplate(input), "body_missing");
	});
	it("fails when params/words ratio is too high (params_words_ratio)", () => {
		expectFailWith(
			validateTemplate(bodyOnly("Hi {{1}} here now", ["Marco"])),
			"params_words_ratio",
		);
	});
});

describe("validateTemplate — examples", () => {
	it("fails when example is missing for a body with variables (missing_example)", () => {
		expectFailWith(
			validateTemplate(
				bodyOnly("Hi {{1}}, welcome back to the platform today."),
			),
			"missing_example",
		);
	});
	it("fails when example count mismatches variable count (example_count_mismatch)", () => {
		expectFailWith(
			validateTemplate(
				bodyOnly("Hi {{1}}, your trip to {{2}} is booked and confirmed.", [
					"Marco",
				]),
			),
			"example_count_mismatch",
		);
	});
	it("fails when example is numeric-only (numeric_only_example)", () => {
		expectFailWith(
			validateTemplate(
				bodyOnly("Hi {{1}}, your total for today is exactly perfect.", [
					"1234",
				]),
			),
			"numeric_only_example",
		);
	});
	it("passes with realistic example values", () => {
		expectPass(
			validateTemplate(
				bodyOnly(
					"Hi {{1}}, your trip to {{2}} is booked and confirmed for you.",
					["Marco", "Rome"],
				),
			),
		);
	});
});

describe("validateTemplate — header", () => {
	it("passes a short text header", () => {
		expectPass(
			validateTemplate({
				name: "valid_name",
				language: "en",
				category: "UTILITY",
				components: [
					{ type: "HEADER", format: "TEXT", text: "Welcome" },
					{ type: "BODY", text: "Hi friend, welcome to the platform today." },
				],
			}),
		);
	});
	it("fails when header exceeds 60 chars (header_too_long)", () => {
		expectFailWith(
			validateTemplate({
				name: "valid_name",
				language: "en",
				category: "UTILITY",
				components: [
					{ type: "HEADER", format: "TEXT", text: "X".repeat(80) },
					{ type: "BODY", text: "Hi friend, welcome to the platform today." },
				],
			}),
			"header_too_long",
		);
	});
});

describe("validateTemplate — footer", () => {
	it("passes a short footer", () => {
		expectPass(
			validateTemplate({
				name: "valid_name",
				language: "en",
				category: "UTILITY",
				components: [
					{ type: "BODY", text: "Hi friend, welcome to the platform today." },
					{ type: "FOOTER", text: "GB Viaggi" },
				],
			}),
		);
	});
	it("fails when footer has a variable (footer_has_variables)", () => {
		expectFailWith(
			validateTemplate({
				name: "valid_name",
				language: "en",
				category: "UTILITY",
				components: [
					{ type: "BODY", text: "Hi friend, welcome to the platform today." },
					{ type: "FOOTER", text: "Hello {{1}}" },
				],
			}),
			"footer_has_variables",
		);
	});
	it("fails when footer exceeds 60 chars (footer_too_long)", () => {
		expectFailWith(
			validateTemplate({
				name: "valid_name",
				language: "en",
				category: "UTILITY",
				components: [
					{ type: "BODY", text: "Hi friend, welcome to the platform today." },
					{ type: "FOOTER", text: "Y".repeat(80) },
				],
			}),
			"footer_too_long",
		);
	});
});

describe("validateTemplate — buttons", () => {
	it("passes with 3 QUICK_REPLY buttons", () => {
		expectPass(
			validateTemplate({
				name: "valid_name",
				language: "en",
				category: "UTILITY",
				components: [
					{ type: "BODY", text: "Hi friend, welcome to the platform today." },
					{
						type: "BUTTONS",
						buttons: [
							{ type: "QUICK_REPLY", text: "Yes" },
							{ type: "QUICK_REPLY", text: "No" },
							{ type: "QUICK_REPLY", text: "Maybe" },
						],
					},
				],
			}),
		);
	});
	it("fails with 4 QUICK_REPLY buttons (button_type_limit)", () => {
		expectFailWith(
			validateTemplate({
				name: "valid_name",
				language: "en",
				category: "UTILITY",
				components: [
					{ type: "BODY", text: "Hi friend, welcome to the platform today." },
					{
						type: "BUTTONS",
						buttons: [
							{ type: "QUICK_REPLY", text: "A" },
							{ type: "QUICK_REPLY", text: "B" },
							{ type: "QUICK_REPLY", text: "C" },
							{ type: "QUICK_REPLY", text: "D" },
						],
					},
				],
			}),
			"button_type_limit",
		);
	});
	it("fails when a button label exceeds 25 chars (button_text_too_long)", () => {
		expectFailWith(
			validateTemplate({
				name: "valid_name",
				language: "en",
				category: "UTILITY",
				components: [
					{ type: "BODY", text: "Hi friend, welcome to the platform today." },
					{
						type: "BUTTONS",
						buttons: [{ type: "QUICK_REPLY", text: "Z".repeat(30) }],
					},
				],
			}),
			"button_text_too_long",
		);
	});
	it("fails with > 10 total buttons (button_count_exceeded)", () => {
		const buttons = Array.from({ length: 11 }, (_, i) => ({
			type: "QUICK_REPLY" as const,
			text: `b${i}`,
		}));
		expectFailWith(
			validateTemplate({
				name: "valid_name",
				language: "en",
				category: "UTILITY",
				components: [
					{ type: "BODY", text: "Hi friend, welcome to the platform today." },
					{ type: "BUTTONS", buttons },
				],
			}),
			"button_count_exceeded",
		);
	});
});

describe("validateTemplate — component ordering", () => {
	it("fails when BODY appears before HEADER (component_ordering)", () => {
		expectFailWith(
			validateTemplate({
				name: "valid_name",
				language: "en",
				category: "UTILITY",
				components: [
					{ type: "BODY", text: "Hi friend, welcome to the platform today." },
					{ type: "HEADER", format: "TEXT", text: "Welcome" },
				],
			}),
			"component_ordering",
		);
	});
});

describe("validateTemplate — STARTER_TEMPLATES sanity", () => {
	it("every starter template passes validation after BORD-336 rewrite", () => {
		const failures: string[] = [];
		for (const tpl of STARTER_TEMPLATES) {
			const result = validateTemplate({
				name: tpl.name,
				language: tpl.language,
				category: tpl.category,
				components: tpl.components,
			});
			if (!result.ok) {
				failures.push(
					`${tpl.name} [${tpl.language}]: ${result.errors
						.map((e) => `${e.code}@${e.field}`)
						.join(", ")}`,
				);
			}
		}
		if (failures.length > 0) {
			throw new Error(
				`starter templates failed validation:\n${failures.join("\n")}`,
			);
		}
		expect(failures).toHaveLength(0);
	});
});

describe("validateTemplate — Futura PRD v1.1 payloads", () => {
	const futuraPayloads = [futuraRepeatGuestV2, futuraV11BonusExample];

	it("committed Futura template payload JSONs pass Meta pre-submit validation", () => {
		const failures: string[] = [];

		for (const payload of futuraPayloads) {
			const result = validateTemplate(payload as MetaTemplateCreateInput);
			if (!result.ok) {
				failures.push(
					`${payload.name}: ${result.errors
						.map((e) => `${e.code}@${e.field}`)
						.join(", ")}`,
				);
			}
		}

		if (failures.length > 0) {
			throw new Error(
				`Futura template payloads failed validation:\n${failures.join("\n")}`,
			);
		}
		expect(failures).toHaveLength(0);
	});

	it("uses bolded BODY value propositions and softer opt-out button labels", () => {
		for (const payload of futuraPayloads) {
			const body = payload.components.find(
				(component) => component.type === "BODY",
			);
			const buttons = payload.components.find(
				(component) => component.type === "BUTTONS",
			);

			expect(body?.text).toMatch(/\*[^*]+\*/);
			expect(buttons?.buttons).toHaveLength(3);

			const visibleOptOutText = buttons?.buttons[2]?.text;
			expect(["Stop promozioni", "Non scrivermi"]).toContain(visibleOptOutText);
			expect(visibleOptOutText).not.toBe("STOP");
		}
	});
});
