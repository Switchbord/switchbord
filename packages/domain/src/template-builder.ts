/**
 * Template builder — rich media headers, buttons, variable insertion.
 *
 * Simplified, UI-friendly types for building WhatsApp templates. These are a
 * higher-level abstraction over the Meta Cloud API types in `./whatsapp/template.ts`.
 * The builder UI works with `RichTemplate` and converts to/from `WaComponent[]`
 * when persisting or previewing.
 *
 * @module template-builder
 */

// ---------------------------------------------------------------------------
// Header
// ---------------------------------------------------------------------------

export type TemplateHeaderFormat = "TEXT" | "IMAGE" | "VIDEO" | "DOCUMENT";

export interface TemplateHeader {
	/** Media format for the header. TEXT allows a text string; others are media. */
	format: TemplateHeaderFormat;
	/** Text content (only used when format is TEXT). Max 60 chars, 1 variable allowed. */
	text?: string;
	/** Sample value for the header variable (used for Meta approval). */
	example?: string;
}

// ---------------------------------------------------------------------------
// Button
// ---------------------------------------------------------------------------

export type TemplateButtonType = "QUICK_REPLY" | "URL" | "PHONE_NUMBER";

export interface TemplateButton {
	/** Button type — determines which fields are required. */
	type: TemplateButtonType;
	/** Display label for the button. Max 25 chars. */
	text: string;
	/** URL for URL buttons. May contain one {{1}} variable. */
	url?: string;
	/** Phone number for PHONE_NUMBER buttons. E.164 format. */
	phone?: string;
}

// ---------------------------------------------------------------------------
// Component sections
// ---------------------------------------------------------------------------

export interface TemplateBody {
	/** Body text. Max 1024 chars. Supports {{1}}, {{2}}, … positional variables. */
	text: string;
	/** Sample values keyed by variable index (e.g. { "1": "Alice", "2": "order-123" }). */
	examples?: Record<string, string>;
}

export interface TemplateFooter {
	/** Footer text. Max 60 chars. No variables allowed. */
	text: string;
}

// ---------------------------------------------------------------------------
// RichTemplate — the full composed template shape
// ---------------------------------------------------------------------------

export interface RichTemplate {
	/** Unique id — empty string for new (unsaved) templates. */
	id: string;
	/** Template name (lowercase alphanumeric + underscores). */
	name: string;
	/** BCP-47 + underscore locale (e.g. en_US). */
	language: string;
	/** WhatsApp template category. */
	category: "MARKETING" | "UTILITY" | "AUTHENTICATION";
	/** Optional header component. */
	header?: TemplateHeader;
	/** Body component (required). */
	body: TemplateBody;
	/** Optional footer component. */
	footer?: TemplateFooter;
	/** Optional buttons (max 3). */
	buttons?: TemplateButton[];
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

export interface TemplateValidationIssue {
	field: "header" | "body" | "footer" | "buttons" | "name";
	message: string;
}

export const HEADER_TEXT_MAX = 60;
export const BODY_TEXT_MAX = 1024;
export const FOOTER_TEXT_MAX = 60;
export const BUTTON_TEXT_MAX = 25;
export const MAX_BUTTONS = 3;

/**
 * Validate a `RichTemplate` against Meta's rules and return an array of
 * issues. An empty array means the template is valid.
 */
export function validateRichTemplate(
	template: RichTemplate,
): TemplateValidationIssue[] {
	const issues: TemplateValidationIssue[] = [];

	// Name
	if (!template.name.trim()) {
		issues.push({ field: "name", message: "Template name is required." });
	} else if (!/^[a-z0-9_]{1,512}$/.test(template.name)) {
		issues.push({
			field: "name",
			message:
				"Name must be lowercase alphanumeric with underscores (1–512 chars).",
		});
	}

	// Header
	if (template.header) {
		if (template.header.format === "TEXT") {
			const len = template.header.text?.length ?? 0;
			if (len > HEADER_TEXT_MAX) {
				issues.push({
					field: "header",
					message: `Header text must be ≤ ${HEADER_TEXT_MAX} chars (currently ${len}).`,
				});
			}
			const varCount = (template.header.text?.match(/\{\{\d+\}\}/g) ?? [])
				.length;
			if (varCount > 1) {
				issues.push({
					field: "header",
					message: "Header TEXT supports at most 1 variable.",
				});
			}
		}
	}

	// Body
	const bodyLen = template.body.text.length;
	if (!template.body.text.trim()) {
		issues.push({ field: "body", message: "Body text is required." });
	} else if (bodyLen > BODY_TEXT_MAX) {
		issues.push({
			field: "body",
			message: `Body text must be ≤ ${BODY_TEXT_MAX} chars (currently ${bodyLen}).`,
		});
	}

	// Footer
	if (template.footer) {
		const footLen = template.footer.text.length;
		if (footLen > FOOTER_TEXT_MAX) {
			issues.push({
				field: "footer",
				message: `Footer text must be ≤ ${FOOTER_TEXT_MAX} chars (currently ${footLen}).`,
			});
		}
		if (/\{\{[^}]+\}\}/.test(template.footer.text)) {
			issues.push({
				field: "footer",
				message: "Footer cannot contain variables.",
			});
		}
	}

	// Buttons
	if (template.buttons && template.buttons.length > MAX_BUTTONS) {
		issues.push({
			field: "buttons",
			message: `Maximum ${MAX_BUTTONS} buttons allowed (currently ${template.buttons.length}).`,
		});
	}
	if (template.buttons) {
		for (let i = 0; i < template.buttons.length; i++) {
			const btn = template.buttons[i];
			if (!btn.text.trim()) {
				issues.push({
					field: "buttons",
					message: `Button ${i + 1} text is required.`,
				});
			} else if (btn.text.length > BUTTON_TEXT_MAX) {
				issues.push({
					field: "buttons",
					message: `Button ${i + 1} text must be ≤ ${BUTTON_TEXT_MAX} chars.`,
				});
			}
			if (btn.type === "URL" && !btn.url?.trim()) {
				issues.push({
					field: "buttons",
					message: `Button ${i + 1} (URL) requires a URL.`,
				});
			}
			if (btn.type === "PHONE_NUMBER" && !btn.phone?.trim()) {
				issues.push({
					field: "buttons",
					message: `Button ${i + 1} (Phone) requires a phone number.`,
				});
			}
		}
	}

	return issues;
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

/**
 * Create an empty `RichTemplate` with sensible defaults.
 */
export function createEmptyRichTemplate(): RichTemplate {
	return {
		id: "",
		name: "",
		language: "en_US",
		category: "UTILITY",
		body: { text: "" },
	};
}

// ---------------------------------------------------------------------------
// Variable extraction
// ---------------------------------------------------------------------------

/**
 * Extract all positional variable indices from a text string (e.g. ["1","2"]).
 */
export function extractVariableIndices(text: string): string[] {
	const set = new Set<string>();
	for (const m of text.matchAll(/\{\{(\d+)\}\}/g)) {
		set.add(m[1]);
	}
	return [...set].sort(
		(a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10),
	);
}
