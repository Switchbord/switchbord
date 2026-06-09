import type { SupabaseClient } from "@supabase/supabase-js";
import { keys } from "../../keys";
import type { Database, Json } from "../../types";
import { readWorkspaceSecret } from "../vault-store";
import { resolveMetaCapiBindingForChannel } from "./meta-capi-bindings";
import { buildBusinessMessagingCapiPayload } from "./meta-capi-payload";
import { resolveEffectiveProviderApiVersion } from "./shared";

type MetaCapiEventRow = {
	readonly id: string;
	readonly workspace_id: string;
	readonly channel_id: string | null;
	readonly dataset_id: string;
	readonly event_name: string;
	readonly event_time: string;
	readonly event_id: string;
	readonly user_data: Json | null;
	readonly custom_data: Json | null;
	readonly status: string;
	readonly attempt_count?: number | null;
	readonly max_attempts?: number | null;
};

export type MetaCapiDispatchResult = {
	readonly status: "sent" | "dry_run" | "failed";
	readonly summary: string;
};

const GRAPH_BASE = "https://graph.facebook.com";

const asRecord = (value: unknown): Record<string, unknown> =>
	value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};

const updateEvent = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly id: string;
		readonly patch: Record<string, unknown>;
	},
) => {
	// biome-ignore lint/suspicious/noExplicitAny: meta_capi_events pending generated-types refresh.
	const result = await (admin as any)
		.from("meta_capi_events")
		.update({ ...input.patch, updated_at: new Date().toISOString() })
		.eq("workspace_id", input.workspaceId)
		.eq("id", input.id);
	if (result.error) {
		throw new Error(`update meta capi event: ${result.error.message}`);
	}
};

const loadEvent = async (
	admin: SupabaseClient<Database>,
	input: { readonly eventId: string; readonly workspaceId: string },
): Promise<MetaCapiEventRow> => {
	// biome-ignore lint/suspicious/noExplicitAny: meta_capi_events pending generated-types refresh.
	const byId = (admin as any)
		.from("meta_capi_events")
		.select("*")
		.eq("workspace_id", input.workspaceId)
		.eq("id", input.eventId);
	let result = await byId.maybeSingle();
	if (!result.data && !result.error) {
		// Compatibility with early callers that used the deterministic Meta event_id
		// in the outbox payload instead of the ledger row id. The outbox job's
		// workspace_id remains the DB-enforced tenant boundary for both paths.
		// biome-ignore lint/suspicious/noExplicitAny: meta_capi_events pending generated-types refresh.
		const byEventId = (admin as any)
			.from("meta_capi_events")
			.select("*")
			.eq("workspace_id", input.workspaceId)
			.eq("event_id", input.eventId);
		result = await byEventId.maybeSingle();
	}
	if (result.error)
		throw new Error(`load meta capi event: ${result.error.message}`);
	if (!result.data)
		throw new Error(`meta_capi_event_not_found:${input.eventId}`);
	return result.data as MetaCapiEventRow;
};

const parseMetaResponse = async (response: Response): Promise<unknown> => {
	const text = await response.text();
	if (!text) return {};
	try {
		return JSON.parse(text) as unknown;
	} catch {
		return { body: text.slice(0, 1000) };
	}
};

const errorText = (status: number, body: unknown) =>
	`graph_${status}:${JSON.stringify(body).slice(0, 500)}`;

