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
	CarouselCard,
	CarouselComponent,
	ParameterFormat,
	WaButton,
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

	const walk = (
		comps: ReadonlyArray<WaComponent | CarouselCard["components"][number]>,
	) => {
		for (const c of comps) {
			if ("text" in c && typeof c.text === "string") {
				const matches = c.text.matchAll(/\{\{([^}]+)\}\}/g);
				for (const m of matches) variables.add(`{{${m[1]}}}`);
			}
			if (c.type === "CAROUSEL") {
				for (const card of c.cards) {
					walk(card.components);
				}
			}
			if ("buttons" in c && Array.isArray(c.buttons)) {
				for (const button of c.buttons) {
					if ("url" in button && typeof button.url === "string") {
						for (const m of button.url.matchAll(/\{\{([^}]+)\}\}/g)) {
							variables.add(`{{${m[1]}}}`);
						}
					}
				}
			}
		}
	};

	walk(components);
	return [...variables].sort((a, b) => {
		const aNum = Number(a.match(/\d+/)?.[0] ?? Number.MAX_SAFE_INTEGER);
		const bNum = Number(b.match(/\d+/)?.[0] ?? Number.MAX_SAFE_INTEGER);
		return aNum - bNum;
	});
};

const firstCarouselCardBody = (components: WaComponent[]): string => {
	const carousel = components.find((c) => c.type === "CAROUSEL");
	const cardBody = carousel?.cards[0]?.components.find(
		(c) => c.type === "BODY",
	);
	return typeof cardBody?.text === "string" ? cardBody.text : "";
};

export const extractBodyPreview = (components: WaComponent[]): string => {
	const body = components.find((c) => c.type === "BODY");
	if (body && "text" in body && body.text.trim().length > 0) {
		return body.text;
	}

	// Fallback to first carousel card body if main body is empty/missing.
	return firstCarouselCardBody(components);
};

const stripHeaderExampleIfFormatChanged = <
	T extends CarouselCard["components"][number],
>(
	component: T,
	format: "IMAGE" | "VIDEO",
	previousFormat?: "IMAGE" | "VIDEO",
): T => {
	if (previousFormat && previousFormat !== format) {
		const { example: _example, ...rest } = component;
		return { ...rest, format } as T;
	}
	return { ...component, format };
};

const isSameButtonShape = (a: WaButton | undefined, b: WaButton): boolean =>
	a?.type === b.type;

const buttonComparableFields = (button: WaButton): string[] => {
	switch (button.type) {
		case "URL":
			return [button.text, button.url];
		case "PHONE_NUMBER":
			return [button.text, button.phone_number];
		case "QUICK_REPLY":
			return [button.text];
		default:
			return [];
	}
};

const findBestSurvivingButtonIndex = (
	previousEditedButtons: WaButton[],
	nextButton: WaButton,
	searchFrom: number,
): number => {
	const candidates = previousEditedButtons
		.map((button, index) => ({ button, index }))
		.filter(
			({ button, index }) =>
				index >= searchFrom && isSameButtonShape(button, nextButton),
		);

	if (candidates.length === 0) return -1;
	if (candidates.length === 1) return candidates[0].index;

	const nextFields = buttonComparableFields(nextButton);
	let best = { index: candidates[0].index, score: -1 };
	for (const candidate of candidates) {
		const candidateFields = buttonComparableFields(candidate.button);
		const score = candidateFields.reduce(
			(total, field, index) =>
				total + (field && field === nextFields[index] ? 1 : 0),
			0,
		);
		if (score > best.score || (score === best.score && score === 0)) {
			best = { index: candidate.index, score };
		}
	}
	return best.index;
};

const reconcileButtons = (
	existingButtons: WaButton[],
	nextButtons: WaButton[],
	previousEditedButtons: WaButton[],
): WaButton[] => {
	let previousSearchStart = 0;

	return nextButtons.map((nextButton) => {
		const survivorIndex = findBestSurvivingButtonIndex(
			previousEditedButtons,
			nextButton,
			previousSearchStart,
		);
		if (survivorIndex >= 0) {
			previousSearchStart = survivorIndex + 1;
			const existingButton = existingButtons[survivorIndex];
			if (isSameButtonShape(existingButton, nextButton)) {
				return existingButton;
			}
		}

		return nextButton;
	});
};

const normalizeEditedCardHeader = (
	card: CarouselCard,
	previousFormat?: "IMAGE" | "VIDEO",
): CarouselCard => ({
	...card,
	components: card.components.map((component) => {
		if (component.type === "HEADER" && component.format) {
			return stripHeaderExampleIfFormatChanged(
				component,
				component.format,
				previousFormat,
			);
		}
		return component;
	}),
});

export const applyCarouselCardUpdate = (
	value: CarouselComponent,
	idx: number,
	next: CarouselCard,
): CarouselComponent => {
	const currentCard = value.cards[idx];
	if (!currentCard) return value;

	const currentHeader = currentCard.components.find((c) => c.type === "HEADER");
	const nextHeader = next.components.find((c) => c.type === "HEADER");
	const currentButtons = currentCard.components.find(
		(c) => c.type === "BUTTONS",
	);
	const nextButtons = next.components.find((c) => c.type === "BUTTONS");

	const structureChanged =
		currentHeader?.format !== nextHeader?.format ||
		currentButtons?.buttons?.length !== nextButtons?.buttons?.length ||
		currentButtons?.buttons?.some(
			(b, i) => b.type !== nextButtons?.buttons?.[i]?.type,
		);

	const normalizedNext = normalizeEditedCardHeader(next, currentHeader?.format);

	if (!structureChanged) {
		return {
			...value,
			cards: value.cards.map((card, i) => (i === idx ? normalizedNext : card)),
		};
	}

	return {
		...value,
		cards: value.cards.map((card, i) => {
			if (i === idx) return normalizedNext;

			return {
				...card,
				components: card.components.map((component) => {
					if (component.type === "HEADER" && nextHeader?.format) {
						return stripHeaderExampleIfFormatChanged(
							component,
							nextHeader.format,
							currentHeader?.format,
						);
					}
					if (component.type === "BUTTONS" && nextButtons?.buttons) {
						return {
							...component,
							buttons: reconcileButtons(
								component.buttons ?? [],
								nextButtons.buttons,
								currentButtons?.buttons ?? [],
							),
						};
					}
					return component;
				}),
			};
		}),
	};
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
