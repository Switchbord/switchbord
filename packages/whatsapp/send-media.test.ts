import { describe, expect, it, vi } from "vitest";
import {
	buildSendMediaPayload,
	MetaMediaSendError,
	sendMediaMessage,
} from "./send-media";

describe("buildSendMediaPayload", () => {
	it("builds an image payload with caption", () => {
		const payload = buildSendMediaPayload({
			to: "+15551234",
			mediaType: "image",
			mediaUrl: "https://cdn.example/a.png",
			caption: "hello",
		});
		expect(payload).toEqual({
			messaging_product: "whatsapp",
			recipient_type: "individual",
			to: "+15551234",
			type: "image",
			image: { link: "https://cdn.example/a.png", caption: "hello" },
		});
	});

	it("omits caption on audio (unsupported)", () => {
		const payload = buildSendMediaPayload({
			to: "+15551234",
			mediaType: "audio",
			mediaUrl: "https://cdn.example/a.m4a",
			caption: "ignored",
		});
		expect(payload.audio).toEqual({ link: "https://cdn.example/a.m4a" });
	});

	it("adds filename on document but not image", () => {
		const doc = buildSendMediaPayload({
			to: "+1",
			mediaType: "document",
			mediaUrl: "u",
			filename: "invoice.pdf",
		});
		expect((doc.document as Record<string, unknown>).filename).toBe(
			"invoice.pdf",
		);
		const img = buildSendMediaPayload({
			to: "+1",
			mediaType: "image",
			mediaUrl: "u",
			filename: "photo.png",
		});
		expect("filename" in (img.image as Record<string, unknown>)).toBe(false);
	});

	it("drops empty/whitespace-only caption", () => {
		const payload = buildSendMediaPayload({
			to: "+1",
			mediaType: "image",
			mediaUrl: "u",
			caption: "   ",
		});
		expect("caption" in (payload.image as Record<string, unknown>)).toBe(false);
	});
});

describe("sendMediaMessage", () => {
	it("posts to /{version}/{phoneId}/messages with bearer", async () => {
		const fetchImpl = vi.fn(
			async () =>
				new Response(JSON.stringify({ messages: [{ id: "wamid.TEST" }] }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
		);
		const result = await sendMediaMessage({
			phoneNumberId: "123",
			to: "+15551234",
			mediaType: "image",
			mediaUrl: "https://cdn/a.png",
			caption: "hi",
			accessToken: "TOKEN",
			apiVersion: "v25.0",
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		expect(result.providerMessageId).toBe("wamid.TEST");
		expect(fetchImpl).toHaveBeenCalledTimes(1);
		const [url, init] = fetchImpl.mock.calls[0] as [
			string,
			{ headers: Record<string, string>; body: string; method: string },
		];
		expect(url).toBe("https://graph.facebook.com/v25.0/123/messages");
		expect(init.method).toBe("POST");
		expect(init.headers.Authorization).toBe("Bearer TOKEN");
		expect(JSON.parse(init.body)).toMatchObject({
			messaging_product: "whatsapp",
			type: "image",
		});
	});

	it("throws MetaMediaSendError on non-2xx", async () => {
		const fetchImpl = vi.fn(async () => new Response("bad", { status: 400 }));
		await expect(
			sendMediaMessage({
				phoneNumberId: "1",
				to: "+1",
				mediaType: "document",
				mediaUrl: "u",
				accessToken: "T",
				fetchImpl: fetchImpl as unknown as typeof fetch,
			}),
		).rejects.toBeInstanceOf(MetaMediaSendError);
	});
});