export async function dispatchMetaCapiEventInSupabase(
	admin: SupabaseClient<Database>,
	input: { readonly eventId: string; readonly workspaceId: string },
): Promise<MetaCapiDispatchResult> {
	const event = await loadEvent(admin, input);
	if (event.status === "sent" || event.status === "dry_run") {
		return {
			status: event.status,
			summary: `skipped already-${event.status} Meta CAPI ${event.event_name} event ${event.event_id}`,
		};
	}
	if (!event.channel_id) {
		await updateEvent(admin, {
			workspaceId: event.workspace_id,
			id: event.id,
			patch: { status: "failed", last_error: "meta_capi_missing_channel" },
		});
		return {
			status: "failed",
			summary: `failed Meta CAPI ${event.event_name} event ${event.event_id}: missing channel`,
		};
	}
	const binding = await resolveMetaCapiBindingForChannel(admin, {
		workspaceId: event.workspace_id,
		channelId: event.channel_id,
		includeDisabled: true,
	});
	if (!binding?.enabled) {
		await updateEvent(admin, {
			workspaceId: event.workspace_id,
			id: event.id,
			patch: { status: "failed", last_error: "meta_capi_binding_disabled" },
		});
		return {
			status: "failed",
			summary: `failed Meta CAPI ${event.event_name} event ${event.event_id}: binding disabled`,
		};
	}
	if (
		!binding.dryRun &&
		(binding.healthStatus !== "ok" || !binding.lastVerifiedAt)
	) {
		await updateEvent(admin, {
			workspaceId: event.workspace_id,
			id: event.id,
			patch: {
				status: "failed",
				last_error: "meta_capi_binding_not_verified",
			},
		});
		return {
			status: "failed",
			summary: `failed Meta CAPI ${event.event_name} event ${event.event_id}: binding not verified`,
		};
	}
	if (!binding.allowedEventNames.includes(event.event_name as never)) {
		await updateEvent(admin, {
			workspaceId: event.workspace_id,
			id: event.id,
			patch: { status: "failed", last_error: "meta_capi_event_not_allowed" },
		});
		return {
			status: "failed",
			summary: `failed Meta CAPI ${event.event_name} event ${event.event_id}: event not allowed`,
		};
	}
	const payload = buildBusinessMessagingCapiPayload({
		eventName: event.event_name,
		eventTime: event.event_time,
		eventId: event.event_id,
		userData: {
			...asRecord(event.user_data),
			page_id: asRecord(event.user_data).page_id ?? binding.pageId,
		},
		customData: asRecord(event.custom_data),
		testEventCode: binding.testEventCode,
	});
	if (binding.dryRun) {
		await updateEvent(admin, {
			workspaceId: event.workspace_id,
			id: event.id,
			patch: {
				status: "dry_run",
				meta_response: { dryRun: true, payloadPreview: payload } as Json,
				last_error: null,
			},
		});
		return {
			status: "dry_run",
			summary: `dry-run Meta CAPI ${event.event_name} event ${event.event_id}`,
		};
	}
	const env = keys();
	const accessToken = await readWorkspaceSecret({
		workspaceId: event.workspace_id,
		kind: "meta-access-token",
		fallbackValue:
			process.env.NODE_ENV === "production"
				? undefined
				: env.WHATSAPP_META_ACCESS_TOKEN,
	});
	if (!accessToken?.trim()) {
		await updateEvent(admin, {
			workspaceId: event.workspace_id,
			id: event.id,
			patch: { status: "failed", last_error: "missing_meta_access_token" },
		});
		return {
			status: "failed",
			summary: `failed Meta CAPI ${event.event_name} event ${event.event_id}: missing token`,
		};
	}
	const apiVersion = resolveEffectiveProviderApiVersion();
	let response: Response;
	try {
		response = await fetch(
			`${GRAPH_BASE}/${apiVersion}/${encodeURIComponent(binding.datasetId)}/events`,
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${accessToken.trim()}`,
					"Content-Type": "application/json",
				},
				body: JSON.stringify(payload),
			},
		);
	} catch (error) {
		const nextAttempt = (event.attempt_count ?? 0) + 1;
		const exhausted = nextAttempt >= (event.max_attempts ?? 5);
		const lastError =
			`network:${error instanceof Error ? error.message : String(error)}`.slice(
				0,
				500,
			);
		await updateEvent(admin, {
			workspaceId: event.workspace_id,
			id: event.id,
			patch: {
				status: exhausted ? "failed" : "pending",
				attempt_count: nextAttempt,
				last_error: lastError,
				next_retry_at: exhausted
					? null
					: new Date(Date.now() + 60_000).toISOString(),
			},
		});
		if (exhausted) {
			return {
				status: "failed",
				summary: `failed Meta CAPI ${event.event_name} event ${event.event_id}: ${lastError}`,
			};
		}
		throw new Error(`meta_capi_retryable_network:${lastError}`);
	}
	const metaResponse = await parseMetaResponse(response);
	if (response.ok) {
		await updateEvent(admin, {
			workspaceId: event.workspace_id,
			id: event.id,
			patch: {
				status: "sent",
				attempt_count: (event.attempt_count ?? 0) + 1,
				meta_response: metaResponse as Json,
				sent_at: new Date().toISOString(),
				last_error: null,
			},
		});
		return {
			status: "sent",
			summary: `sent Meta CAPI ${event.event_name} event ${event.event_id}`,
		};
	}
	const lastError = errorText(response.status, metaResponse);
	if (response.status >= 500 || response.status === 429) {
		const nextAttempt = (event.attempt_count ?? 0) + 1;
		const exhausted = nextAttempt >= (event.max_attempts ?? 5);
		await updateEvent(admin, {
			workspaceId: event.workspace_id,
			id: event.id,
			patch: {
				status: exhausted ? "failed" : "pending",
				attempt_count: nextAttempt,
				last_error: lastError,
				meta_response: metaResponse as Json,
				next_retry_at: exhausted
					? null
					: new Date(Date.now() + 60_000).toISOString(),
			},
		});
		if (exhausted) {
			return {
				status: "failed",
				summary: `failed Meta CAPI ${event.event_name} event ${event.event_id}: ${lastError}`,
			};
		}
		throw new Error(`meta_capi_retryable_${response.status}:${lastError}`);
	}
	await updateEvent(admin, {
		workspaceId: event.workspace_id,
		id: event.id,
		patch: {
			status: "failed",
			attempt_count: (event.attempt_count ?? 0) + 1,
			last_error: lastError,
			meta_response: metaResponse as Json,
		},
	});
	return {
		status: "failed",
		summary: `failed Meta CAPI ${event.event_name} event ${event.event_id}: ${lastError}`,
	};
}
