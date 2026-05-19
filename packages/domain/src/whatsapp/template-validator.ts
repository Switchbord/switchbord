/**
 * WhatsApp Template — runtime validator.
 *
 * Mirrors the hard limits described in the research doc §1:
 *   - name regex [a-z0-9_]{1,512}
 *   - header text ≤60 chars, ≤1 variable
 *   - body ≤1024 chars; sequential {{n}} variables starting at 1; not at
 *     start/end; no two adjacent variables; named params [a-z0-9_]{1,32}
 *   - footer ≤60 chars, no variables
 *   - buttons ≤10 total with per-type caps:
 *       QUICK_REPLY ≤10, URL ≤2, PHONE_NUMBER ≤1, COPY_CODE ≤1,
 *       OTP ≤1 (AUTHENTICATION only), FLOW ≤1, VOICE_CALL ≤1
 *   - variable examples required when any variable is present
 *   - AUTHENTICATION category auto-injects an OTP button structure if missing
 */

import { z } from "zod";
import type {
	ButtonsComponent,
	CarouselComponent,
	ParameterFormat,
	TemplateCategory,
	WaButton,
	WaComponent,
	WaTemplate,
} from "./template";

// ---------------------------------------------------------------------------
// Atomic schemas
// ---------------------------------------------------------------------------

export const templateNameSchema = z
	.string()
	.regex(
		/^[a-z0-9_]{1,512}$/,
		"Template name must match [a-z0-9_]{1,512} (lowercase letters, digits, underscore)",
	);

export const templateLanguageSchema = z
	.string()
	.regex(
		/^[a-z]{2,3}(_[A-Z]{2})?$/,
		"Language must be a BCP-47 tag like en_US",
	);

export const templateCategorySchema: z.ZodType<TemplateCategory> = z.enum([
	"AUTHENTICATION",
	"UTILITY",
	"MARKETING",
]);

export const parameterFormatSchema: z.ZodType<ParameterFormat> = z.enum([
	"POSITIONAL",
	"NAMED",
]);

export const namedParamSchema = z.object({
	param_name: z.string().regex(/^[a-z0-9_]{1,32}$/),
	example: z.string().min(1),
});

const HEADER_MEDIA_HANDLE_REQUIRED_MESSAGE =
	"Header media sample is missing its Meta upload handle. Upload the sample media to Meta before submitting.";

// ---------------------------------------------------------------------------
// Variable analysis helpers
// ---------------------------------------------------------------------------

const POSITIONAL_VAR_RE = /\{\{(\d+)\}\}/g;
const NAMED_VAR_RE = /\{\{([a-z0-9_]{1,32})\}\}/g;

export interface VariableAnalysis {
	readonly positional: number[];
	readonly named: string[];
	readonly startsWithVar: boolean;
	readonly endsWithVar: boolean;
	readonly hasAdjacentVars: boolean;
	readonly hasGaps: boolean;
}

export const analyzeVariables = (
	text: string,
	format: ParameterFormat,
): VariableAnalysis => {
	const positional: number[] = [];
	const named: string[] = [];
	if (format === "POSITIONAL") {
		for (const m of text.matchAll(POSITIONAL_VAR_RE)) {
			positional.push(parseInt(m[1], 10));
		}
	} else {
		for (const m of text.matchAll(NAMED_VAR_RE)) {
			if (!/^\d+$/.test(m[1])) named.push(m[1]);
		}
	}
	const sorted = [...new Set(positional)].sort((a, b) => a - b);
	const hasGaps = sorted.some((n, i) => n !== i + 1);
	const trimmed = text.trim();
	const startsWithVar = /^\{\{[^}]+\}\}/.test(trimmed);
	const endsWithVar = /\{\{[^}]+\}\}$/.test(trimmed);
	const hasAdjacentVars = /\}\}\s*\{\{/.test(trimmed);
	return {
		positional: sorted,
		named: [...new Set(named)],
		startsWithVar,
		endsWithVar,
		hasAdjacentVars,
		hasGaps,
	};
};

// ---------------------------------------------------------------------------
// Components
// ---------------------------------------------------------------------------

const headerTextSchema = z
	.object({
		type: z.literal("HEADER"),
		format: z.literal("TEXT"),
		text: z.string().min(1).max(60),
		example: z
			.object({
				header_text: z.tuple([z.string()]).optional(),
				header_text_named_params: z.array(namedParamSchema).optional(),
			})
			.optional(),
	})
	.superRefine((c, ctx) => {
		const matches = [...c.text.matchAll(/\{\{[^}]+\}\}/g)];
		if (matches.length > 1) {
			ctx.addIssue({
				code: "custom",
				message: "Header TEXT supports at most 1 variable",
			});
		}
	});

