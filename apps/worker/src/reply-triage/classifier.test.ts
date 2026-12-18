import { describe, expect, it, vi } from "vitest";
import {
	buildTriageTranscript,
	classifyNeedsReply,
	parseTriageOutput,
	resolveReasoningParams,
} from "./classifier";

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});

describe("resolveReasoningParams", () => {
	it("switches reasoning off when the model allows it", () => {
		expect(
			resolveReasoningParams({
				mandatory: false,
				supported_efforts: ["high", "low", "none"],
			}),
		).toEqual({ effort: "none" });
		expect(resolveReasoningParams({ mandatory: false })).toEqual({
			effort: "none",
		});
		expect(
			resolveReasoningParams({
				mandatory: false,
				supported_efforts: ["high", "low"],
			}),
		).toEqual({ enabled: false });
	});

	it("uses the lowest effort, without the reasoning text, when reasoning is mandatory", () => {
		expect(
			resolveReasoningParams({
				mandatory: true,
				supported_efforts: ["high", "medium", "low", "minimal"],
			}),
		).toEqual({ effort: "minimal", exclude: true });
		expect(
			resolveReasoningParams({
				mandatory: true,
				supported_efforts: ["max", "high", "low"],
			}),
		).toEqual({ effort: "low", exclude: true });
	});

	it("sends nothing for models the catalog says nothing about (routers)", () => {
		expect(resolveReasoningParams(null)).toBeUndefined();
	});
});

describe("buildTriageTranscript", () => {
	it("labels speakers, marks media and templates, and trims long bodies", () => {
		const transcript = buildTriageTranscript([
			{
				direction: "outbound",
				body: "Offerta estate",
				mediaType: null,
				sendMode: "template",
			},
			{ direction: "inbound", body: "", mediaType: "image", sendMode: null },
			{
				direction: "inbound",
				body: `a${"b".repeat(700)}`,
				mediaType: null,
				sendMode: null,
			},
		]);
		const lines = transcript.split("\n");
		expect(lines[0]).toBe("BUSINESS: (template) Offerta estate");
		expect(lines[1]).toBe("CUSTOMER: [image]");
		expect(lines[2]?.length).toBeLessThan(620);
		expect(lines[2]?.endsWith("…")).toBe(true);
	});
});

describe("parseTriageOutput", () => {
	it("reads JSON, JSON inside text, and a bare key", () => {
		expect(
			parseTriageOutput('{"needs_reply": true, "reason": "Chiede il prezzo"}'),
		).toEqual({
			needsReply: true,
			reason: "Chiede il prezzo",
		});
		expect(
			parseTriageOutput(
				'Sure:\n```json\n{"needs_reply": false, "reason": ""}\n```',
			),
		).toEqual({ needsReply: false, reason: null });
		expect(parseTriageOutput("needs_reply: TRUE")).toEqual({
			needsReply: true,
			reason: null,
		});
		expect(parseTriageOutput("I think so")).toBeNull();
		expect(parseTriageOutput(null)).toBeNull();
	});
});

