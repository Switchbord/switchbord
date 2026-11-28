// ---------------------------------------------------------------------------
// Marketing template send routing: Cloud API vs Marketing Messages API
// ---------------------------------------------------------------------------
//
// Pure decision: which Graph endpoint a template send uses, and with which
// `product_policy`. No I/O; every send path (the outbox `message.dispatch`
// handler and the legacy broadcast engine) calls this one function.
//
// Inputs come from the channel row and the template:
//   - channels.marketing_send_mode: 'cloud_api' (default) | 'mm_api' |
//     'mm_api_strict' (migration 20260503000001_mm_api_settings.sql);
//   - channels.mm_api_enabled: set once Meta reports the WABA onboarded
//     (MM_LITE_TERMS_SIGNED / Settings "Refresh from Meta", #1667);
//   - templates.category ('marketing' | 'utility' | 'authentication').
//
// Meta's rules (developers.facebook.com, checked 2026-11-27):
//   - /marketing_messages accepts MARKETING templates only; anything else is
//     error 134100 ("Only marketing messages supported").
//     .../whatsapp/marketing-messages/send-marketing-messages
//     .../whatsapp/support/error-codes
//   - product_policy CLOUD_API_FALLBACK (the default) lets Meta deliver via
//     Cloud API when onboarding is incomplete; STRICT never falls back.
//     .../whatsapp/marketing-messages/send-marketing-messages
//     .../whatsapp/reference/whatsapp-business-phone-number/marketing-messages-api-for-whatsapp
//
// Routing table (mode × category × mm_api_enabled):
//   cloud_api      any            any    → POST /messages
//   mm_api         marketing      true   → POST /marketing_messages, CLOUD_API_FALLBACK
//   mm_api         marketing      false  → POST /messages
//   mm_api         not marketing  any    → POST /messages
//   mm_api_strict  marketing      true   → POST /marketing_messages, STRICT
//   mm_api_strict  marketing      false  → refused (no send, non-retryable)
//   mm_api_strict  not marketing  any    → POST /messages (strict covers marketing only)
//
// Strict mode refuses before any POST when the channel is not MM-enabled:
// the operator asked for "MM API or nothing", so a silent Cloud API send would
// break that promise. Meta's STRICT would refuse it too; refusing locally
// also avoids a doomed request per recipient.
//
// "Category" is the LIVE templates.category: Meta can reclassify a template
// (template_category_update updates templates.category only), while a send
// pinned to a template version carries the version's category from approval
// time. mm_api routes on the live category (a template now UTILITY would get
// 134100 on /marketing_messages). mm_api_strict counts a template as
// marketing when either the live row or the pinned version says MARKETING,
// so a reclassification never moves a strict send to Cloud API silently.
// ---------------------------------------------------------------------------

export const MARKETING_SEND_MODES = [
	"cloud_api",
	"mm_api",
	"mm_api_strict",
] as const;
export type MarketingSendMode = (typeof MARKETING_SEND_MODES)[number];

/** `product_policy` on POST /{phone-number-id}/marketing_messages. */
export type MarketingProductPolicy = "CLOUD_API_FALLBACK" | "STRICT";

/** Stable error code for a strict-mode send on a channel without MM API. */
export const MM_API_STRICT_NOT_ENABLED = "mm_api_strict_not_enabled" as const;

export type MarketingSendRoute =
	| {
			readonly api: "cloud_api";
			readonly endpoint: "messages";
			readonly reason:
				| "send_mode_cloud_api"
				| "not_marketing_template"
				| "mm_api_not_enabled";
	  }
	| {
			readonly api: "mm_api";
			readonly endpoint: "marketing_messages";
			readonly productPolicy: MarketingProductPolicy;
	  }
	| {
			readonly api: "refused";
			readonly reason: typeof MM_API_STRICT_NOT_ENABLED;
	  };

/**
 * The column default ('cloud_api') for anything that is not a known mode:
 * an unknown value never opts a channel into the MM API.
 */
export const normalizeMarketingSendMode = (
	value: unknown,
): MarketingSendMode =>
	typeof value === "string" &&
	(MARKETING_SEND_MODES as readonly string[]).includes(value)
		? (value as MarketingSendMode)
		: "cloud_api";

/** Template categories are stored lowercase; Meta's API spells them uppercase. */
export const isMarketingTemplateCategory = (value: unknown): boolean =>
	typeof value === "string" && value.trim().toLowerCase() === "marketing";

export const resolveMarketingSendRoute = (input: {
	/** channels.marketing_send_mode */
	readonly marketingSendMode: unknown;
	/**
	 * The live templates.category; undefined/null for non-template sends.
	 * When absent, the pinned version's category stands in.
	 */
	readonly templateCategory: unknown;
	/** The pinned template version's category (template_versions.category), if any. */
	readonly pinnedTemplateCategory?: unknown;
	/** channels.mm_api_enabled; only `true` enables the MM API */
	readonly mmApiEnabled: unknown;
}): MarketingSendRoute => {
	const mode = normalizeMarketingSendMode(input.marketingSendMode);
	if (mode === "cloud_api") {
		return {
			api: "cloud_api",
			endpoint: "messages",
			reason: "send_mode_cloud_api",
		};
	}
	const liveCategory = input.templateCategory ?? input.pinnedTemplateCategory;
	const isMarketing =
		mode === "mm_api_strict"
			? isMarketingTemplateCategory(liveCategory) ||
				isMarketingTemplateCategory(input.pinnedTemplateCategory)
			: isMarketingTemplateCategory(liveCategory);
	if (!isMarketing) {
		return {
			api: "cloud_api",
			endpoint: "messages",
			reason: "not_marketing_template",
		};
	}
	if (input.mmApiEnabled !== true) {
		return mode === "mm_api_strict"
			? { api: "refused", reason: MM_API_STRICT_NOT_ENABLED }
			: {
					api: "cloud_api",
					endpoint: "messages",
					reason: "mm_api_not_enabled",
				};
	}
	return {
		api: "mm_api",
		endpoint: "marketing_messages",
		productPolicy: mode === "mm_api_strict" ? "STRICT" : "CLOUD_API_FALLBACK",
	};
};
