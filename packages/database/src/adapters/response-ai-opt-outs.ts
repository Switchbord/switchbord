import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";
import { recordConsentEventInSupabase } from "./consent";
import { nowIso } from "./shared";

export type PersistResponseAiOptOutInput = {
	readonly workspaceId: string;
	readonly contactId: string;
	readonly channelId?: string | null;
	readonly conversationId?: string | null;
	readonly inboundMessageId: string;
	readonly providerMessageId?: string | null;
	readonly reason: string;
	readonly rawText?: string | null;
};

export type PersistResponseAiOptOutResult = {
	readonly persisted: boolean;
	readonly contactId: string;
};

export const persistResponseAiOptOutInSupabase = async (
	admin: SupabaseClient<Database>,
	input: PersistResponseAiOptOutInput,
): Promise<PersistResponseAiOptOutResult> => {
	const existingResult = await admin
		.from("consent_events")
		.select("id, metadata")
		.eq("workspace_id", input.workspaceId)
		.eq("contact_id", input.contactId)
		.eq("event_type", "opted_out")
		.eq("source", "keyword");

	if (existingResult.error) {
		throw new Error(
			`response ai opt-out: load existing events: ${existingResult.error.message}`,
		);
	}

	const alreadyRecorded = (existingResult.data ?? []).some((event) => {
		const metadata =
			event.metadata &&
			typeof event.metadata === "object" &&
			!Array.isArray(event.metadata)
				? (event.metadata as Record<string, unknown>)
				: {};
		return (
			metadata.inboundMessageId === input.inboundMessageId ||
			(input.providerMessageId != null &&
				metadata.providerMessageId === input.providerMessageId)
		);
	});

	if (!alreadyRecorded) {
		await recordConsentEventInSupabase(admin, {
			workspaceId: input.workspaceId,
			contactId: input.contactId,
			channelId: input.channelId ?? null,
			eventType: "opted_out",
			source: "keyword",
			actor: "system",
			metadata: {
				inboundMessageId: input.inboundMessageId,
				providerMessageId: input.providerMessageId ?? null,
				reason: input.reason,
				rawText: input.rawText ?? null,
			},
		});
	}

	// biome-ignore lint/suspicious/noExplicitAny: generated types may lag consent_state updates in deployed databases.
	const contactUpdate = await (admin as any)
		.from("contacts")
		.update({
			consent_state: "opted_out",
			subscriber_status: "unsubscribed",
			updated_at: nowIso(),
		})
		.eq("workspace_id", input.workspaceId)
		.eq("id", input.contactId)
		.select("id")
		.maybeSingle();

	if (contactUpdate.error || !contactUpdate.data) {
		throw new Error(
			`response ai opt-out: update contact ${input.contactId}: ${contactUpdate.error?.message ?? "no scoped contact matched"}`,
		);
	}

	if (input.conversationId) {
		// biome-ignore lint/suspicious/noExplicitAny: archive columns pending generated types refresh.
		const archiveUpdate = await (admin as any)
			.from("conversations")
			.update({ archived_at: nowIso(), needs_human: true })
			.eq("workspace_id", input.workspaceId)
			.eq("id", input.conversationId)
			.is("archived_at", null);

		if (archiveUpdate.error) {
			throw new Error(
				`response ai opt-out: archive conversation ${input.conversationId}: ${archiveUpdate.error.message}`,
			);
		}
	}

	return { persisted: !alreadyRecorded, contactId: input.contactId };
};
