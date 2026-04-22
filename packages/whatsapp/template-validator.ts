// ---------------------------------------------------------------------------
// packages/whatsapp/template-validator.ts (BORD-335)
// ---------------------------------------------------------------------------
//
// Client-side pre-submit validator for Meta Graph API message templates.
// Mirrors the structural rules Meta enforces at submit-time so we can fail
// fast without a network round-trip and surface actionable errors to the
// operator before we ever POST /{waba}/message_templates.
//
// Source of rules: /tmp/wa-template-rejection-research.md §2.
// ---------------------------------------------------------------------------

import type { MetaTemplateCreateInput } from "./templates";

export type ValidationErrorCode =
	| "name_regex"
	| "name_too_long"
	| "leading_variable"
	| "trailing_variable"
	| "adjacent_variables"
	| "missing_example"
	| "example_count_mismatch"
	| "numeric_only_example"
	| "sequential_numbering"
	| "body_too_long"
	| "body_missing"
	| "header_too_long"
	| "footer_too_long"
	| "footer_has_variables"
	| "button_text_too_long"
	| "button_count_exceeded"
	| "button_type_limit"
	| "component_ordering"
	| "params_words_ratio";

export interface ValidationError {
	readonly field: string;
	readonly code: ValidationErrorCode;
	readonly message: string;
	readonly docsUrl?: string;
}

export type ValidationResult =
	| { readonly ok: true }
	| { readonly ok: false; readonly errors: ReadonlyArray<ValidationError> };

const DOCS_BASE = "https://docs.switchbord.ai/whatsapp/template-rules";

const NAME_REGEX = /^[a-z][a-z0-9_]{0,511}$/;
const PLACEHOLDER_GLOBAL = /\{\{(\d+)\}\}/g;
const LEADING_VAR_REGEX = /^\s*\{\{\d+\}\}/;
const TRAILING_VAR_REGEX = /\{\{\d+\}\}\s*[.!?]*\s*$/;
// Two placeholders with at most a few non-alphanumeric chars between them
const ADJACENT_VARS_REGEX = /\{\{\d+\}\}[^A-Za-zÀ-ÿ0-9]{0,3}\{\{\d+\}\}/;
// "realistic" example must contain at least one alphabetic char (incl. accents)
const HAS_ALPHA_REGEX = /[a-zA-ZÀ-ɏ]/;

const BODY_MAX = 1024;
const HEADER_MAX = 60;
const FOOTER_MAX = 60;
const BUTTON_TEXT_MAX = 25;
const BUTTON_TOTAL_MAX = 10;
const BUTTON_QUICK_REPLY_MAX = 3;
const BUTTON_URL_MAX = 2;
const BUTTON_PHONE_MAX = 1;

interface Component {
	type?: string;
	format?: string;
	text?: string;
	buttons?: ComponentButton[];
	example?: {
		header_text?: unknown[];
		body_text?: unknown[][];
	};
}

interface ComponentButton {
	type?: string;
	text?: string;
	url?: string;
	phone_number?: string;
}

const extractVarIndices = (text: string): number[] => {
	const indices: number[] = [];
	for (const m of text.matchAll(PLACEHOLDER_GLOBAL)) {
		const n = Number(m[1]);
		if (!Number.isNaN(n)) indices.push(n);
	}
	return indices;
};

const uniqueSorted = (xs: readonly number[]): number[] =>
	Array.from(new Set(xs)).sort((a, b) => a - b);

const pushErr = (
	errors: ValidationError[],
	field: string,
	code: ValidationErrorCode,
	message: string,
) => {
	errors.push({ field, code, message, docsUrl: `${DOCS_BASE}#${code}` });
};

const validateName = (name: string, errors: ValidationError[]): void => {
	if (name.length > 512) {
		pushErr(
			errors,
			"name",
			"name_too_long",
			`Template name must be ≤ 512 characters (got ${name.length}).`,
		);
	}
	if (!NAME_REGEX.test(name)) {
		pushErr(
			errors,
			"name",
			"name_regex",
			`Template name must start with a lowercase letter and contain only lowercase letters, digits, and underscores (got "${name}").`,
		);
	}
};

