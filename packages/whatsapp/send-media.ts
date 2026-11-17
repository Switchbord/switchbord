// ---------------------------------------------------------------------------
// Meta Cloud API — outbound media send (BORD-345)
// ---------------------------------------------------------------------------
//
// POST /{phoneNumberId}/messages — delivers an image/video/audio/document to
// a single recipient. We use the simpler "link" form (Meta downloads the
// media from our S3-hosted public URL) rather than the pre-upload
// /media-id flow. Meta documents both approaches; link is simpler for a
// first pass and keeps the server-side work to a single API call. The
// pre-upload flow is a TODO follow-up for bandwidth-sensitive tenants.
//
// All requests use the workspace's vault-stored access token — NEVER a
// shared env token — to preserve multi-tenant isolation. The API version is
// resolved via `resolveProviderApiVersion` so a single env flip rolls the
// whole surface forward/back.
// ---------------------------------------------------------------------------

import { resolveProviderApiVersion } from "./index";
import {
	type ProviderMediaLinkResolver,
	resolveProviderMediaLinks,
} from "./media-links";

export type OutboundMediaType = "image" | "video" | "audio" | "document";

export interface SendMediaMessageInput {
	readonly phoneNumberId: string;
	readonly to: string;
	readonly mediaType: OutboundMediaType;
	readonly mediaUrl: string;
	readonly caption?: string;
	readonly filename?: string;
	readonly accessToken: string;
	readonly apiVersion?: string;
	readonly fetchImpl?: typeof fetch;
	/**
	 * BORD-1109: mints the provider-fetchable link right before the POST
	 * (e.g. a presigned GET for a stored private-S3 or /api/media URL).
	 * Callers that send stored media must pass one; a failure throws
	 * MediaLinkResolutionError and nothing is sent.
	 */
	readonly resolveMediaLink?: ProviderMediaLinkResolver;
}

export interface SendMediaMessageResult {
	readonly providerMessageId: string | null;
	readonly raw: Record<string, unknown>;
}

export class MetaMediaSendError extends Error {
	readonly status?: number;
	readonly body?: string;

	constructor(message: string, status?: number, body?: string) {
		super(message);
		this.name = "MetaMediaSendError";
		this.status = status;
		this.body = body;
	}
}

const GRAPH_BASE = "https://graph.facebook.com";

/**
 * Build the Meta Cloud API outbound media payload for a single message.
 *
 * Exported so we can unit-test the shape per media type without hitting
 * the network. Meta only supports a caption on image / video / document
 * (NOT audio) — passing a caption on audio silently fails so we drop it.
 */
export const buildSendMediaPayload = (input: {
	to: string;
	mediaType: OutboundMediaType;
	mediaUrl: string;
	caption?: string;
	filename?: string;
}): Record<string, unknown> => {
	const mediaObj: Record<string, unknown> = { link: input.mediaUrl };
	const captionSupported =
		input.mediaType === "image" ||
		input.mediaType === "video" ||
		input.mediaType === "document";
	if (captionSupported && input.caption && input.caption.trim().length > 0) {
		mediaObj.caption = input.caption.trim();
	}
	if (input.mediaType === "document" && input.filename) {
		mediaObj.filename = input.filename;
	}
	return {
		messaging_product: "whatsapp",
		recipient_type: "individual",
		to: input.to,
		type: input.mediaType,
		[input.mediaType]: mediaObj,
	};
};

/**
 * POST an outbound media message to Meta's Graph API.
 *
 * Throws `MetaMediaSendError` on non-2xx. Returns the provider message id
 * when available (Meta returns it under `messages[0].id`).
 */
export const sendMediaMessage = async (
	input: SendMediaMessageInput,
): Promise<SendMediaMessageResult> => {
	const fetchImpl = input.fetchImpl ?? fetch;
	const apiVersion = input.apiVersion ?? resolveProviderApiVersion();
	const url = `${GRAPH_BASE}/${apiVersion}/${encodeURIComponent(input.phoneNumberId)}/messages`;
	const payload = buildSendMediaPayload({
		to: input.to,
		mediaType: input.mediaType,
		mediaUrl: input.mediaUrl,
		caption: input.caption,
		filename: input.filename,
	});
	// BORD-1109: minted at dispatch, sent only (never returned or persisted).
	const wirePayload = input.resolveMediaLink
		? await resolveProviderMediaLinks(payload, input.resolveMediaLink)
		: payload;

	const response = await fetchImpl(url, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${input.accessToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify(wirePayload),
	});

	if (!response.ok) {
		const text = await response.text().catch(() => "<unreadable>");
		throw new MetaMediaSendError(
			`meta media send failed (${response.status})`,
			response.status,
			text,
		);
	}

	const raw = (await response.json()) as Record<string, unknown>;
	let providerMessageId: string | null = null;
	const messages = raw.messages;
	if (Array.isArray(messages) && messages.length > 0) {
		const first = messages[0];
		if (first && typeof first === "object" && "id" in first) {
			const id = (first as { id?: unknown }).id;
			if (typeof id === "string") providerMessageId = id;
		}
	}
	return { providerMessageId, raw };
};
