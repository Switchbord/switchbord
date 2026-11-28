// BORD-352: Tests for the Marketing Messages API send helper.
//
// These tests cover:
//   1. buildSendMarketingPayload — correct payload structure including
//      message_activity_sharing, template object shape, components
//   2. sendMarketingMessage — posts to /marketing_messages (not /messages),
//      returns providerMessageId, throws MetaMarketingMessageError on non-2xx

import { describe, expect, it, vi } from "vitest";
import {
	buildSendMarketingPayload,
	MetaMarketingMessageError,
	sendMarketingMessage,
} from "./send-marketing";

describe("buildSendMarketingPayload", () => {
	it("builds a minimal marketing template payload with defaults", () => {
		const payload = buildSendMarketingPayload({
			to: "+15551234567",
			templateName: "promo_launch",
			languageCode: "en_US",
		});
		expect(payload).toEqual({
			messaging_product: "whatsapp",
			recipient_type: "individual",
			to: "+15551234567",
			type: "template",
			message_activity_sharing: true,
			template: {
				name: "promo_launch",
				language: { code: "en_US" },
			},
		});
	});

	it("defaults message_activity_sharing to true when not provided", () => {
		const payload = buildSendMarketingPayload({
			to: "+1",
			templateName: "t",
			languageCode: "en",
		});
		expect(payload.message_activity_sharing).toBe(true);
	});

	it("respects explicit message_activity_sharing=false", () => {
		const payload = buildSendMarketingPayload({
			to: "+1",
			templateName: "t",
			languageCode: "en",
			messageActivitySharing: false,
		});
		expect(payload.message_activity_sharing).toBe(false);
	});

	it("includes components when provided", () => {
		const components = [
			{ type: "header", parameters: [{ type: "text", text: "Hello" }] },
		];
		const payload = buildSendMarketingPayload({
			to: "+1",
			templateName: "t",
			languageCode: "en",
			components,
		});
		const template = payload.template as Record<string, unknown>;
		expect(template.components).toEqual(components);
	});

	it("also accepts templateComponents from standard template dispatch payloads", () => {
		const templateComponents = [
			{
				type: "body",
				parameters: [{ type: "text", text: "Maria" }],
			},
		];
		const payload = buildSendMarketingPayload({
			to: "+1",
			templateName: "futura_initial_campaign",
			languageCode: "it",
			templateComponents,
		});
		const template = payload.template as Record<string, unknown>;
		expect(template.components).toEqual(templateComponents);
	});

	it("omits components key when not provided", () => {
		const payload = buildSendMarketingPayload({
			to: "+1",
			templateName: "t",
			languageCode: "en",
		});
		const template = payload.template as Record<string, unknown>;
		expect("components" in template).toBe(false);
	});

	it("omits components key when empty array provided", () => {
		const payload = buildSendMarketingPayload({
			to: "+1",
			templateName: "t",
			languageCode: "en",
			components: [],
		});
		const template = payload.template as Record<string, unknown>;
		expect("components" in template).toBe(false);
	});
});