const validateBody = (
	comp: Component,
	index: number,
	errors: ValidationError[],
): void => {
	const field = `components[${index}]`;
	const text = comp.text ?? "";

	if (text.length === 0) {
		pushErr(
			errors,
			`${field}.text`,
			"body_missing",
			"BODY component requires non-empty text.",
		);
		return;
	}
	if (text.length > BODY_MAX) {
		pushErr(
			errors,
			`${field}.text`,
			"body_too_long",
			`Body text must be ≤ ${BODY_MAX} characters (got ${text.length}).`,
		);
	}

	const indices = extractVarIndices(text);
	const sortedUnique = uniqueSorted(indices);

	if (LEADING_VAR_REGEX.test(text)) {
		pushErr(
			errors,
			`${field}.text`,
			"leading_variable",
			"Body text cannot begin with a variable parameter. Prepend static text (e.g. a greeting).",
		);
	}
	if (TRAILING_VAR_REGEX.test(text)) {
		pushErr(
			errors,
			`${field}.text`,
			"trailing_variable",
			"Body text cannot end with a variable parameter. Append static text after the last variable.",
		);
	}
	if (ADJACENT_VARS_REGEX.test(text)) {
		pushErr(
			errors,
			`${field}.text`,
			"adjacent_variables",
			"Variable parameters cannot be next to each other. Put at least one word of static text between them.",
		);
	}

	// Sequential numbering: must be [1, 2, ..., N] with no gaps
	if (sortedUnique.length > 0) {
		const expected = sortedUnique.map((_, i) => i + 1);
		const sequential =
			sortedUnique.length === expected.length &&
			sortedUnique.every((v, i) => v === expected[i]);
		if (!sequential) {
			pushErr(
				errors,
				`${field}.text`,
				"sequential_numbering",
				`Variable parameters must be numbered sequentially starting at {{1}} (got {{${sortedUnique.join("}}, {{")}}}).`,
			);
		}
	}

	// params / words ratio
	const words = text.split(/\s+/).filter((w) => w.length > 0);
	if (sortedUnique.length > 0) {
		if (words.length < 5) {
			pushErr(
				errors,
				`${field}.text`,
				"params_words_ratio",
				`Body with variables should have at least 5 words of context (got ${words.length}).`,
			);
		} else if (sortedUnique.length / words.length > 0.2) {
			pushErr(
				errors,
				`${field}.text`,
				"params_words_ratio",
				`Too many variables for the body length — max 1 variable per 5 words (got ${sortedUnique.length} variables / ${words.length} words).`,
			);
		}
	}

	// Example validation
	const bodyExample = comp.example?.body_text?.[0];
	if (sortedUnique.length > 0) {
		if (!Array.isArray(bodyExample)) {
			pushErr(
				errors,
				`${field}.example.body_text`,
				"missing_example",
				"BODY with variables must include example.body_text as [[value1, value2, ...]].",
			);
		} else if (bodyExample.length !== sortedUnique.length) {
			pushErr(
				errors,
				`${field}.example.body_text`,
				"example_count_mismatch",
				`example.body_text length (${bodyExample.length}) must match number of variables (${sortedUnique.length}).`,
			);
		} else {
			for (let i = 0; i < bodyExample.length; i++) {
				const value = bodyExample[i];
				if (typeof value !== "string" || !HAS_ALPHA_REGEX.test(value)) {
					pushErr(
						errors,
						`${field}.example.body_text[${i}]`,
						"numeric_only_example",
						`Example value at position ${i + 1} must contain at least one letter (got ${JSON.stringify(value)}).`,
					);
				}
			}
		}
	}
};

const validateHeader = (
	comp: Component,
	index: number,
	errors: ValidationError[],
): void => {
	const field = `components[${index}]`;
	if ((comp.format ?? "TEXT").toUpperCase() !== "TEXT") return;
	const text = comp.text ?? "";
	if (text.length > HEADER_MAX) {
		pushErr(
			errors,
			`${field}.text`,
			"header_too_long",
			`Header text must be ≤ ${HEADER_MAX} characters (got ${text.length}).`,
		);
	}
	if (text.length > 0) {
		if (LEADING_VAR_REGEX.test(text)) {
			pushErr(
				errors,
				`${field}.text`,
				"leading_variable",
				"Header text cannot begin with a variable parameter.",
			);
		}
		if (TRAILING_VAR_REGEX.test(text)) {
			pushErr(
				errors,
				`${field}.text`,
				"trailing_variable",
				"Header text cannot end with a variable parameter.",
			);
		}
	}
};

