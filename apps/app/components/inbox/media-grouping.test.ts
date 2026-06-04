import type { Message } from "@repo/domain";
import { describe, expect, it } from "vitest";
import {
	addDateSeparators,
	buildMessageRenderModel,
	collectLightboxMedia,
	formatMessageDateSeparator,
	getMessageDateKey,
	groupMessages,
} from "./media-grouping";

const base: Omit<Message, "id" | "createdAt" | "direction" | "media"> = {
	deliveryStatus: "delivered",
	authorLabel: "Alice",
	body: "",
};

const makeImage = (
	id: string,
	direction: Message["direction"],
	createdAt: string,
	overrides: Partial<Message> = {},
): Message => ({
	...base,
	id,
	direction,
	createdAt,
	media: { type: "image", url: `https://example.com/${id}.jpg` },
	...overrides,
});

const makeText = (
	id: string,
	direction: Message["direction"],
	createdAt: string,
	body = "hi",
): Message => ({
	...base,
	id,
	direction,
	createdAt,
	body,
});

describe("groupMessages", () => {
	it("returns singles for unrelated messages", () => {
		const msgs = [
			makeText("t1", "inbound", "2026-04-22T10:00:00Z"),
			makeText("t2", "outbound", "2026-04-22T10:01:00Z"),
		];
		const groups = groupMessages(msgs);
		expect(groups).toHaveLength(2);
		expect(groups[0].kind).toBe("single");
		expect(groups[1].kind).toBe("single");
	});

	it("groups 3 consecutive inbound images within the window", () => {
		const msgs = [
			makeImage("i1", "inbound", "2026-04-22T10:00:00Z"),
			makeImage("i2", "inbound", "2026-04-22T10:00:20Z"),
			makeImage("i3", "inbound", "2026-04-22T10:00:50Z"),
		];
		const groups = groupMessages(msgs);
		expect(groups).toHaveLength(1);
		expect(groups[0].kind).toBe("image-group");
		if (groups[0].kind === "image-group") {
			expect(groups[0].messages.map((m) => m.id)).toEqual(["i1", "i2", "i3"]);
		}
	});

	it("does not group when the gap exceeds the window", () => {
		const msgs = [
			makeImage("i1", "inbound", "2026-04-22T10:00:00Z"),
			// 2 minutes later — outside the 60s window
			makeImage("i2", "inbound", "2026-04-22T10:02:00Z"),
		];
		const groups = groupMessages(msgs);
		expect(groups).toHaveLength(2);
		expect(groups.every((g) => g.kind === "single")).toBe(true);
	});

	it("splits on direction change", () => {
		const msgs = [
			makeImage("i1", "inbound", "2026-04-22T10:00:00Z"),
			makeImage("i2", "outbound", "2026-04-22T10:00:10Z"),
			makeImage("i3", "outbound", "2026-04-22T10:00:20Z"),
		];
		const groups = groupMessages(msgs);
		expect(groups).toHaveLength(2);
		expect(groups[0].kind).toBe("single");
		expect(groups[1].kind).toBe("image-group");
	});

	it("excludes captioned images from grouping", () => {
		const msgs = [
			makeImage("i1", "inbound", "2026-04-22T10:00:00Z", {
				media: {
					type: "image",
					url: "https://example.com/i1.jpg",
					caption: "look at this",
				},
			}),
			makeImage("i2", "inbound", "2026-04-22T10:00:10Z"),
		];
		const groups = groupMessages(msgs);
		expect(groups.map((g) => g.kind)).toEqual(["single", "single"]);
	});

	it("keeps a text message as a divider between image runs", () => {
		const msgs = [
			makeImage("i1", "inbound", "2026-04-22T10:00:00Z"),
			makeImage("i2", "inbound", "2026-04-22T10:00:10Z"),
			makeText("t1", "inbound", "2026-04-22T10:00:20Z"),
			makeImage("i3", "inbound", "2026-04-22T10:00:30Z"),
			makeImage("i4", "inbound", "2026-04-22T10:00:40Z"),
		];
		const groups = groupMessages(msgs);
		expect(groups.map((g) => g.kind)).toEqual([
			"image-group",
			"single",
			"image-group",
		]);
	});

	it("does not group consecutive images across a date boundary", () => {
		const msgs = [
			makeImage("i1", "inbound", "2026-04-22T23:59:50Z"),
			makeImage("i2", "inbound", "2026-04-23T00:00:10Z"),
		];

		const groups = groupMessages(msgs);

		expect(groups.map((g) => g.kind)).toEqual(["single", "single"]);
	});
});

