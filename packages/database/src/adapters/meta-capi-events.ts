import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types";
import type { MetaCapiEventName } from "./meta-capi-bindings";

export type { MetaCapiEventName } from "./meta-capi-bindings";

export interface QueueMetaCapiEventInput {
	readonly workspaceId: string;
	readonly channelId: string | null;
	readonly contactId: string | null;
	readonly conversationId: string | null;
	readonly attributionId: string | null;
	readonly datasetId: string;
	readonly eventName: MetaCapiEventName;
	readonly eventTime: string;
	readonly eventId: string;
	readonly userData: Record<string, unknown>;
	readonly customData: Record<string, unknown>;
	readonly dryRun?: boolean;
	readonly suppressedReason?: string | null;
}

export type MetaCapiEventIdInput =
	| {
			readonly eventName: "Lead" | "QualifiedLead";
			readonly workspaceId: string;
			readonly conversationId: string;
			readonly attributionId: string;
	  }
	| {
			readonly eventName: "QuoteRequested";
			readonly workspaceId: string;
			readonly reservationTravioId: string;
			readonly attributionId: string;
	  }
	| {
			readonly eventName: "Purchase";
			readonly workspaceId: string;
			readonly reservationTravioId: string;
			readonly confirmationTimestamp: string;
	  };

const stableJson = (value: unknown): string => {
	if (value === null || typeof value !== "object") return JSON.stringify(value);
	if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
	const record = value as Record<string, unknown>;
	return `{${Object.keys(record)
		.sort()
		.map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`)
		.join(",")}}`;
};

export const hashMetaCapiPayload = (value: unknown): string =>
	createHash("sha256").update(stableJson(value)).digest("hex");

export const buildMetaCapiEventId = (input: MetaCapiEventIdInput): string => {
	switch (input.eventName) {
		case "Lead":
			return `meta-capi:lead:${input.workspaceId}:${input.conversationId}:${input.attributionId}`;
		case "QualifiedLead":
			return `meta-capi:qualified-lead:${input.workspaceId}:${input.conversationId}:${input.attributionId}`;
		case "QuoteRequested":
			return `meta-capi:quote:${input.workspaceId}:${input.reservationTravioId}:${input.attributionId}`;
		case "Purchase":
			return `meta-capi:purchase:${input.workspaceId}:${input.reservationTravioId}:${input.confirmationTimestamp}`;
	}
};

const readExistingByEventId = async (
	admin: SupabaseClient<Database>,
	input: { readonly workspaceId: string; readonly eventId: string },
): Promise<{ readonly id: string } | null> => {
	// biome-ignore lint/suspicious/noExplicitAny: meta_capi_events pending generated-types refresh.
	const result = await (admin as any)
		.from("meta_capi_events")
		.select("id")
		.eq("workspace_id", input.workspaceId)
		.eq("event_id", input.eventId)
		.maybeSingle();
	if (result.error) {
		throw new Error(`read meta capi event: ${result.error.message}`);
	}
	return (result.data as { id: string } | null) ?? null;
};

export async function queueMetaCapiEventInSupabase(
	admin: SupabaseClient<Database>,
	input: QueueMetaCapiEventInput,
): Promise<{ id: string; inserted: boolean }> {
	const status = input.suppressedReason
		? "suppressed"
		: input.dryRun === true
			? "dry_run"
			: "pending";
	const hash = hashMetaCapiPayload({
		event_name: input.eventName,
		event_time: input.eventTime,
		event_id: input.eventId,
		user_data: input.userData,
		custom_data: input.customData,
	});
	// biome-ignore lint/suspicious/noExplicitAny: meta_capi_events pending generated-types refresh.
	const result = await (admin as any)
		.from("meta_capi_events")
		.upsert(
			{
				workspace_id: input.workspaceId,
				channel_id: input.channelId,
				contact_id: input.contactId,
				conversation_id: input.conversationId,
				attribution_id: input.attributionId,
				dataset_id: input.datasetId,
				event_name: input.eventName,
				event_time: input.eventTime,
				event_id: input.eventId,
				action_source: "business_messaging",
				messaging_channel: "whatsapp",
				user_data: input.userData as Json,
				custom_data: input.customData as Json,
				payload_hash: hash,
				status,
				attempt_count: 0,
				max_attempts: 5,
				last_error: input.suppressedReason ?? null,
			},
			{
				onConflict: "workspace_id,event_id",
				ignoreDuplicates: true,
			},
		)
		.select("id");
	if (result.error) {
		throw new Error(`insert meta capi event: ${result.error.message}`);
	}
	const inserted = ((result.data ?? []) as Array<{ id: string }>)[0] ?? null;
	if (inserted) return { id: inserted.id, inserted: true };
	const existing = await readExistingByEventId(admin, input);
	if (existing) return { id: existing.id, inserted: false };
	throw new Error(
		`insert meta capi event: duplicate row not found (${input.eventId})`,
	);
}
