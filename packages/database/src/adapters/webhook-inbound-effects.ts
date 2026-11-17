/**
 * BORD-1093 (MSG-06): honest side-effect status for inbound messages.
 *
 * Before: every post-insert side effect was gated on "the message did not
 * exist before this attempt". A job that failed after the insert was retried,
 * found the message, and silently skipped consent, journeys, auto-reply and the
 * GB-Agent draft for good.
 *
 * With WEBHOOK_EFFECT_LEDGER=true:
 *   - the webhook event that inserts a message stamps it as the owner of its
 *     effects (`payload.inboundEffects`, written in the same INSERT);
 *   - each completed effect group is recorded as a `message_events` row keyed
 *     `effect:<message_id>:<group>` (unique per workspace → idempotent);
 *   - a retry/replay of the owning event re-runs only the groups without a
 *     record. Other events carrying the same message (duplicates) and legacy
 *     messages without the stamp keep today's "skip" behaviour.
 *
 * Flag off: exactly today's gating (owned = inserted in this attempt).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json, Row } from "../../types";
import { extractPayloadRecord } from "./shared";

export const INBOUND_EFFECT_GROUPS = [
	"auto_unarchive",
	"consent_opt_in",
	"consent_keyword",
	"contact_created_journeys",
	"journey_resume",
	"auto_reply",
	"gb_draft",
	"click_events",
] as const;

export type InboundEffectGroup = (typeof INBOUND_EFFECT_GROUPS)[number];

export const INBOUND_EFFECT_EVENT_TYPE = "webhook.inbound_effect";

export const inboundEffectProviderEventId = (
	messageId: string,
	group: InboundEffectGroup,
) => `effect:${messageId}:${group}`;

/** Stamp stored in `messages.payload.inboundEffects` at insert time. */
export const buildInboundEffectsMarker = (input: {
	readonly webhookEventId: string;
	readonly newContact: boolean;
}): Record<string, Json> => ({
	v: 1,
	owner: input.webhookEventId,
	newContact: input.newContact,
});

export interface InboundEffectGate {
	/** This webhook event owns the message's effects (new, or its own retry). */
	readonly owned: boolean;
	/** Contact novelty as of the first attempt (not "contact existed now"). */
	readonly newContact: boolean;
	shouldRun(group: InboundEffectGroup): boolean;
	markDone(group: InboundEffectGroup): void;
	/** Persist completed groups (no-op when the ledger is off). */
	flush(admin: SupabaseClient<Database>): Promise<void>;
}

const readMarker = (payload: Json) => {
	const marker = extractPayloadRecord(payload)?.inboundEffects;
	if (typeof marker !== "object" || marker === null || Array.isArray(marker)) {
		return null;
	}
	const record = marker as Record<string, unknown>;
	return {
		owner: typeof record.owner === "string" ? record.owner : null,
		newContact: record.newContact === true,
	};
};

export const resolveInboundEffectGate = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly ledgerEnabled: boolean;
		readonly workspaceId: string;
		readonly webhookEventId: string;
		readonly message: Row<"messages">;
		readonly existedBefore: boolean;
		readonly isNewContact: boolean;
	},
): Promise<InboundEffectGate> => {
	if (!input.ledgerEnabled) {
		const owned = !input.existedBefore;
		return {
			owned,
			newContact: input.isNewContact,
			// Legacy: click events ran on every attempt; the rest only when new.
			shouldRun: (group) => group === "click_events" || owned,
			markDone: () => undefined,
			flush: async () => undefined,
		};
	}

	const marker = readMarker(input.message.payload);
	const owned = !input.existedBefore || marker?.owner === input.webhookEventId;
	const newContact = input.existedBefore
		? (marker?.newContact ?? false)
		: input.isNewContact;
	const completed = new Set<string>();
	if (owned && input.existedBefore) {
		const keys = INBOUND_EFFECT_GROUPS.map((group) =>
			inboundEffectProviderEventId(input.message.id, group),
		);
		const done = await admin
			.from("message_events")
			.select("provider_event_id")
			.eq("workspace_id", input.workspaceId)
			.in("provider_event_id", keys);
		if (done.error) {
			throw new Error(`load inbound effect ledger: ${done.error.message}`);
		}
		for (const row of done.data ?? []) {
			if (row.provider_event_id) completed.add(row.provider_event_id);
		}
	}
	const pending = new Set<InboundEffectGroup>();
	const isDone = (group: InboundEffectGroup) =>
		completed.has(inboundEffectProviderEventId(input.message.id, group));

	return {
		owned,
		newContact,
		shouldRun: (group) => owned && !isDone(group),
		markDone: (group) => {
			if (!owned || isDone(group)) return;
			completed.add(inboundEffectProviderEventId(input.message.id, group));
			pending.add(group);
		},
		flush: async (client) => {
			if (pending.size === 0) return;
			const groups = [...pending];
			const result = await client.from("message_events").upsert(
				groups.map((group) => ({
					workspace_id: input.workspaceId,
					message_id: input.message.id,
					event_type: INBOUND_EFFECT_EVENT_TYPE,
					provider_event_id: inboundEffectProviderEventId(
						input.message.id,
						group,
					),
					payload: { group, webhookEventId: input.webhookEventId },
				})),
				{ onConflict: "workspace_id,provider_event_id" },
			);
			if (result.error) {
				throw new Error(
					`record inbound effect ledger: ${result.error.message}`,
				);
			}
			for (const group of groups) pending.delete(group);
		},
	};
};