describe("buildMessageRenderModel", () => {
	it("can prepend a CTWA attribution card item before the virtualized message rows", () => {
		const model = buildMessageRenderModel(
			[makeText("m1", "inbound", "2026-05-30T07:25:26Z")],
			{
				attributionCard: {
					conversationId: "conv-ctwa",
					attribution: {
						provider: "meta_whatsapp_cloud",
						sourceType: "ad",
						sourceId: "120246294693900050",
						headline: "GB Viaggi",
						adBodyPreview: "Promo body preview",
					},
				},
			},
		);

		expect(model.items[0]).toMatchObject({
			kind: "ctwa-attribution-card",
			conversationId: "conv-ctwa",
			attribution: { sourceId: "120246294693900050" },
		});
		expect(model.items.map((item) => item.kind)).toEqual([
			"ctwa-attribution-card",
			"date-separator",
			"message",
		]);
	});

	const makeAdMessage = (
		id: string,
		createdAt: string,
		headline: string,
	): Message => ({
		...makeText(id, "inbound", createdAt, headline),
		meta: {
			ctwaReferral: {
				sourceType: "ad",
				sourceId: id,
				headline,
				firstSeenAt: createdAt,
			},
		},
	});

	it("does not add an inline box for the origin (first) ad — the top card covers it", () => {
		const model = buildMessageRenderModel([
			makeAdMessage("ad1", "2026-05-30T07:25:26Z", "Origin ad"),
			makeText("m2", "inbound", "2026-05-30T07:26:00Z"),
		]);

		expect(model.items.some((i) => i.kind === "ctwa-inline-attribution")).toBe(
			false,
		);
	});

	it("inserts an inline attribution box for the first ad when it re-enters an existing thread", () => {
		const model = buildMessageRenderModel([
			makeText("old-1", "inbound", "2026-05-13T06:06:22Z", "Tropea"),
			makeText("old-2", "outbound", "2026-05-13T09:54:04Z", "Le mando"),
			makeAdMessage(
				"ad-return",
				"2026-06-03T16:58:42Z",
				"Promo Last Minute Giugno in Puglia",
			),
		]);

		const kinds = model.items.map((i) => i.kind);
		const inlineIndex = kinds.indexOf("ctwa-inline-attribution");
		expect(inlineIndex).toBeGreaterThan(-1);
		expect(model.items[inlineIndex]).toMatchObject({
			kind: "ctwa-inline-attribution",
			messageId: "ad-return",
			referral: {
				sourceId: "ad-return",
				headline: "Promo Last Minute Giugno in Puglia",
			},
		});
		const nextMessage = model.items
			.slice(inlineIndex + 1)
			.find((i) => i.kind === "message");
		expect(nextMessage?.message.id).toBe("ad-return");
	});

	it("marks the standard Meta prefilled quote prompt even when Meta sends no referral payload", () => {
		const model = buildMessageRenderModel([
			makeText(
				"meta-prompt",
				"inbound",
				"2026-06-03T17:02:39Z",
				"Richiedi un preventivo o parla con un consulente di viaggi.",
			),
		]);

		expect(model.items[1]).toMatchObject({
			kind: "ctwa-inline-attribution",
			messageId: "meta-prompt",
			referral: {
				sourceType: "entrypoint_prompt",
				headline: "Messaggio precompilato Meta",
			},
		});
		expect(model.items[2]).toMatchObject({
			kind: "message",
			message: { id: "meta-prompt" },
		});
	});

	it("inserts an inline attribution box before each SUBSEQUENT ad re-entry", () => {
		const model = buildMessageRenderModel([
			makeAdMessage("ad1", "2026-05-30T07:25:26Z", "Origin ad"),
			makeText("m2", "inbound", "2026-05-30T08:00:00Z"),
			makeAdMessage("ad2", "2026-06-01T09:00:00Z", "Return ad"),
		]);

		const kinds = model.items.map((i) => i.kind);
		// The inline box sits immediately before the ad2 message row.
		const inlineIndex = kinds.indexOf("ctwa-inline-attribution");
		expect(inlineIndex).toBeGreaterThan(-1);
		const inline = model.items[inlineIndex];
		expect(inline).toMatchObject({
			kind: "ctwa-inline-attribution",
			messageId: "ad2",
			referral: { sourceId: "ad2", headline: "Return ad" },
		});
		const nextMessage = model.items
			.slice(inlineIndex + 1)
			.find((i) => i.kind === "message");
		expect(nextMessage?.message.id).toBe("ad2");
		// Exactly one inline box (origin ad1 is excluded).
		expect(kinds.filter((k) => k === "ctwa-inline-attribution")).toHaveLength(
			1,
		);
	});

	it("ignores referrals that ride outbound messages", () => {
		const outboundWithReferral: Message = {
			...makeText("o1", "outbound", "2026-06-01T09:00:00Z"),
			meta: { ctwaReferral: { sourceType: "ad", sourceId: "spoof" } },
		};
		const model = buildMessageRenderModel([
			makeAdMessage("ad1", "2026-05-30T07:25:26Z", "Origin ad"),
			outboundWithReferral,
		]);

		expect(model.items.some((i) => i.kind === "ctwa-inline-attribution")).toBe(
			false,
		);
	});

	it("computes message run boundaries once without requiring per-row index lookup", () => {
		const messages = [
			makeText("a", "inbound", "2026-04-22T10:00:00Z"),
			makeText("b", "inbound", "2026-04-22T10:01:00Z"),
			makeText("c", "inbound", "2026-04-22T10:08:00Z"),
			makeText("d", "outbound", "2026-04-22T10:09:00Z"),
			makeText("e", "outbound", "2026-04-22T10:10:00Z"),
		];

		const model = buildMessageRenderModel(messages, {
			now: new Date("2026-04-22T12:00:00Z"),
		});

		expect(
			model.items
				.filter((item) => item.kind === "message")
				.map((item) => [item.message.id, item.isRunStart, item.isRunEnd]),
		).toEqual([
			["a", true, false],
			["b", false, true],
			["c", true, true],
			["d", true, false],
			["e", false, true],
		]);
	});

	it("preserves date separators, image groups, lightbox media, and lookup order", () => {
		const messages = [
			makeText("t1", "inbound", "2026-05-04T09:00:00Z"),
			makeImage("i1", "inbound", "2026-05-04T10:00:00Z"),
			makeImage("i2", "inbound", "2026-05-04T10:00:20Z"),
			{
				...base,
				id: "v1",
				direction: "outbound",
				createdAt: "2026-05-05T11:00:00Z",
				media: { type: "video", url: "https://example.com/v1.mp4" },
			} as Message,
			{
				...base,
				id: "v1",
				direction: "outbound",
				body: "duplicate provider retry",
				createdAt: "2026-05-05T11:01:00Z",
			} as Message,
		];

		const model = buildMessageRenderModel(messages, {
			now: new Date("2026-05-24T12:00:00Z"),
		});

		expect(model.items.map((item) => item.kind)).toEqual([
			"date-separator",
			"message",
			"group",
			"date-separator",
			"message",
			"message",
		]);
		expect(
			model.items
				.filter((item) => item.kind === "date-separator")
				.map((item) => item.label),
		).toEqual(["May 4", "May 5"]);
		expect(model.lightboxItems.map((message) => message.id)).toEqual([
			"i1",
			"i2",
			"v1",
		]);
		expect(model.messageItemsById.get("t1")?.message.id).toBe("t1");
		const v1Items = model.items.filter(
			(
				item,
			): item is Extract<(typeof model.items)[number], { kind: "message" }> =>
				item.kind === "message" && item.message.id === "v1",
		);
		expect(v1Items.map((item) => [item.isRunStart, item.isRunEnd])).toEqual([
			[true, false],
			[false, true],
		]);
	});
});