const headerMediaSchema = z.object({
	type: z.literal("HEADER"),
	format: z.enum(["IMAGE", "VIDEO", "DOCUMENT"]),
	example: z.object({
		header_handle: z.tuple([
			z.string().min(1, HEADER_MEDIA_HANDLE_REQUIRED_MESSAGE),
		]),
		header_url: z.tuple([z.string().url()]).optional(),
	}),
});

const headerLocationSchema = z.object({
	type: z.literal("HEADER"),
	format: z.literal("LOCATION"),
});

const bodySchema = z.object({
	type: z.literal("BODY"),
	text: z.string().min(1).max(1024),
	example: z
		.object({
			body_text: z.tuple([z.array(z.string())]).optional(),
			body_text_named_params: z.array(namedParamSchema).optional(),
		})
		.optional(),
});

const footerSchema = z
	.object({
		type: z.literal("FOOTER"),
		text: z.string().min(1).max(60),
	})
	.superRefine((c, ctx) => {
		if (/\{\{[^}]+\}\}/.test(c.text)) {
			ctx.addIssue({
				code: "custom",
				message: "Footer cannot contain variables",
			});
		}
	});

// --- Buttons ---------------------------------------------------------------

const quickReplyBtn = z.object({
	type: z.literal("QUICK_REPLY"),
	text: z.string().min(1).max(25),
});
const urlBtn = z.object({
	type: z.literal("URL"),
	text: z.string().min(1).max(25),
	url: z.string().min(1).max(2000),
	example: z.tuple([z.string()]).optional(),
});
const phoneBtn = z.object({
	type: z.literal("PHONE_NUMBER"),
	text: z.string().min(1).max(25),
	phone_number: z.string().min(1),
});
const copyBtn = z.object({
	type: z.literal("COPY_CODE"),
	example: z.tuple([z.string().min(1)]),
});
const otpBtn = z.object({
	type: z.literal("OTP"),
	otp_type: z.enum(["COPY_CODE", "ONE_TAP", "ZERO_TAP"]),
	text: z.string().optional(),
	autofill_text: z.string().optional(),
	package_name: z.string().optional(),
	signature_hash: z.string().optional(),
	zero_tap_terms_accepted: z.boolean().optional(),
});
const flowBtn = z.object({
	type: z.literal("FLOW"),
	text: z.string().min(1).max(25),
	flow_id: z.string().optional(),
	flow_name: z.string().optional(),
	flow_action: z.enum(["navigate", "data_exchange"]),
	navigate_screen: z.string().optional(),
	icon: z.enum(["PROMOTION", "DOCUMENT", "REVIEW"]).optional(),
});
const voiceBtn = z.object({
	type: z.literal("VOICE_CALL"),
	text: z.string().min(1).max(25),
});

const buttonSchema: z.ZodType<WaButton> = z.discriminatedUnion("type", [
	quickReplyBtn,
	urlBtn,
	phoneBtn,
	copyBtn,
	otpBtn,
	flowBtn,
	voiceBtn,
]);

const buttonsSchema = z
	.object({
		type: z.literal("BUTTONS"),
		buttons: z.array(buttonSchema).min(1).max(10),
	})
	.superRefine((c, ctx) => {
		const counts: Record<string, number> = {};
		for (const b of c.buttons) counts[b.type] = (counts[b.type] ?? 0) + 1;
		const caps: Record<string, number> = {
			QUICK_REPLY: 10,
			URL: 2,
			PHONE_NUMBER: 1,
			COPY_CODE: 1,
			OTP: 1,
			FLOW: 1,
			VOICE_CALL: 1,
		};
		for (const [type, max] of Object.entries(caps)) {
			if ((counts[type] ?? 0) > max) {
				ctx.addIssue({
					code: "custom",
					message: `Max ${max} ${type} button(s) allowed`,
				});
			}
		}
		// URL button with variable needs example
		for (const b of c.buttons) {
			if (b.type === "URL" && /\{\{[^}]+\}\}/.test(b.url) && !b.example) {
				ctx.addIssue({
					code: "custom",
					message: "URL button with variable requires example value",
				});
			}
		}
	});

