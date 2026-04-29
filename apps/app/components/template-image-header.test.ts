import type { Template } from "@repo/domain";
import { describe, expect, it } from "vitest";
import {
	buildImageHeaderTemplateComponent,
	extractImageHeaderHandle,
	templateRequiresImageHeader,
} from "./template-image-header";

const imageHeaderTemplate: Pick<Template, "components"> = {
	components: [
		{
			type: "HEADER",
			format: "IMAGE",
			example: { header_handle: ["sample-header-handle"] },
		},
		{ type: "BODY", text: "Ciao {{1}}" },
	],
};

describe("template image header helpers", () => {
	it("detects IMAGE header templates and extracts the approval handle", () => {
		expect(templateRequiresImageHeader(imageHeaderTemplate)).toBe(true);
		expect(extractImageHeaderHandle(imageHeaderTemplate)).toBe(
			"sample-header-handle",
		);
	});

	it("builds send-time image header components from a Meta media id", () => {
		expect(
			buildImageHeaderTemplateComponent({ kind: "id", id: "2438598959997014" }),
		).toEqual({
			type: "header",
			parameters: [
				{
					type: "image",
					image: { id: "2438598959997014" },
				},
			],
		});
	});

	it("builds send-time image header components from a public image link", () => {
		expect(
			buildImageHeaderTemplateComponent({
				kind: "link",
				link: "https://cdn.example.com/futura.jpg",
			}),
		).toEqual({
			type: "header",
			parameters: [
				{
					type: "image",
					image: { link: "https://cdn.example.com/futura.jpg" },
				},
			],
		});
	});

	it("requires a runtime image reference for IMAGE header template sends", () => {
		expect(() => buildImageHeaderTemplateComponent(undefined)).toThrow(
			"image_header_reference_required",
		);
	});
});
