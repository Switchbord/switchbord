/**
 * BORD-87: Interactive message sender — quick reply buttons and list messages
 *
 * Sends interactive WhatsApp messages (quick reply buttons and list messages)
 * via the Meta Cloud API, and logs the outgoing event in messaging_events.
 */
import { randomUUID } from "node:crypto";
import type {
	ListRow,
	ListSection,
	QuickReplyButton,
} from "@repo/domain";
import {
	buildMetaSendPayload,
	parseMetaSendResponse,
} from "@repo/whatsapp";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { keys, resolveSupabaseServerKey } from "../../keys";
import type { Database, Json } from "../../types";
import { readWorkspaceSecret } from "../vault-store";
import {
	expectData,
	resolveEffectiveProviderApiVersion,
} from "./shared";

// ─── Internal admin client (avoids circular import from ./impl) ───

const createInteractiveMessagesClient = (): SupabaseClient<Database> => {
	const env = keys();
	return createClient<Database>(
		env.NEXT_PUBLIC_SUPABASE_URL,
		resolveSupabaseServerKey(env),
	);
};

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
		.eq("is_active", true)
		.order("created_at", { ascending: true })
		.limit(1)
		.maybeSingle();

	return expectData(result.data, result.error, "resolve workspace channel");
};

/** Insert a row into messaging_events for the outgoing interactive message. */
const insertOutgoingEvent = async (
	admin: SupabaseClient<Database>,
	input: {
		workspaceId: string;
		messageId: string;
		interactiveType: "button" | "list";
		body: string;
		phoneNumber: string;
	},
) => {
	const { error } = await admin.from("messaging_events").insert({
		workspace_id: input.workspaceId,
		event_type: "message.sent",
		entity_id: input.messageId,
		entity_type: "message",
		payload: {
			interactiveType: input.interactiveType,
			body: input.body,
			to: input.phoneNumber,
		} as unknown as Json,
		category: "interactive",
	});

	if (error) {
		// Fail-open: log but never throw
		console.warn(
			`[interactive-messages] failed to insert outgoing event for message ${input.messageId}: ${error.message}`,
		);
	}
};

// ─── Public API ───

/**
 * Send an interactive message with quick reply buttons via Meta Cloud API.
 * Max 3 buttons per WhatsApp specification.
 */
export const sendQuickReply = async (
	workspaceId: string,
	phoneNumber: string,
	body: string,
	buttons: readonly QuickReplyButton[],
): Promise<{
	success: boolean;
	messageId: string;
	providerMessageId?: string;
	error?: string;
}> => {
	if (buttons.length === 0) {
		return {
			success: false,
			messageId: randomUUID(),
			error: "At least one button is required",
		};
	}
	if (buttons.length > 3) {
		return {
			success: false,
			messageId: randomUUID(),
			error: "Maximum of 3 quick reply buttons allowed",
		};
	}

	const env = keys();
	const messageId = randomUUID();

	try {
		const admin = createInteractiveMessagesClient();

		const channel = await resolveWorkspaceChannel(admin, workspaceId);
		const accessToken = await readWorkspaceSecret({
			workspaceId,
			kind: "meta-access-token",
			fallbackValue: env.WHATSAPP_META_ACCESS_TOKEN,
		});

		if (!accessToken) {
			return {
				success: false,
				messageId,
				error: "Meta access token is not configured",
			};
		}

		const payload = buildMetaSendPayload({
			to: phoneNumber,
			body,
			sendMode: "interactive",
			interactiveType: "button",
			interactiveBody: body,
			interactiveButtons: buttons.map((btn) => ({
				id: btn.id,
				title: btn.title,
			})),
		});

		const apiVersion = resolveEffectiveProviderApiVersion(env);
		const endpoint = `https://graph.facebook.com/${apiVersion}/${channel.phone_number_id}/messages`;

		// Fire-and-forget event logging
		void insertOutgoingEvent(admin, {
			workspaceId,
			messageId,
			interactiveType: "button",
			body,
			phoneNumber,
		});

		const response = await fetch(endpoint, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${accessToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify(payload),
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
		const message =
			error instanceof Error ? error.message : "Unknown error";
		return {
			success: false,
			messageId,
			error: `Failed to send quick reply: ${message}`,
		};
	}
};

/**
 * Send an interactive list message via Meta Cloud API.
 */
export const sendListMessage = async (
	workspaceId: string,
	phoneNumber: string,
	body: string,
	buttonText: string,
	sections: readonly ListSection[],
): Promise<{
	success: boolean;
	messageId: string;
	providerMessageId?: string;
	error?: string;
}> => {
	if (sections.length === 0) {
		return {
			success: false,
			messageId: randomUUID(),
			error: "At least one section is required",
		};
	}

	const env = keys();
	const messageId = randomUUID();

	try {
		const admin = createInteractiveMessagesClient();

		const channel = await resolveWorkspaceChannel(admin, workspaceId);
		const accessToken = await readWorkspaceSecret({
			workspaceId,
			kind: "meta-access-token",
			fallbackValue: env.WHATSAPP_META_ACCESS_TOKEN,
		});

		if (!accessToken) {
			return {
				success: false,
				messageId,
				error: "Meta access token is not configured",
			};
		}

		const payload = buildMetaSendPayload({
			to: phoneNumber,
			body,
			sendMode: "interactive",
			interactiveType: "list",
			interactiveBody: body,
			interactiveListButtonLabel: buttonText,
			interactiveListSections: sections.map((section) => ({
				title: section.title,
				rows: section.rows.map((row: ListRow) => ({
					id: row.id,
					title: row.title,
					...(row.description ? { description: row.description } : {}),
				})),
			})),
		});

		const apiVersion = resolveEffectiveProviderApiVersion(env);
		const endpoint = `https://graph.facebook.com/${apiVersion}/${channel.phone_number_id}/messages`;

		// Fire-and-forget event logging
		void insertOutgoingEvent(admin, {
			workspaceId,
			messageId,
			interactiveType: "list",
			body,
			phoneNumber,
		});

		const response = await fetch(endpoint, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${accessToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify(payload),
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
		const message =
			error instanceof Error ? error.message : "Unknown error";
		return {
			success: false,
			messageId,
			error: `Failed to send list message: ${message}`,
		};
	}
};