describe("sendMarketingMessage", () => {
	it("posts to /{version}/{phoneId}/marketing_messages with bearer token", async () => {
		const fetchImpl = vi.fn(
			async () =>
				new Response(JSON.stringify({ messages: [{ id: "wamid.MM_TEST" }] }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
		);
		const result = await sendMarketingMessage({
			phoneNumberId: "123456",
			to: "+15551234567",
			templateName: "promo_launch",
			languageCode: "en_US",
			token: "TEST_TOKEN",
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		expect(result.providerMessageId).toBe("wamid.MM_TEST");
		expect(fetchImpl).toHaveBeenCalledTimes(1);
		const [url, init] = fetchImpl.mock.calls[0] as [
			string,
			{ headers: Record<string, string>; body: string; method: string },
		];
		// Must use /marketing_messages endpoint, NOT /messages
		expect(url).toContain("/marketing_messages");
		expect(url).not.toContain("/messages\b");
		expect(url).toMatch(
			/graph\.facebook\.com\/v\d+\.\d+\/123456\/marketing_messages/,
		);
		expect(init.method).toBe("POST");
		expect(init.headers.Authorization).toBe("Bearer TEST_TOKEN");
		expect(init.headers["Content-Type"]).toBe("application/json");
		const body = JSON.parse(init.body) as Record<string, unknown>;
		expect(body.messaging_product).toBe("whatsapp");
		expect(body.type).toBe("template");
		expect(body.message_activity_sharing).toBe(true);
	});

	it("returns empty providerMessageId when messages array is missing", async () => {
		const fetchImpl = vi.fn(
			async () =>
				new Response(JSON.stringify({ messages: [] }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
		);
		const result = await sendMarketingMessage({
			phoneNumberId: "1",
			to: "+1",
			templateName: "t",
			languageCode: "en",
			token: "T",
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		expect(result.providerMessageId).toBe("");
	});

	it("throws MetaMarketingMessageError on non-2xx response", async () => {
		const fetchImpl = vi.fn(
			async () =>
				new Response(JSON.stringify({ error: { message: "Invalid token" } }), {
					status: 401,
				}),
		);
		await expect(
			sendMarketingMessage({
				phoneNumberId: "1",
				to: "+1",
				templateName: "t",
				languageCode: "en",
				token: "BAD",
				fetchImpl: fetchImpl as unknown as typeof fetch,
			}),
		).rejects.toBeInstanceOf(MetaMarketingMessageError);
	});

	it("MetaMarketingMessageError carries raw error body", async () => {
		const rawError = { error: { message: "Template not found", code: 100 } };
		const fetchImpl = vi.fn(
			async () => new Response(JSON.stringify(rawError), { status: 400 }),
		);
		const err = await sendMarketingMessage({
			phoneNumberId: "1",
			to: "+1",
			templateName: "t",
			languageCode: "en",
			token: "T",
			fetchImpl: fetchImpl as unknown as typeof fetch,
		}).catch((e) => e);
		expect(err).toBeInstanceOf(MetaMarketingMessageError);
		expect((err as MetaMarketingMessageError).raw).toMatchObject(rawError);
	});

	// BORD-1093 (MSG-16): the MM API POST must carry an explicit deadline.
	it("aborts the POST at the configured deadline", async () => {
		const fetchImpl = vi.fn(
			(_url: string, init: { signal?: AbortSignal }) =>
				new Promise<Response>((_resolve, reject) => {
					init.signal?.addEventListener("abort", () =>
						reject(init.signal?.reason),
					);
				}),
		);
		const startedAt = Date.now();
		const err = await sendMarketingMessage({
			phoneNumberId: "1",
			to: "+1",
			templateName: "t",
			languageCode: "en",
			token: "T",
			timeoutMs: 40,
			fetchImpl: fetchImpl as unknown as typeof fetch,
		}).catch((e) => e);
		const elapsedMs = Date.now() - startedAt;
		expect((err as Error).name).toBe("TimeoutError");
		expect(elapsedMs).toBeGreaterThanOrEqual(30);
		expect(elapsedMs).toBeLessThan(2_000);
		expect(fetchImpl).toHaveBeenCalledTimes(1);
	});

	// Without a guard against re-POSTing, a deadline would turn a slow accepted
	// send into an ambiguous failure, so no timeoutMs means no deadline.
	it("sets no deadline unless timeoutMs is given (previous behaviour)", async () => {
		const fetchImpl = vi.fn(
			async (_url: string, _init: { signal?: AbortSignal }) =>
				new Response(JSON.stringify({ messages: [{ id: "wamid.MM_OK" }] }), {
					status: 200,
				}),
		);
		await sendMarketingMessage({
			phoneNumberId: "1",
			to: "+1",
			templateName: "t",
			languageCode: "en",
			token: "T",
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		const [, init] = fetchImpl.mock.calls[0] as [
			string,
			{ signal?: AbortSignal },
		];
		expect(init.signal).toBeUndefined();
	});
});

describe("product_policy and message_status (MM API)", () => {
	it("omits product_policy unless given (Meta's default is CLOUD_API_FALLBACK)", () => {
		const payload = buildSendMarketingPayload({
			to: "+1",
			templateName: "t",
			languageCode: "en",
		});
		expect("product_policy" in payload).toBe(false);
	});

	it.each([
		"CLOUD_API_FALLBACK",
		"STRICT",
	] as const)("sends product_policy %s at the top level", (productPolicy) => {
		const payload = buildSendMarketingPayload({
			to: "+1",
			templateName: "t",
			languageCode: "it",
			productPolicy,
		});
		expect(payload.product_policy).toBe(productPolicy);
		expect(payload.template).toEqual({ name: "t", language: { code: "it" } });
	});

	it("returns Meta's message_status, defaulting to accepted", async () => {
		const reply = (messages: unknown[]) =>
			vi.fn(
				async () => new Response(JSON.stringify({ messages }), { status: 200 }),
			) as unknown as typeof fetch;
		const send = (fetchImpl: typeof fetch) =>
			sendMarketingMessage({
				phoneNumberId: "1",
				to: "+1",
				templateName: "t",
				languageCode: "en",
				token: "T",
				fetchImpl,
			});
		await expect(
			send(
				reply([
					{ id: "wamid.HELD", message_status: "held_for_quality_assessment" },
				]),
			),
		).resolves.toMatchObject({
			providerMessageId: "wamid.HELD",
			providerStatus: "held_for_quality_assessment",
		});
		await expect(send(reply([{ id: "wamid.OK" }]))).resolves.toMatchObject({
			providerMessageId: "wamid.OK",
			providerStatus: "accepted",
		});
	});
});
