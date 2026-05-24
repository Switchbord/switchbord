import type { Template } from "@repo/domain";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TemplateVariablesDialog } from "./template-variables-dialog";

class ResizeObserverStub {
	observe() {}
	unobserve() {}
	disconnect() {}
}

beforeAll(() => {
	vi.stubGlobal("ResizeObserver", ResizeObserverStub);
	if (typeof Element !== "undefined" && !Element.prototype.scrollIntoView) {
		Element.prototype.scrollIntoView = function noop() {};
	}
});

const imageHeaderTemplate: Template = {
	id: "tpl-image",
	name: "futura_photo_prompt",
	category: "marketing",
	locale: "it",
	status: "approved",
	variables: [],
	preview: "Ciao, vuoi informazioni?",
	lastSyncedAt: new Date().toISOString(),
	components: [
		{
			type: "HEADER",
			format: "IMAGE",
			example: { header_handle: ["approval-handle"] },
		},
		{ type: "BODY", text: "Ciao, vuoi informazioni?" },
	],
};

describe("TemplateVariablesDialog", () => {
	beforeEach(() => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () =>
				Response.json({
					assets: [
						{
							id: "asset-1",
							file_name: "Futura1.jpeg",
							public_url: "https://cdn.example.com/Futura1.jpeg",
							thumb_url: null,
							content_type: "image/jpeg",
							file_size_bytes: 1234,
							asset_type: "image",
							created_at: new Date().toISOString(),
						},
					],
				}),
			),
		);
	});

	it("requires and includes a send-time image header component", async () => {
		const onConfirm = vi.fn();
		render(
			<TemplateVariablesDialog
				isSending={false}
				onConfirm={onConfirm}
				onOpenChange={vi.fn()}
				open
				template={imageHeaderTemplate}
			/>,
		);

		expect(screen.getByText("Send-time image")).toBeTruthy();
		expect(
			screen
				.getByRole("button", { name: "Send template" })
				.hasAttribute("disabled"),
		).toBe(true);

		fireEvent.click(screen.getByRole("button", { name: "Choose image" }));
		await screen.findByTitle("Futura1.jpeg");
		fireEvent.click(screen.getByTitle("Futura1.jpeg"));

		await waitFor(() =>
			expect(
				screen
					.getByRole("button", { name: "Send template" })
					.hasAttribute("disabled"),
			).toBe(false),
		);
		fireEvent.click(screen.getByRole("button", { name: "Send template" }));

		expect(onConfirm).toHaveBeenCalledWith(
			expect.objectContaining({
				headerImageUrl: "https://cdn.example.com/Futura1.jpeg",
				templateComponents: [
					{
						type: "header",
						parameters: [
							{
								type: "image",
								image: { link: "https://cdn.example.com/Futura1.jpeg" },
							},
						],
					},
				],
			}),
		);
	});

	it("defaults the send-time image to the approved template sample URL", async () => {
		const onConfirm = vi.fn();
		render(
			<TemplateVariablesDialog
				isSending={false}
				onConfirm={onConfirm}
				onOpenChange={vi.fn()}
				open
				template={{
					...imageHeaderTemplate,
					components: [
						{
							type: "HEADER",
							format: "IMAGE",
							example: {
								header_handle: ["approval-handle"],
								header_url: ["https://cdn.example.com/Futura1.jpeg"],
							},
						},
						{ type: "BODY", text: "Ciao, vuoi informazioni?" },
					],
				}}
			/>,
		);

		expect(
			screen.getAllByAltText("Selected template header").length,
		).toBeGreaterThan(0);
		expect(
			screen
				.getByRole("button", { name: "Send template" })
				.hasAttribute("disabled"),
		).toBe(false);

		fireEvent.click(screen.getByRole("button", { name: "Send template" }));

		expect(onConfirm).toHaveBeenCalledWith(
			expect.objectContaining({
				templateComponents: [
					{
						type: "header",
						parameters: [
							{
								type: "image",
								image: { link: "https://cdn.example.com/Futura1.jpeg" },
							},
						],
					},
				],
			}),
		);
	});
});