const validateFooter = (
	comp: Component,
	index: number,
	errors: ValidationError[],
): void => {
	const field = `components[${index}]`;
	const text = comp.text ?? "";
	if (text.length > FOOTER_MAX) {
		pushErr(
			errors,
			`${field}.text`,
			"footer_too_long",
			`Footer text must be ≤ ${FOOTER_MAX} characters (got ${text.length}).`,
		);
	}
	if (PLACEHOLDER_GLOBAL.test(text)) {
		// reset regex state
		PLACEHOLDER_GLOBAL.lastIndex = 0;
		pushErr(
			errors,
			`${field}.text`,
			"footer_has_variables",
			"Footer text cannot contain variable parameters.",
		);
	}
	PLACEHOLDER_GLOBAL.lastIndex = 0;
};

const validateButtons = (
	comp: Component,
	index: number,
	errors: ValidationError[],
): void => {
	const field = `components[${index}]`;
	const buttons = comp.buttons ?? [];
	if (buttons.length > BUTTON_TOTAL_MAX) {
		pushErr(
			errors,
			`${field}.buttons`,
			"button_count_exceeded",
			`Templates support at most ${BUTTON_TOTAL_MAX} buttons (got ${buttons.length}).`,
		);
	}
	let quickReply = 0;
	let url = 0;
	let phone = 0;
	buttons.forEach((b, i) => {
		const t = (b.type ?? "").toUpperCase();
		if (t === "QUICK_REPLY") quickReply++;
		else if (t === "URL") url++;
		else if (t === "PHONE_NUMBER" || t === "PHONE") phone++;
		const text = b.text ?? "";
		if (text.length > BUTTON_TEXT_MAX) {
			pushErr(
				errors,
				`${field}.buttons[${i}].text`,
				"button_text_too_long",
				`Button label must be ≤ ${BUTTON_TEXT_MAX} characters (got ${text.length}).`,
			);
		}
	});
	if (quickReply > BUTTON_QUICK_REPLY_MAX) {
		pushErr(
			errors,
			`${field}.buttons`,
			"button_type_limit",
			`At most ${BUTTON_QUICK_REPLY_MAX} QUICK_REPLY buttons allowed (got ${quickReply}).`,
		);
	}
	if (url > BUTTON_URL_MAX) {
		pushErr(
			errors,
			`${field}.buttons`,
			"button_type_limit",
			`At most ${BUTTON_URL_MAX} URL buttons allowed (got ${url}).`,
		);
	}
	if (phone > BUTTON_PHONE_MAX) {
		pushErr(
			errors,
			`${field}.buttons`,
			"button_type_limit",
			`At most ${BUTTON_PHONE_MAX} PHONE_NUMBER button allowed (got ${phone}).`,
		);
	}
};

const COMPONENT_ORDER: Record<string, number> = {
	HEADER: 0,
	BODY: 1,
	FOOTER: 2,
	BUTTONS: 3,
};

export function validateTemplate(
	input: MetaTemplateCreateInput,
): ValidationResult {
	const errors: ValidationError[] = [];

	validateName(input.name, errors);

	const components = (input.components ?? []) as Component[];

	// Ordering: must be HEADER → BODY → FOOTER → BUTTONS
	let lastOrder = -1;
	let hasBody = false;
	components.forEach((comp, i) => {
		const type = (comp.type ?? "").toUpperCase();
		const order = COMPONENT_ORDER[type];
		if (order === undefined) return;
		if (order < lastOrder) {
			pushErr(
				errors,
				`components[${i}]`,
				"component_ordering",
				`Components must be in order HEADER → BODY → FOOTER → BUTTONS (got ${type} after a later component).`,
			);
		}
		lastOrder = Math.max(lastOrder, order);
		if (type === "BODY") hasBody = true;
	});

	if (!hasBody) {
		pushErr(
			errors,
			"components",
			"body_missing",
			"Templates must include a BODY component.",
		);
	}

	components.forEach((comp, i) => {
		const type = (comp.type ?? "").toUpperCase();
		if (type === "BODY") validateBody(comp, i, errors);
		else if (type === "HEADER") validateHeader(comp, i, errors);
		else if (type === "FOOTER") validateFooter(comp, i, errors);
		else if (type === "BUTTONS") validateButtons(comp, i, errors);
	});

	return errors.length === 0 ? { ok: true } : { ok: false, errors };
}
