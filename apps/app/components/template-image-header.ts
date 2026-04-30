import type { Template } from "@repo/domain";
import type { TemplateComponent } from "@repo/whatsapp";

export type ImageHeaderReference =
	| { readonly kind: "id"; readonly id: string }
	| { readonly kind: "link"; readonly link: string };

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

export const getImageHeaderComponent = (
	template: Pick<Template, "components">,
): Record<string, unknown> | undefined => {
	const components = Array.isArray(template.components)
		? (template.components as readonly Record<string, unknown>[])
		: [];
	return components.find((component) => {
		const type =
			typeof component.type === "string" ? component.type.toUpperCase() : "";
		const format =
			typeof component.format === "string"
				? component.format.toUpperCase()
				: "";
		return type === "HEADER" && format === "IMAGE";
	});
};

export const templateRequiresImageHeader = (
	template: Pick<Template, "components">,
): boolean => getImageHeaderComponent(template) !== undefined;

export const buildImageHeaderTemplateComponent = (
	reference: ImageHeaderReference | undefined,
): TemplateComponent => {
	if (!reference) {
		throw new Error("image_header_reference_required");
	}
	if (reference.kind === "id" && reference.id.trim().length === 0) {
		throw new Error("image_header_reference_required");
	}
	if (reference.kind === "link" && reference.link.trim().length === 0) {
		throw new Error("image_header_reference_required");
	}

	return {
		type: "header",
		parameters: [
			{
				type: "image",
				image:
					reference.kind === "id"
						? { id: reference.id }
						: { link: reference.link },
			},
		],
	};
};

export const extractImageHeaderHandle = (
	template: Pick<Template, "components">,
): string | undefined => {
	const header = getImageHeaderComponent(template);
	const example = header?.example;
	if (!isObject(example)) {
		return undefined;
	}
	const headerHandle = example.header_handle;
	return Array.isArray(headerHandle) && typeof headerHandle[0] === "string"
		? headerHandle[0]
		: undefined;
};

export const extractImageHeaderSampleUrl = (
	template: Pick<Template, "components">,
): string | undefined => {
	const header = getImageHeaderComponent(template);
	const example = header?.example;
	if (!isObject(example)) {
		return undefined;
	}
	const headerUrl = example.header_url;
	const value = Array.isArray(headerUrl) ? headerUrl[0] : undefined;
	return typeof value === "string" && value.trim().length > 0
		? value
		: undefined;
};
