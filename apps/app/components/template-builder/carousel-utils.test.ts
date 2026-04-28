import type { CarouselComponent } from "@repo/domain";
import { describe, expect, it } from "vitest";
import {
	applyCarouselCardUpdate,
	extractBodyPreview,
	extractVariablesFromBuilderTemplate,
} from "./template-mapper";

const carousel = (): CarouselComponent => ({
	type: "CAROUSEL",
	cards: [
		{
			components: [
				{ type: "HEADER", format: "IMAGE" },
				{ type: "BODY", text: "Card one {{2}}" },
				{
					type: "BUTTONS",
					buttons: [
						{ type: "QUICK_REPLY", text: "Info 1" },
						{ type: "URL", text: "Open 1", url: "https://one.example/{{3}}" },
					],
				},
			],
		},
		{
			components: [
				{ type: "HEADER", format: "IMAGE" },
				{ type: "BODY", text: "Card two {{4}}" },
				{
					type: "BUTTONS",
					buttons: [
						{ type: "QUICK_REPLY", text: "Info 2" },
						{ type: "URL", text: "Open 2", url: "https://two.example/{{5}}" },
					],
				},
			],
		},
	],
});

describe("carousel builder utilities", () => {
	it("extracts nested carousel variables and falls back to first card body preview", () => {
		const components = [{ type: "BODY" as const, text: "" }, carousel()];

		expect(extractBodyPreview(components)).toBe("Card one {{2}}");
		expect(extractVariablesFromBuilderTemplate(components)).toEqual([
			"{{2}}",
			"{{3}}",
			"{{4}}",
			"{{5}}",
		]);
	});

	it("preserves surviving per-card button values when a non-tail button is removed", () => {
		const value = carousel();
		const editedCard = {
			components: [
				{ type: "HEADER" as const, format: "IMAGE" as const },
				{ type: "BODY" as const, text: "Card one {{2}}" },
				{
					type: "BUTTONS" as const,
					buttons: [
						{
							type: "URL" as const,
							text: "Open 1 edited",
							url: "https://one-edited.example/{{3}}",
						},
					],
				},
			],
		};

		const next = applyCarouselCardUpdate(value, 0, editedCard);
		const secondButtons = next.cards[1].components.find(
			(component) => component.type === "BUTTONS",
		)?.buttons;

		expect(secondButtons).toEqual([
			{ type: "URL", text: "Open 2", url: "https://two.example/{{5}}" },
		]);
	});

	it("preserves the matching survivor when duplicate button types lose a non-tail button", () => {
		const value: CarouselComponent = {
			type: "CAROUSEL",
			cards: [
				{
					components: [
						{ type: "HEADER", format: "IMAGE" },
						{ type: "BODY", text: "One" },
						{
							type: "BUTTONS",
							buttons: [
								{
									type: "URL",
									text: "First 1",
									url: "https://one-first.example",
								},
								{
									type: "URL",
									text: "Second 1",
									url: "https://one-second.example",
								},
							],
						},
					],
				},
				{
					components: [
						{ type: "HEADER", format: "IMAGE" },
						{ type: "BODY", text: "Two" },
						{
							type: "BUTTONS",
							buttons: [
								{
									type: "URL",
									text: "First 2",
									url: "https://two-first.example",
								},
								{
									type: "URL",
									text: "Second 2",
									url: "https://two-second.example",
								},
							],
						},
					],
				},
			],
		};

		const next = applyCarouselCardUpdate(value, 0, {
			components: [
				{ type: "HEADER", format: "IMAGE" },
				{ type: "BODY", text: "One" },
				{
					type: "BUTTONS",
					buttons: [
						{
							type: "URL",
							text: "Second 1 edited",
							url: "https://one-second-edited.example",
						},
					],
				},
			],
		});

		const secondButtons = next.cards[1].components.find(
			(component) => component.type === "BUTTONS",
		)?.buttons;
		expect(secondButtons).toEqual([
			{ type: "URL", text: "Second 2", url: "https://two-second.example" },
		]);
	});

	it("clears header examples when changing carousel card media type", () => {
		const value: CarouselComponent = {
			type: "CAROUSEL",
			cards: [
				{
					components: [
						{
							type: "HEADER",
							format: "IMAGE",
							example: { header_handle: ["image-handle"] },
						},
						{ type: "BODY", text: "One" },
						{ type: "BUTTONS", buttons: [] },
					],
				},
				{
					components: [
						{
							type: "HEADER",
							format: "IMAGE",
							example: { header_handle: ["other-image-handle"] },
						},
						{ type: "BODY", text: "Two" },
						{ type: "BUTTONS", buttons: [] },
					],
				},
			],
		};

		const next = applyCarouselCardUpdate(value, 0, {
			components: [
				{
					type: "HEADER",
					format: "VIDEO",
					example: { header_handle: ["video-handle"] },
				},
				{ type: "BODY", text: "One" },
				{ type: "BUTTONS", buttons: [] },
			],
		});

		const firstHeader = next.cards[0].components.find(
			(component) => component.type === "HEADER",
		);
		const secondHeader = next.cards[1].components.find(
			(component) => component.type === "HEADER",
		);
		expect(firstHeader).toEqual({ type: "HEADER", format: "VIDEO" });
		expect(secondHeader).toEqual({ type: "HEADER", format: "VIDEO" });
	});
});