describe("classifyNeedsReply", () => {
	it("sends a small JSON-schema request with reasoning settings and reads the answer", async () => {
		const fetchImpl = vi.fn(async () =>
			json({
				choices: [
					{
						message: {
							content: '{"needs_reply":true,"reason":"Asks a price"}',
						},
					},
				],
				usage: { cost: 0.00004 },
			}),
		);

		const result = await classifyNeedsReply({
			apiKey: "test-key",
			model: "google/gemini-2.5-flash-lite",
			transcript: "CUSTOMER: How much is it?",
			reasoning: { effort: "none" },
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});

		expect(result).toEqual({
			ok: true,
			needsReply: true,
			reason: "Asks a price",
			costUsd: 0.00004,
		});
		const [url, init] = fetchImpl.mock.calls[0] as unknown as [
			string,
			RequestInit,
		];
		expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
		const body = JSON.parse(String(init.body));
		expect(body).toMatchObject({
			model: "google/gemini-2.5-flash-lite",
			temperature: 0,
			max_tokens: 300,
			reasoning: { effort: "none" },
			response_format: { type: "json_schema" },
		});
		expect(body.messages[1]).toEqual({
			role: "user",
			content: "CUSTOMER: How much is it?",
		});
		expect((init.headers as Record<string, string>).Authorization).toBe(
			"Bearer test-key",
		);
	});

	it("leaves room for a mandatory minimum of reasoning", async () => {
		const fetchImpl = vi.fn(async () =>
			json({
				choices: [
					{ message: { content: '{"needs_reply":false,"reason":""}' } },
				],
			}),
		);
		await classifyNeedsReply({
			apiKey: "k",
			model: "openai/gpt-5-nano",
			transcript: "CUSTOMER: grazie",
			reasoning: { effort: "minimal", exclude: true },
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		const [, init] = fetchImpl.mock.calls[0] as unknown as [
			string,
			RequestInit,
		];
		expect(JSON.parse(String(init.body)).max_tokens).toBe(1000);
	});

	it.each([
		[401, "invalid_api_key", "workspace", true],
		[402, "insufficient_credits", "workspace", true],
		[403, "moderation_blocked", "conversation", false],
		[404, "model_unavailable", "workspace", true],
		[429, "rate_limited", "workspace", false],
		[503, "provider_error", "workspace", false],
	] as const)("maps HTTP %s to %s (%s, fatal: %s)", async (status, kind, scope, fatal) => {
		const fetchImpl = vi.fn(async () =>
			json({ error: { message: "nope", code: status } }, status),
		);
		const result = await classifyNeedsReply({
			apiKey: "k",
			model: "m/x",
			transcript: "CUSTOMER: hi",
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		expect(result).toMatchObject({ ok: false, kind, scope, fatal });
		if (!result.ok) expect(result.message).toContain(String(status));
	});

	it("gives a model that reasons by default room to answer when the catalog says nothing", async () => {
		const fetchImpl = vi.fn(async () =>
			json({
				choices: [
					{ message: { content: '{"needs_reply":true,"reason":"x"}' } },
				],
			}),
		);
		await classifyNeedsReply({
			apiKey: "k",
			model: "typesafe/jev-router",
			transcript: "CUSTOMER: hi",
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		const [, init] = fetchImpl.mock.calls[0] as unknown as [
			string,
			RequestInit,
		];
		const body = JSON.parse(String(init.body));
		expect(body.max_tokens).toBe(1000);
		expect(body.reasoning).toBeUndefined();
	});

	it("reports an answer cut off by max_tokens as an account/model problem", async () => {
		const fetchImpl = vi.fn(async () =>
			json({
				choices: [{ message: { content: "" }, finish_reason: "length" }],
			}),
		);
		const result = await classifyNeedsReply({
			apiKey: "k",
			model: "m/x",
			transcript: "CUSTOMER: hi",
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		expect(result).toMatchObject({
			ok: false,
			kind: "output_truncated",
			scope: "workspace",
		});
	});

	it("reports output it cannot read as a retryable error", async () => {
		const fetchImpl = vi.fn(async () =>
			json({ choices: [{ message: { content: "" } }] }),
		);
		const result = await classifyNeedsReply({
			apiKey: "k",
			model: "m/x",
			transcript: "CUSTOMER: hi",
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		expect(result).toMatchObject({
			ok: false,
			kind: "unparseable_output",
			scope: "conversation",
			fatal: false,
		});
	});

	it("reports a network failure as retryable", async () => {
		const fetchImpl = vi.fn(async () => {
			throw new Error("socket hang up");
		});
		const result = await classifyNeedsReply({
			apiKey: "k",
			model: "m/x",
			transcript: "CUSTOMER: hi",
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		expect(result).toMatchObject({
			ok: false,
			kind: "provider_error",
			fatal: false,
		});
	});
});