describe("date separators", () => {
	it("inserts a separator before the first message and each later day without changing message order", () => {
		const msgs = [
			makeText("may-2", "inbound", "2026-05-02T23:50:00Z", "oldest"),
			makeText("may-4", "outbound", "2026-05-04T09:10:00Z", "middle"),
			makeText("may-4b", "inbound", "2026-05-04T12:00:00Z", "same day"),
			makeText("today", "inbound", "2026-05-24T08:30:00Z", "latest"),
		];

		const items = addDateSeparators(msgs, new Date("2026-05-24T12:00:00Z"));

		expect(items.map((item) => item.kind)).toEqual([
			"date-separator",
			"message",
			"date-separator",
			"message",
			"message",
			"date-separator",
			"message",
		]);
		expect(
			items
				.filter((item) => item.kind === "message")
				.map((item) => item.message.id),
		).toEqual(["may-2", "may-4", "may-4b", "today"]);
		expect(
			items
				.filter((item) => item.kind === "date-separator")
				.map((item) => item.label),
		).toEqual(["May 2", "May 4", "Today"]);
	});

	it("keeps image runs grouped inside a single date section", () => {
		const msgs = [
			makeImage("i1", "inbound", "2026-05-04T10:00:00Z"),
			makeImage("i2", "inbound", "2026-05-04T10:00:20Z"),
			makeImage("i3", "inbound", "2026-05-05T10:00:00Z"),
			makeImage("i4", "inbound", "2026-05-05T10:00:20Z"),
		];

		const items = addDateSeparators(
			groupMessages(msgs),
			new Date("2026-05-24T12:00:00Z"),
		);

		expect(items.map((item) => item.kind)).toEqual([
			"date-separator",
			"group",
			"date-separator",
			"group",
		]);
		expect(
			items
				.filter((item) => item.kind === "date-separator")
				.map((item) => item.label),
		).toEqual(["May 4", "May 5"]);
	});

	it("uses stable UTC day keys so separator boundaries do not vary by browser timezone", () => {
		expect(getMessageDateKey("2026-05-04T23:30:00Z")).toBe("2026-05-04");
		expect(getMessageDateKey("not-a-date")).toBe(null);
	});

	it("formats today, yesterday, same-year, and older date labels", () => {
		const now = new Date("2026-05-24T12:00:00Z");

		expect(formatMessageDateSeparator("2026-05-24T08:00:00Z", now)).toBe(
			"Today",
		);
		expect(formatMessageDateSeparator("2026-05-23T23:00:00Z", now)).toBe(
			"Yesterday",
		);
		expect(formatMessageDateSeparator("2026-05-04T09:00:00Z", now)).toBe(
			"May 4",
		);
		expect(formatMessageDateSeparator("2025-12-31T09:00:00Z", now)).toBe(
			"Dec 31, 2025",
		);
	});
});

