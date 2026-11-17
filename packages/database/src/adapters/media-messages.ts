/**
 * BORD-86: Rich media message sender — image, video, document, audio
 *
 * Sends rich media WhatsApp messages via the Meta Cloud API,
 * and logs the outgoing event in messaging_events.
 */
import { randomUUID } from "node:crypto";
import type { MediaType } from "@repo/domain";
import { parseMetaSendResponse } from "@repo/whatsapp";
import type { SupabaseClient } from "@supabase/supabase-js";
import { keys } from "../../keys";
import type { Database, Json } from "../../types";
import { createAdminClient } from "../admin-client";
import { resolveChannelAccessToken } from "./provider-accounts";
import { mintProviderMediaLinks } from "./provider-media-links";
import { expectData, resolveEffectiveProviderApiVersion } from "./shared";

// ─── Helpers ───

/** Resolve the active channel (phone_number_id) for a workspace. */
const resolveWorkspaceChannel = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
) => {
	const result = await admin
		.from("channels")
		.select("id, phone_number_id, is_active")
		.eq("workspace_id", workspaceId)
		.eq("provider", "meta_whatsapp_cloud")
		.eq("is_active", true)
		.order("created_at", { ascending: true })
		.limit(1)
		.maybeSingle();

	return expectData(result.data, result.error, "resolve workspace channel");
};

/** Build the Meta API payload for a media message. */
const buildMediaPayload = (
	phoneNumber: string,
	mediaType: MediaType,
	url: string,
	caption?: string,
	filename?: string,
) => {
	const base: Record<string, unknown> = {
		messaging_product: "whatsapp",
		to: phoneNumber,
		type: mediaType,
	};

	const mediaObj: Record<string, unknown> = { link: url };

	if (caption && (mediaType === "image" || mediaType === "video")) {
		mediaObj.caption = caption;
	}
	if (filename && mediaType === "document") {
		mediaObj.filename = filename;
	}

	base[mediaType] = mediaObj;
	return base;
};

/** Insert a row into messaging_events for the outgoing media message. */
const insertOutgoingEvent = async (
	admin: SupabaseClient<Database>,
	input: {
		workspaceId: string;
		messageId: string;
		mediaType: MediaType;
		url: string;
		phoneNumber: string;
	},
) => {
	const { error } = await admin.from("messaging_events").insert({
		workspace_id: input.workspaceId,
		event_type: "message.sent",
		entity_id: input.messageId,
		entity_type: "message",
		payload: {
			mediaType: input.mediaType,
			url: input.url,
			to: input.phoneNumber,
		} as unknown as Json,
		category: "media",
	});

	if (error) {
		// Fail-open: log but never throw
		console.warn(
			`[media-messages] failed to insert outgoing event for message ${input.messageId}: ${error.message}`,
		);
	}
};

// ─── Shared send logic ───

const sendMediaMessage = async (
	workspaceId: string,
	phoneNumber: string,
	mediaType: MediaType,
	url: string,
	caption?: string,
	filename?: string,
): Promise<{
	success: boolean;
	messageId: string;
	providerMessageId?: string;
	error?: string;
}> => {
	const env = keys();
	const messageId = randomUUID();

	try {
		const admin = createAdminClient();

		const channel = await resolveWorkspaceChannel(admin, workspaceId);
		const accessToken = await resolveChannelAccessToken(admin, {
			workspaceId,
			channelId: channel.id,
		});

		if (!accessToken) {
			return {
				success: false,
				messageId,
				error: "Meta access token is not configured",
			};
		}

		const payload = buildMediaPayload(
			phoneNumber,
			mediaType,
			url,
			caption,
			filename,
		);
		// BORD-1109: mint the provider link at send time; the event below keeps
		// the stored URL. A failure (MediaLinkResolutionError) sends nothing and
		// returns `Failed to send <type> message: media_link_presign_failed`.
		const wirePayload = await mintProviderMediaLinks(payload, { workspaceId });

		const apiVersion = resolveEffectiveProviderApiVersion(env);
		const endpoint = `https://graph.facebook.com/${apiVersion}/${channel.phone_number_id}/messages`;

		// Fire-and-forget event logging
		void insertOutgoingEvent(admin, {
			workspaceId,
			messageId,
			mediaType,
			url,
			phoneNumber,
		});

		const response = await fetch(endpoint, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${accessToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify(wirePayload),
		});

		const rawResponse = (await response.json().catch(() => null)) as unknown;
		const parsedResponse = parseMetaSendResponse(rawResponse);

		if (!response.ok || !parsedResponse) {
			const responseRecord =
				typeof rawResponse === "object" &&
				rawResponse !== null &&
				!Array.isArray(rawResponse)
					? (rawResponse as Record<string, unknown>)
					: null;
			const errorRecord =
				responseRecord?.error &&
				typeof responseRecord.error === "object" &&
				!Array.isArray(responseRecord.error)
					? (responseRecord.error as Record<string, unknown>)
					: null;
			const errorMsg =
				typeof errorRecord?.message === "string"
					? errorRecord.message
					: `Meta API returned status ${response.status}`;

			return {
				success: false,
				messageId,
				error: errorMsg,
			};
		}

		const providerMessageId = parsedResponse.messages[0]?.id;

		return {
			success: true,
			messageId,
			providerMessageId,
		};
	} catch (error) {
		const message = error instanceof Error ? error.message : "Unknown error";
		return {
			success: false,
			messageId,
			error: `Failed to send ${mediaType} message: ${message}`,
		};
	}
};

// ─── Public API ───

/**
 * Send an image message via Meta Cloud API.
 */
export const sendImageMessage = async (
	workspaceId: string,
	phoneNumber: string,
	url: string,
	caption?: string,
) => sendMediaMessage(workspaceId, phoneNumber, "image", url, caption);

/**
 * Send a video message via Meta Cloud API.
 */
export const sendVideoMessage = async (
	workspaceId: string,
	phoneNumber: string,
	url: string,
	caption?: string,
) => sendMediaMessage(workspaceId, phoneNumber, "video", url, caption);

/**
 * Send a document message via Meta Cloud API.
 */
export const sendDocumentMessage = async (
	workspaceId: string,
	phoneNumber: string,
	url: string,
	filename?: string,
) =>
	sendMediaMessage(
		workspaceId,
		phoneNumber,
		"document",
		url,
		undefined,
		filename,
	);

/**
 * Send an audio message via Meta Cloud API.
 */
export const sendAudioMessage = async (
	workspaceId: string,
	phoneNumber: string,
	url: string,
) => sendMediaMessage(workspaceId, phoneNumber, "audio", url);

// Re-export the generic sender for direct use by the AI tool layer.
export { sendMediaMessage };
