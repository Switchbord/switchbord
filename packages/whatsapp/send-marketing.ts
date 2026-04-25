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

export interface SendMarketingMessageInput {
	readonly phoneNumberId: string;
	readonly to: string;
	readonly templateName: string;
	readonly languageCode: string;
	readonly components?: Array<Record<string, unknown>>;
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
	/** Optional injectable fetch for testing. */
	readonly fetchImpl?: typeof fetch;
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
	if (input.components && input.components.length > 0) {
		templateBlock.components = input.components;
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
	return base;
};

export class MetaMarketingMessageError extends Error {
	readonly raw: unknown;
	constructor(message: string, raw: unknown) {
		super(message);
		this.name = "MetaMarketingMessageError";
		this.raw = raw;
	}
}

const GRAPH_BASE = "https://graph.facebook.com";

/**
 * POST a MARKETING template message via the Meta MM API endpoint.
 *
 * Uses `/{phoneNumberId}/marketing_messages` (not `/messages`).
 * Throws `MetaMarketingMessageError` on non-2xx.
 * Returns the provider message id when available.
 */
export const sendMarketingMessage = async (
	input: SendMarketingMessageInput,
): Promise<{ providerMessageId: string; raw: unknown }> => {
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
	});

	if (!response.ok) {
		const err = await response.json().catch(() => ({}));
		throw new MetaMarketingMessageError(
			`MM API send failed: ${response.status}`,
			err,
		);
	}

	const data = (await response.json()) as {
		messages?: Array<{ id: string }>;
	};
	const providerMessageId = data?.messages?.[0]?.id ?? "";
	return { providerMessageId, raw: data };
};