describe("collectLightboxMedia", () => {
	it("filters to viewable media (image / sticker / video / audio) with a URL", () => {
		const msgs: Message[] = [
			makeText("t1", "inbound", "2026-04-22T10:00:00Z"),
			makeImage("i1", "inbound", "2026-04-22T10:00:10Z"),
			{
				...base,
				id: "d1",
				direction: "inbound",
				createdAt: "2026-04-22T10:00:20Z",
				media: { type: "document", url: "https://example.com/d1.pdf" },
			} as Message,
			{
				...base,
				id: "v1",
				direction: "inbound",
				createdAt: "2026-04-22T10:00:30Z",
				media: { type: "video", url: "https://example.com/v1.mp4" },
			} as Message,
			{
				...base,
				id: "noUrl",
				direction: "inbound",
				createdAt: "2026-04-22T10:00:40Z",
				media: { type: "image" },
			} as Message,
		];
		const out = collectLightboxMedia(msgs);
		expect(out.map((m) => m.id)).toEqual(["i1", "v1"]);
	});
});

// --- Reaction folding + quoted replies -----------------------------------

const makeMsg = (
	id: string,
	direction: Message["direction"],
	createdAt: string,
	overrides: Partial<Message> = {},
): Message => ({
	...base,
	id,
	direction,
	createdAt,
	...overrides,
});

const messageItem = (
	model: ReturnType<typeof buildMessageRenderModel>,
	id: string,
) => model.messageItemsById.get(id);

