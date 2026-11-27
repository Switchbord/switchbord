// ---------------------------------------------------------------------------
// Meta Cloud API — Marketing Messages API (MM API) outbound send (BORD-352)
// ---------------------------------------------------------------------------
//
// POST /{phoneNumberId}/marketing_messages — delivers a MARKETING template
// message via the dedicated MM API endpoint. This is distinct from the
// standard /messages endpoint and is only active when the workspace WABA
// has accepted the MM API Terms of Service (MM_LITE_TERMS_SIGNED webhook).
//
// The MM API endpoint accepts the same payload shape as /messages for
// template sends, but adds the optional `message_activity_sharing` field
// which enables Meta to use delivery/read signals for campaign optimisation.
// We default message_activity_sharing to true (opt-in to delivery insights).
//
// The API version is resolved via `resolveProviderApiVersion` so a single
// env flip rolls the whole surface forward/back.
// ---------------------------------------------------------------------------

import { resolveProviderApiVersion } from "./index";
import type { MarketingProductPolicy } from "./marketing-send-route";

export interface SendMarketingMessageInput {
	readonly phoneNumberId: string;
	readonly to: string;
	readonly templateName: string;
	readonly languageCode: string;
	readonly components?: Array<Record<string, unknown>>;
	readonly templateComponents?: Array<Record<string, unknown>>;
	readonly token: string;
	/** Share delivery/read events with Meta for MM campaign optimisation. Defaults true. */
	readonly messageActivitySharing?: boolean;
	/**
	 * BORD-362: Time-To-Live in seconds for the marketing message.
	 * Messages not delivered within this window are cancelled by Meta.
	 * MM API exclusive — Cloud API does not support TTL for marketing templates.
	 * For LTO (Limited-Time Offer) templates, set this to the offer expiration window.
	 * Omit (or pass undefined) for no expiry.
	 */
	readonly ttl?: number;
	/**
	 * `product_policy`: CLOUD_API_FALLBACK (Meta's default when omitted) lets
	 * Meta deliver via Cloud API while MM API onboarding is incomplete; STRICT
	 * never falls back. Omit to keep Meta's default.
	 * developers.facebook.com/documentation/business-messaging/whatsapp/marketing-messages/send-marketing-messages
	 */
	readonly productPolicy?: MarketingProductPolicy;
	/**
	 * BORD-366: degrees_of_freedom_spec — let Meta A/B test creative variations.
	 * Enables Meta to test image/body-text variations and use opt-in/out signals.
	 * MM API exclusive.
	 */
	readonly degreesOfFreedomSpec?: {
		creative_features_spec: {
			using_opt_in_out_signals?: { sampling_rate: number };
			image_handle?: boolean;
			body_text?: boolean;
		};
	};
	/** Optional injectable fetch for testing. */
	readonly fetchImpl?: typeof fetch;
	/**
	 * BORD-1093 (MSG-16): optional request deadline in ms. When omitted the
	 * POST has no deadline (previous behaviour). On expiry the fetch rejects
	 * with a `TimeoutError`; the caller must treat that as an ambiguous outcome
	 * (Meta may already have accepted the message), so only pass a deadline
	 * when the caller guards against re-POSTing (META_SEND_GUARD).
	 */
	readonly timeoutMs?: number;
}

/**
 * Build the Meta MM API request payload for a marketing template send.
 *
 * Exported separately so we can unit-test the shape without hitting the
 * network. The payload is identical to a /messages template send except
 * for the top-level `message_activity_sharing` field.
 */
export const buildSendMarketingPayload = (
	input: Omit<
		SendMarketingMessageInput,
		"phoneNumberId" | "token" | "fetchImpl"
	>,
): Record<string, unknown> => {
	const templateBlock: Record<string, unknown> = {
		name: input.templateName,
		language: { code: input.languageCode },
	};
	const components = input.components ?? input.templateComponents;
	if (components && components.length > 0) {
		templateBlock.components = components;
	}
	const base: Record<string, unknown> = {
		messaging_product: "whatsapp",
		recipient_type: "individual",
		to: input.to,
		type: "template",
		message_activity_sharing: input.messageActivitySharing ?? true,
		template: templateBlock,
	};
	// BORD-362: Include TTL when provided. Omitting the field means no expiry.
	// Cloud API does NOT support ttl for marketing templates — MM API only.
	if (input.ttl !== undefined) {
		base.ttl = input.ttl;
	}
	if (input.productPolicy !== undefined) {
		base.product_policy = input.productPolicy;
	}
	// BORD-366: Include degrees_of_freedom_spec when provided for creative A/B testing.
	if (input.degreesOfFreedomSpec !== undefined) {
		base.degrees_of_freedom_spec = input.degreesOfFreedomSpec;
	}
	return base;
};

export class MetaMarketingMessageError extends Error {
	readonly raw: unknown;
	/** HTTP status of the failed response (BORD-1093 error classification). */
	readonly status?: number;
	constructor(message: string, raw: unknown, status?: number) {
		super(message);
		this.name = "MetaMarketingMessageError";
		this.raw = raw;
		this.status = status;
	}
}

const GRAPH_BASE = "https://graph.facebook.com";

/**
 * POST a MARKETING template message via the Meta MM API endpoint.
 *
 * Uses `/{phoneNumberId}/marketing_messages` (not `/messages`).
 * Throws `MetaMarketingMessageError` on non-2xx.
 * Returns the provider message id when available, and Meta's
 * `messages[0].message_status` (accepted, held_for_quality_assessment,
 * paused) as `providerStatus`, defaulting to "accepted".
 */
export const sendMarketingMessage = async (
	input: SendMarketingMessageInput,
): Promise<{
	providerMessageId: string;
	providerStatus: string;
	raw: unknown;
}> => {
	const fetchImpl = input.fetchImpl ?? fetch;
	const version = resolveProviderApiVersion();
	const url = `${GRAPH_BASE}/${version}/${encodeURIComponent(input.phoneNumberId)}/marketing_messages`;
	const payload = buildSendMarketingPayload(input);

	const response = await fetchImpl(url, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${input.token}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify(payload),
		...(input.timeoutMs !== undefined
			? { signal: AbortSignal.timeout(input.timeoutMs) }
			: {}),
	});

	if (!response.ok) {
		const err = await response.json().catch(() => ({}));
		throw new MetaMarketingMessageError(
			`MM API send failed: ${response.status}`,
			err,
			response.status,
		);
	}

	const data = (await response.json()) as {
		messages?: Array<{ id: string; message_status?: unknown }>;
	};
	const providerMessageId = data?.messages?.[0]?.id ?? "";
	const messageStatus = data?.messages?.[0]?.message_status;
	const providerStatus =
		typeof messageStatus === "string" && messageStatus.length > 0
			? messageStatus
			: "accepted";
	return { providerMessageId, providerStatus, raw: data };
};