// --- Carousel (BORD-368) ---------------------------------------------------

const CAROUSEL_CARD_BUTTON_MAX = 2;
const CAROUSEL_CARDS_MIN = 2;
const CAROUSEL_CARDS_MAX = 10;
const CAROUSEL_CARD_BODY_MAX = 160;

const carouselCardButtonSchema = z.union([quickReplyBtn, urlBtn, phoneBtn]);

const carouselCardComponentSchema = z.discriminatedUnion("type", [
	// header
	z.object({
		type: z.literal("HEADER"),
		format: z.enum(["IMAGE", "VIDEO"]),
		example: z
			.object({
				header_handle: z.tuple([z.string()]).optional(),
			})
			.optional(),
	}),
	// body
	z.object({
		type: z.literal("BODY"),
		text: z.string().max(CAROUSEL_CARD_BODY_MAX),
		example: z
			.object({
				body_text: z.tuple([z.array(z.string())]).optional(),
			})
			.optional(),
	}),
	// buttons
	z.object({
		type: z.literal("BUTTONS"),
		buttons: z
			.array(carouselCardButtonSchema)
			.min(1)
			.max(CAROUSEL_CARD_BUTTON_MAX),
	}),
]);

const carouselCardSchema = z.object({
	components: z.array(carouselCardComponentSchema).min(1),
});

const carouselSchema: z.ZodType<CarouselComponent> = z
	.object({
		type: z.literal("CAROUSEL"),
		cards: z
			.array(carouselCardSchema)
			.min(CAROUSEL_CARDS_MIN)
			.max(CAROUSEL_CARDS_MAX),
	})
	.superRefine((c, ctx) => {
		// All cards must have the same component types.
		const cardStructures = c.cards.map((card) =>
			card.components
				.map((comp) => comp.type)
				.sort()
				.join(","),
		);
		const firstStructure = cardStructures[0];
		const allSame = cardStructures.every((s) => s === firstStructure);
		if (!allSame) {
			ctx.addIssue({
				code: "custom",
				message: "All carousel cards must have the same component structure",
			});
		}
	});

const componentSchema: z.ZodType<WaComponent> = z.union([
	headerTextSchema,
	headerMediaSchema,
	headerLocationSchema,
	bodySchema,
	footerSchema,
	buttonsSchema,
	carouselSchema,
	z.object({
		type: z.literal("LIMITED_TIME_OFFER"),
		limited_time_offer: z.object({
			text: z.string(),
			has_expiration: z.boolean(),
			expiration_time_ms: z.number().optional(),
		}),
	}),
	z.object({
		type: z.literal("CALL_PERMISSION_REQUEST"),
		text: z.string().min(1),
	}),
]);

// ---------------------------------------------------------------------------
// Top-level template
// ---------------------------------------------------------------------------