describe("buildMessageRenderModel — reaction folding", () => {
	it("folds a reaction onto its target by providerMessageId and removes the reaction row", () => {
		const target = makeMsg("m1", "outbound", "2026-04-22T10:00:00Z", {
			providerMessageId: "wamid.1",
			body: "Hello",
		});
		const reaction = makeMsg("r1", "inbound", "2026-04-22T10:00:30Z", {
			body: "[reaction] 👍",
			meta: { reactionTargetProviderMessageId: "wamid.1", reactionEmoji: "👍" },
		});
		const model = buildMessageRenderModel([target, reaction]);

		// reaction row is gone from the rendered items…
		expect(model.messageItemsById.has("r1")).toBe(false);
		// …and the badge is attached to the target.
		expect(messageItem(model, "m1")?.reactions).toEqual([
			{ emoji: "👍", direction: "inbound", createdAt: "2026-04-22T10:00:30Z" },
		]);
	});

	it("drops the badge when the reaction was removed (empty emoji)", () => {
		const target = makeMsg("m1", "outbound", "2026-04-22T10:00:00Z", {
			providerMessageId: "wamid.1",
		});
		const removed = makeMsg("r1", "inbound", "2026-04-22T10:00:30Z", {
			body: "[reaction]",
			meta: { reactionTargetProviderMessageId: "wamid.1", reactionEmoji: "" },
		});
		const model = buildMessageRenderModel([target, removed]);

		expect(model.messageItemsById.has("r1")).toBe(false);
		expect(messageItem(model, "m1")?.reactions).toBeUndefined();
	});

	it("keeps only the latest reaction per direction", () => {
		const target = makeMsg("m1", "outbound", "2026-04-22T10:00:00Z", {
			providerMessageId: "wamid.1",
		});
		const first = makeMsg("r1", "inbound", "2026-04-22T10:00:10Z", {
			meta: { reactionTargetProviderMessageId: "wamid.1", reactionEmoji: "👍" },
		});
		const second = makeMsg("r2", "inbound", "2026-04-22T10:00:40Z", {
			meta: { reactionTargetProviderMessageId: "wamid.1", reactionEmoji: "❤️" },
		});
		const model = buildMessageRenderModel([target, first, second]);

		expect(messageItem(model, "m1")?.reactions).toEqual([
			{ emoji: "❤️", direction: "inbound", createdAt: "2026-04-22T10:00:40Z" },
		]);
	});

	it("keeps an orphan reaction (target outside the window) as its own item", () => {
		const orphan = makeMsg("r1", "inbound", "2026-04-22T10:00:30Z", {
			body: "[reaction] 👍",
			meta: {
				reactionTargetProviderMessageId: "wamid.missing",
				reactionEmoji: "👍",
			},
		});
		const model = buildMessageRenderModel([orphan]);

		expect(model.messageItemsById.has("r1")).toBe(true);
	});

	it("recomputes run boundaries over the post-fold list", () => {
		// A and C are same-direction/author within the run window; the interior
		// reaction must not break their run once it is folded out.
		const a = makeMsg("a", "outbound", "2026-04-22T10:00:00Z", {
			providerMessageId: "wamid.a",
			body: "first",
		});
		const reaction = makeMsg("r1", "inbound", "2026-04-22T10:00:30Z", {
			meta: { reactionTargetProviderMessageId: "wamid.a", reactionEmoji: "👍" },
		});
		const c = makeMsg("c", "outbound", "2026-04-22T10:01:00Z", {
			providerMessageId: "wamid.c",
			body: "second",
		});
		const model = buildMessageRenderModel([a, reaction, c]);

		expect(messageItem(model, "a")?.isRunStart).toBe(true);
		expect(messageItem(model, "a")?.isRunEnd).toBe(false);
		expect(messageItem(model, "c")?.isRunStart).toBe(false);
		expect(messageItem(model, "c")?.isRunEnd).toBe(true);
	});
});

describe("buildMessageRenderModel — quoted replies", () => {
	it("resolves a quoted preview from the target in the window", () => {
		const quoted = makeMsg("q", "outbound", "2026-04-22T10:00:00Z", {
			providerMessageId: "wamid.q",
			authorLabel: "Operator",
			body: "Original question",
		});
		const reply = makeMsg("rep", "inbound", "2026-04-22T10:01:00Z", {
			body: "My answer",
			meta: { quotedProviderMessageId: "wamid.q" },
		});
		const model = buildMessageRenderModel([quoted, reply]);

		expect(messageItem(model, "rep")?.quotedPreview).toEqual({
			authorLabel: "Operator",
			body: "Original question",
			direction: "outbound",
		});
	});

	it("returns null preview when the quoted target is outside the window", () => {
		const reply = makeMsg("rep", "inbound", "2026-04-22T10:01:00Z", {
			body: "My answer",
			meta: { quotedProviderMessageId: "wamid.gone" },
		});
		const model = buildMessageRenderModel([reply]);

		expect(messageItem(model, "rep")?.quotedPreview).toBeNull();
	});

	it("leaves quotedPreview undefined for non-reply messages", () => {
		const plain = makeMsg("p", "inbound", "2026-04-22T10:01:00Z", {
			body: "just a message",
		});
		const model = buildMessageRenderModel([plain]);

		expect(messageItem(model, "p")?.quotedPreview).toBeUndefined();
	});
});
