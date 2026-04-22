import type { Message } from "@repo/domain";
import { describe, expect, it } from "vitest";
import { collectLightboxMedia, groupMessages } from "./media-grouping";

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
