import { describe, expect, it } from "vitest";
import {
	analyzeVariables,
	ensureAuthOtpButton,
	waTemplateSchema,
} from "./template-validator";

const baseNow = new Date("2026-04-17T00:00:00Z").toISOString();

const makeTemplate = (overrides: Record<string, unknown> = {}) => ({
	id: "t_1",
	name: "order_shipped",
	language: "en_US",
	category: "UTILITY" as const,
	parameterFormat: "POSITIONAL" as const,
	status: "PENDING" as const,
	components: [{ type: "BODY", text: "Hello there" }],
	createdAt: baseNow,
	updatedAt: baseNow,
	...overrides,
});

describe("analyzeVariables", () => {
	it("detects sequential positional variables", () => {
		const a = analyzeVariables("Hi {{1}} your order {{2}}", "POSITIONAL");
		expect(a.positional).toEqual([1, 2]);
		expect(a.hasGaps).toBe(false);
	});
	it("flags gaps", () => {
		const a = analyzeVariables("Hi {{1}} foo {{3}}", "POSITIONAL");
		expect(a.hasGaps).toBe(true);
	});
	it("flags start/end var", () => {
		expect(analyzeVariables("{{1}} hi", "POSITIONAL").startsWithVar).toBe(true);
		expect(analyzeVariables("hi {{1}}", "POSITIONAL").endsWithVar).toBe(true);
	});
	it("flags adjacent vars", () => {
		expect(
			analyzeVariables("hi {{1}}{{2}} bye", "POSITIONAL").hasAdjacentVars,
		).toBe(true);
	});
});

describe("waTemplateSchema", () => {
	it("accepts a minimal valid template", () => {
		const r = waTemplateSchema.safeParse(makeTemplate());
		expect(r.success).toBe(true);
	});

	it("rejects invalid name", () => {
		const r = waTemplateSchema.safeParse(makeTemplate({ name: "Bad-Name!" }));
		expect(r.success).toBe(false);
	});

	it("explains when a media header is missing its Meta upload handle", () => {
		const r = waTemplateSchema.safeParse(
			makeTemplate({
				components: [
					{
						type: "HEADER",
						format: "IMAGE",
						example: {
							header_url: ["https://cdn.example.com/Futura1.jpeg"],
							header_handle: [""],
						},
					},
					{ type: "BODY", text: "Hello" },
				],
			}),
		);

		expect(r.success).toBe(false);
		if (!r.success) {
			expect(r.error.issues[0]?.message).toBe(
				"Header media sample is missing its Meta upload handle. Upload the sample media to Meta before submitting.",
			);
			expect(r.error.issues[0]?.path).toEqual([
				"components",
				0,
				"example",
				"header_handle",
				0,
			]);
		}
	});

	it("rejects body starting with variable", () => {
		const r = waTemplateSchema.safeParse(
			makeTemplate({
				components: [
					{
						type: "BODY",
						text: "{{1}} hi",
						example: { body_text: [["Ana"]] },
					},
				],
			}),
		);
		expect(r.success).toBe(false);
	});

	it("requires examples when body has vars", () => {
		const r = waTemplateSchema.safeParse(
			makeTemplate({
				components: [{ type: "BODY", text: "Hi {{1}} welcome" }],
			}),
		);
		expect(r.success).toBe(false);
	});

	it("flags footer with variable", () => {
		const r = waTemplateSchema.safeParse(
			makeTemplate({
				components: [
					{ type: "BODY", text: "Hello" },
					{ type: "FOOTER", text: "Reply {{1}} to stop" },
				],
			}),
		);
		expect(r.success).toBe(false);
	});

	it("enforces button per-type caps", () => {
		const r = waTemplateSchema.safeParse(
			makeTemplate({
				components: [
					{ type: "BODY", text: "Hello" },
					{
						type: "BUTTONS",
						buttons: [
							{ type: "URL", text: "A", url: "https://a.com" },
							{ type: "URL", text: "B", url: "https://b.com" },
							{ type: "URL", text: "C", url: "https://c.com" },
						],
					},
				],
			}),
		);
		expect(r.success).toBe(false);
	});

	it("requires OTP button for AUTHENTICATION", () => {
		const r = waTemplateSchema.safeParse(
			makeTemplate({
				category: "AUTHENTICATION",
				components: [{ type: "BODY", text: "Code ready" }],
			}),
		);
		expect(r.success).toBe(false);
	});
});

describe("ensureAuthOtpButton", () => {
	it("injects OTP button for AUTHENTICATION templates", () => {
		const next = ensureAuthOtpButton("AUTHENTICATION", [
			{ type: "BODY", text: "Code ready" },
		]);
		const btns = next.find((c) => c.type === "BUTTONS");
		expect(btns).toBeTruthy();
	});
	it("is no-op for non-AUTH", () => {
		const orig = [{ type: "BODY" as const, text: "hi" }];
		expect(ensureAuthOtpButton("UTILITY", orig)).toBe(orig);
	});
});