export const waTemplateSchema = z
	.object({
		id: z.string(),
		metaId: z.string().optional(),
		name: templateNameSchema,
		language: templateLanguageSchema,
		category: templateCategorySchema,
		parameterFormat: parameterFormatSchema,
		status: z.enum([
			"APPROVED",
			"PENDING",
			"REJECTED",
			"PAUSED",
			"DISABLED",
			"IN_APPEAL",
			"PENDING_DELETION",
			"DELETED",
		]),
		rejectionReason: z.string().optional(),
		qualityScore: z.enum(["GREEN", "YELLOW", "RED", "UNKNOWN"]).optional(),
		components: z.array(componentSchema).min(1),
		createdAt: z.string(),
		updatedAt: z.string(),
	})
	.superRefine((t, ctx) => {
		// Exactly one BODY required, optional HEADER/FOOTER/BUTTONS (one each max).
		// For carousel templates: BODY + CAROUSEL are present; no top-level HEADER.
		const byType: Record<string, number> = {};
		for (const c of t.components) {
			const key = c.type === "HEADER" ? "HEADER" : c.type;
			byType[key] = (byType[key] ?? 0) + 1;
		}
		const isCarousel = (byType.CAROUSEL ?? 0) > 0;
		if ((byType.BODY ?? 0) !== 1) {
			ctx.addIssue({
				code: "custom",
				message: "Template must have exactly one BODY component",
			});
		}
		if (isCarousel) {
			// Carousel templates: no top-level HEADER/FOOTER/BUTTONS allowed.
			for (const type of ["HEADER", "FOOTER", "BUTTONS"] as const) {
				if ((byType[type] ?? 0) > 0) {
					ctx.addIssue({
						code: "custom",
						message: `Carousel templates cannot have a top-level ${type} component`,
					});
				}
			}
			if ((byType.CAROUSEL ?? 0) > 1) {
				ctx.addIssue({
					code: "custom",
					message: "Only one CAROUSEL component allowed",
				});
			}
			// Carousel templates must be MARKETING.
			if (t.category !== "MARKETING") {
				ctx.addIssue({
					code: "custom",
					message: "Carousel templates must use the MARKETING category",
				});
			}
		} else {
			for (const type of ["HEADER", "FOOTER", "BUTTONS"] as const) {
				if ((byType[type] ?? 0) > 1) {
					ctx.addIssue({
						code: "custom",
						message: `Only one ${type} component allowed`,
					});
				}
			}
		}

		// Body variable rules.
		const body = t.components.find((c) => c.type === "BODY");
		if (body && body.type === "BODY") {
			const analysis = analyzeVariables(body.text, t.parameterFormat);
			if (analysis.startsWithVar || analysis.endsWithVar) {
				ctx.addIssue({
					code: "custom",
					message: "Body cannot start or end with a variable",
				});
			}
			if (analysis.hasAdjacentVars) {
				ctx.addIssue({
					code: "custom",
					message: "Body cannot contain two adjacent variables",
				});
			}
			if (t.parameterFormat === "POSITIONAL" && analysis.hasGaps) {
				ctx.addIssue({
					code: "custom",
					message: "Body variables must be sequential {{1}}, {{2}}, …",
				});
			}
			const hasVars =
				analysis.positional.length > 0 || analysis.named.length > 0;
			if (hasVars) {
				const hasExamples =
					(body.example?.body_text?.[0]?.length ?? 0) > 0 ||
					(body.example?.body_text_named_params?.length ?? 0) > 0;
				if (!hasExamples) {
					ctx.addIssue({
						code: "custom",
						message: "Body with variables requires example values",
					});
				}
			}
		}

		// Header text variable examples.
		const header = t.components.find(
			(c) => c.type === "HEADER" && c.format === "TEXT",
		);
		if (header && header.type === "HEADER" && header.format === "TEXT") {
			const hasVar = /\{\{[^}]+\}\}/.test(header.text);
			if (hasVar) {
				const hasExample =
					(header.example?.header_text?.length ?? 0) > 0 ||
					(header.example?.header_text_named_params?.length ?? 0) > 0;
				if (!hasExample) {
					ctx.addIssue({
						code: "custom",
						message: "Header text with variable requires example value",
					});
				}
			}
		}

		// AUTHENTICATION must include an OTP button.
		if (t.category === "AUTHENTICATION") {
			const btns = t.components.find(
				(c): c is ButtonsComponent => c.type === "BUTTONS",
			);
			const hasOtp = btns?.buttons.some((b) => b.type === "OTP") ?? false;
			if (!hasOtp) {
				ctx.addIssue({
					code: "custom",
					message:
						"AUTHENTICATION templates must include an OTP button (auto-inject on save)",
				});
			}
		}
	});

// ---------------------------------------------------------------------------
// AUTHENTICATION auto-injection helper
// ---------------------------------------------------------------------------

/**
 * Ensures an AUTHENTICATION category template has an OTP button. Callers
 * invoke this before validation on draft-save. Returns a new component array.
 */
export const ensureAuthOtpButton = (
	category: TemplateCategory,
	components: WaComponent[],
): WaComponent[] => {
	if (category !== "AUTHENTICATION") return components;
	const existing = components.find(
		(c): c is ButtonsComponent => c.type === "BUTTONS",
	);
	if (existing?.buttons.some((b) => b.type === "OTP")) return components;
	const otp: WaButton = { type: "OTP", otp_type: "COPY_CODE" };
	if (existing) {
		return components.map((c) =>
			c === existing ? { ...existing, buttons: [...existing.buttons, otp] } : c,
		);
	}
	return [...components, { type: "BUTTONS", buttons: [otp] }];
};

export type WaTemplateInput = z.infer<typeof waTemplateSchema>;

// Runtime type-guard used by the API layer.
export const parseWaTemplate = (input: unknown): WaTemplate =>
	waTemplateSchema.parse(input) as WaTemplate;
