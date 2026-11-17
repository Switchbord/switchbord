// BORD-1109: provider media links are minted at dispatch through an injected
// resolver. This package has no storage dependency, so the resolver is faked.
import { describe, expect, it, vi } from "vitest";
import { buildMetaSendPayload } from "./index";
import {
	MediaLinkResolutionError,
	resolveProviderMediaLinks,
} from "./media-links";
import { buildSendMediaPayload, sendMediaMessage } from "./send-media";

const STORED = "https://app.example.test/api/media/workspace-assets/a/hero.png";
const SIGNED =
	"https://bucket.s3.eu-south-1.amazonaws.com/signed?X-Amz-Expires=3600";
const EXTERNAL = "https://cdn.example.org/brochure.pdf";

/** Presigns STORED, passes anything else through (like resolveProviderMediaUrl). */
const fakeResolver = () =>
	vi.fn(async (link: string) => (link === STORED ? SIGNED : link));

describe("resolveProviderMediaLinks", () => {
	it("resolves the link of a media message and keeps the rest", async () => {
		const payload = buildSendMediaPayload({
			to: "15550001111",
			mediaType: "document",
			mediaUrl: STORED,
			caption: "Quote",
			filename: "quote.pdf",
		});
		const wire = await resolveProviderMediaLinks(payload, fakeResolver());
		expect(wire).toEqual({
			...payload,
			document: { link: SIGNED, caption: "Quote", filename: "quote.pdf" },
		});
		// Copy on write: the persisted payload keeps the stored link.
		expect((payload.document as { link: string }).link).toBe(STORED);
		expect(Object.keys(wire.document as object)).toEqual([
			"link",
			"caption",
			"filename",
		]);
	});

	it("resolves template header and carousel card links, not other fields", async () => {
		const payload = buildMetaSendPayload({
			to: "15550001111",
			body: "",
			sendMode: "template",
			templateName: "promo",
			templateLanguage: "en",
			templateComponents: [
				{
					type: "header",
					parameters: [{ type: "image", image: { link: STORED } }],
				},
				{ type: "body", parameters: [{ type: "text", text: STORED }] },
				{
					type: "button",
					sub_type: "url",
					index: 0,
					parameters: [{ type: "text", text: "link" }],
				},
				{
					type: "carousel",
					cards: [
						{
							card_index: 0,
							components: [
								{
									type: "header",
									parameters: [{ type: "video", video: { link: STORED } }],
								},
							],
						},
					],
				} as never,
			],
		});
		const resolve = fakeResolver();
		const wire = await resolveProviderMediaLinks(payload, resolve);
		const json = JSON.stringify(wire);
		expect(json.split(SIGNED).length - 1).toBe(2);
		// The body text that happens to equal a URL is not a media link.
		expect(json).toContain(`"text":"${STORED}"`);
		expect(resolve).toHaveBeenCalledTimes(2);
		expect(JSON.stringify(payload)).not.toContain(SIGNED);
	});

	it("resolves an interactive header link", async () => {
		const payload = buildMetaSendPayload({
			to: "15550001111",
			body: "Pick one",
			sendMode: "interactive",
			interactiveType: "button",
			interactiveBody: "Pick one",
			interactiveHeader: { type: "image", image: { link: STORED } },
			interactiveButtons: [{ id: "a", title: "A" }],
		});
		const wire = await resolveProviderMediaLinks(payload, fakeResolver());
		expect(
			(wire as { interactive: { header: { image: { link: string } } } })
				.interactive.header.image.link,
		).toBe(SIGNED);
	});

	it("returns the very same object when no link changes (byte-identical send)", async () => {
		const payload = buildSendMediaPayload({
			to: "15550001111",
			mediaType: "image",
			mediaUrl: EXTERNAL,
		});
		const resolve = fakeResolver();
		await expect(resolveProviderMediaLinks(payload, resolve)).resolves.toBe(
			payload,
		);
		expect(resolve).toHaveBeenCalledWith(EXTERNAL);
		const text = { messaging_product: "whatsapp", text: { body: "hi" } };
		await expect(resolveProviderMediaLinks(text, resolve)).resolves.toBe(text);
	});

	it("a resolver failure throws MediaLinkResolutionError (transient), never the stored link", async () => {
		const cause = new Error("STORAGE_REGION is required");
		const payload = buildSendMediaPayload({
			to: "15550001111",
			mediaType: "image",
			mediaUrl: STORED,
		});
		const error = await resolveProviderMediaLinks(payload, async () => {
			throw cause;
		}).catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(MediaLinkResolutionError);
		expect(error).toMatchObject({
			message: "media_link_presign_failed",
			metaErrorClass: "transient",
			retryable: true,
			cause,
		});
		// Not tagged for the worker's rate-limit or dead-letter paths. No
		// retryAfterMs either: the worker reads it only together with
		// metaRateLimitCode (apps/worker/src/retry-policy.ts classifyJobError), so
		// the normal exponential backoff applies (PR #1618 review N2).
		expect(error).not.toHaveProperty("metaRateLimitCode");
		expect(error).not.toHaveProperty("nonRetryable");
		expect(error).not.toHaveProperty("retryAfterMs");
	});
});

describe("sendMediaMessage with a media link resolver", () => {
	const okResponse = () =>
		new Response(JSON.stringify({ messages: [{ id: "wamid.1" }] }), {
			status: 200,
		});

	it("puts the resolved link on the wire", async () => {
		const fetchImpl = vi.fn(async () => okResponse());
		await sendMediaMessage({
			phoneNumberId: "pn-1",
			to: "15550001111",
			mediaType: "image",
			mediaUrl: STORED,
			accessToken: "test-token",
			fetchImpl: fetchImpl as unknown as typeof fetch,
			resolveMediaLink: fakeResolver(),
		});
		const body = JSON.parse(
			(fetchImpl.mock.calls[0] as unknown as [string, { body: string }])[1]
				.body,
		);
		expect(body.image).toEqual({ link: SIGNED });
	});

	it("does not POST when the resolver fails", async () => {
		const fetchImpl = vi.fn(async () => okResponse());
		await expect(
			sendMediaMessage({
				phoneNumberId: "pn-1",
				to: "15550001111",
				mediaType: "image",
				mediaUrl: STORED,
				accessToken: "test-token",
				fetchImpl: fetchImpl as unknown as typeof fetch,
				resolveMediaLink: async () => {
					throw new Error("no credentials");
				},
			}),
		).rejects.toBeInstanceOf(MediaLinkResolutionError);
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it("without a resolver sends the given link unchanged (previous behaviour)", async () => {
		const fetchImpl = vi.fn(async () => okResponse());
		await sendMediaMessage({
			phoneNumberId: "pn-1",
			to: "15550001111",
			mediaType: "image",
			mediaUrl: STORED,
			accessToken: "test-token",
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		const body = JSON.parse(
			(fetchImpl.mock.calls[0] as unknown as [string, { body: string }])[1]
				.body,
		);
		expect(body.image).toEqual({ link: STORED });
	});
});
