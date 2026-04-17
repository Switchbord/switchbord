import { describe, expect, it } from "vitest";
import {
	flattenWhatsAppText,
	orderWhatsAppButtons,
	parseWhatsAppText,
} from "./render";

describe("parseWhatsAppText", () => {
	it("returns a single text token for plain input", () => {
		expect(parseWhatsAppText("hello world")).toEqual([
			{ kind: "text", value: "hello world" },
		]);
	});

	it("tokenizes *bold*, _italic_, ~strike~ and ```mono```", () => {
		const tokens = parseWhatsAppText("A *b* _i_ ~s~ ```m```");
		const kinds = tokens.map((t) => t.kind);
		expect(kinds).toEqual([
			"text",
			"bold",
			"text",
			"italic",
			"text",
			"strike",
			"text",
			"mono",
		]);
	});

	it("ignores underscores inside snake_case identifiers", () => {
		const tokens = parseWhatsAppText("use snake_case_here please");
		expect(tokens.length).toBe(1);
		expect(tokens[0]).toEqual({
			kind: "text",
			value: "use snake_case_here please",
		});
	});

	it("emits newline tokens for '\\n'", () => {
		const tokens = parseWhatsAppText("hi\nthere");
		expect(tokens.map((t) => t.kind)).toEqual(["text", "newline", "text"]);
	});

	it("substitutes {{1}} when var is provided", () => {
		const tokens = parseWhatsAppText("Hi {{1}}!", { vars: { "1": "Alice" } });
		const varTok = tokens.find((t) => t.kind === "var");
		expect(varTok).toMatchObject({
			kind: "var",
			name: "1",
			filled: true,
			value: "Alice",
		});
	});

	it("marks missing variables as unfilled", () => {
		const tokens = parseWhatsAppText("Hi {{name}}");
		const varTok = tokens.find((t) => t.kind === "var");
		expect(varTok).toMatchObject({
			kind: "var",
			name: "name",
			filled: false,
			value: "{{name}}",
		});
	});

	it("substitutes vars inside formatters", () => {
		const tokens = parseWhatsAppText("*Hi {{1}}*", { vars: { "1": "Ana" } });
		expect(tokens[0].kind).toBe("bold");
		if (tokens[0].kind !== "bold") throw new Error("guard");
		const inner = tokens[0].children.find((t) => t.kind === "var");
		expect(inner).toMatchObject({ kind: "var", value: "Ana", filled: true });
	});
});

describe("flattenWhatsAppText", () => {
	it("renders tokens back to plain text", () => {
		const tokens = parseWhatsAppText("Hello *{{1}}*", { vars: { "1": "Ana" } });
		expect(flattenWhatsAppText(tokens)).toBe("Hello Ana");
	});
});

describe("orderWhatsAppButtons", () => {
	it("groups QUICK_REPLY first, CTAs after", () => {
		const { quickReplies, ctas } = orderWhatsAppButtons([
			{ type: "URL", text: "Open" },
			{ type: "QUICK_REPLY", text: "Yes" },
			{ type: "PHONE_NUMBER", text: "Call" },
			{ type: "QUICK_REPLY", text: "No" },
		]);
		expect(quickReplies.map((b) => b.text)).toEqual(["Yes", "No"]);
		expect(ctas.map((b) => b.text)).toEqual(["Open", "Call"]);
	});
});
