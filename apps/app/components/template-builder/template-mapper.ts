/**
 * Mapping between the Switchbord DB `templates` row and the builder-side
 * `WaTemplate` model.
 *
 * The DB uses lowercase category/status enums ('marketing'|'utility'|...,
 * 'draft'|'pending_approval'|...); the builder uses Meta's uppercase values
 * ('MARKETING'|..., 'PENDING'|...). We also store the WhatsApp `components`
 * array verbatim in the `components` jsonb column.
 */

import type {
	ParameterFormat,
	WaComponent,
	WaTemplate,
	WaTemplateCategory,
	WaTemplateStatus,
} from "@repo/domain";

export interface BuilderTemplate extends WaTemplate {
	/** optional parameter_format column (may not exist pre-migration). */
	parameterFormat: ParameterFormat;
}

// biome-ignore lint/suspicious/noExplicitAny: templates rows are loosely typed due to jsonb.
type TemplateRow = any;

export const categoryDbToWa = (
	v: string | null | undefined,
): WaTemplateCategory => {
	switch ((v ?? "").toLowerCase()) {
		case "marketing":
			return "MARKETING";
		case "authentication":
			return "AUTHENTICATION";
		default:
			return "UTILITY";
	}
};

export const categoryWaToDb = (
	v: WaTemplateCategory,
): "marketing" | "utility" | "authentication" => {
	switch (v) {
		case "MARKETING":
			return "marketing";
		case "AUTHENTICATION":
			return "authentication";
		default:
			return "utility";
	}
};

export const statusDbToWa = (
	v: string | null | undefined,
): WaTemplateStatus => {
	switch ((v ?? "").toLowerCase()) {
		case "approved":
			return "APPROVED";
		case "pending_approval":
			return "PENDING";
		case "rejected":
			return "REJECTED";
		case "paused":
			return "PAUSED";
		case "disabled":
			return "DISABLED";
		default:
			return "PENDING";
	}
};

export const statusWaToDb = (
	v: WaTemplateStatus,
):
	| "draft"
	| "pending_approval"
	| "approved"
	| "rejected"
	| "paused"
	| "disabled" => {
	switch (v) {
		case "APPROVED":
			return "approved";
		case "PENDING":
		case "IN_APPEAL":
			return "pending_approval";
		case "REJECTED":
			return "rejected";
		case "PAUSED":
			return "paused";
		case "DISABLED":
		case "DELETED":
		case "PENDING_DELETION":
			return "disabled";
		default:
			return "draft";
	}
};

export const rowToBuilderTemplate = (row: TemplateRow): BuilderTemplate => {
	const rawComponents = Array.isArray(row.components) ? row.components : [];
	return {
		id: row.id,
		metaId: row.meta_template_id ?? undefined,
		name: row.name ?? "",
		language: row.locale ?? "en_US",
		category: categoryDbToWa(row.category),
		parameterFormat: row.parameter_format === "NAMED" ? "NAMED" : "POSITIONAL",
		status: row.status === "draft" ? "PENDING" : statusDbToWa(row.status),
		rejectionReason: row.rejection_reason ?? undefined,
		components: rawComponents as WaComponent[],
		createdAt: (row.created_at as string) ?? new Date().toISOString(),
		updatedAt: (row.updated_at as string) ?? new Date().toISOString(),
	};
};

export const extractVariablesFromBuilderTemplate = (
	components: WaComponent[],
): string[] => {
	const variables = new Set<string>();

	const walk = (comps: WaComponent[]) => {
		for (const c of comps) {
			if ("text" in c && typeof c.text === "string") {
				const matches = c.text.matchAll(/\{\{([^}]+)\}\}/g);
				for (const m of matches) variables.add(`{{${m[1]}}}`);
			}
			if (c.type === "CAROUSEL" && "cards" in c) {
				for (const card of c.cards) {
					walk(card.components as WaComponent[]);
				}
			}
		}
	};

	walk(components);
	return [...variables];
};

export const extractBodyPreview = (components: WaComponent[]): string => {
	const body = components.find((c) => c.type === "BODY");
	if (body && "text" in body) return body.text;

	// Fallback to first carousel card body if main body is empty/missing
	const carousel = components.find((c) => c.type === "CAROUSEL");
	if (carousel && "cards" in carousel && carousel.cards[0]) {
		const cardBody = carousel.cards[0].components.find(
			(c) => c.type === "BODY",
		);
		if (cardBody && "text" in cardBody && typeof cardBody.text === "string") {
			return cardBody.text;
		}
	}

	return "";
};

export const createEmptyTemplate = (): BuilderTemplate => ({
	id: "",
	name: "",
	language: "en_US",
	category: "UTILITY",
	parameterFormat: "POSITIONAL",
	status: "PENDING",
	components: [
		{
			type: "BODY",
			text: "",
		},
	],
	createdAt: new Date().toISOString(),
	updatedAt: new Date().toISOString(),
});
