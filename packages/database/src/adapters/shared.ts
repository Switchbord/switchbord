import type {
	AuditLogEntry,
	Contact,
	IntegrationInstall,
	OutboxJob,
	Tag,
	WebhookDelivery,
} from "@repo/domain";
import { resolveProviderApiVersion } from "@repo/whatsapp";
import type { SupabaseClient } from "@supabase/supabase-js";
import { keys } from "../../keys";
import type { Database, Json, Row } from "../../types";

import { normalizeEmail } from "./workspaces";

// ─── SHARED domain ───

export const nowIso = () => new Date().toISOString();

export const addHours = (timestamp: string, hours: number) =>
	new Date(Date.parse(timestamp) + hours * 60 * 60 * 1000).toISOString();

export const resolvePublicUrl = (
	value: string | undefined,
	fallback: string,
) => {
	const normalized = value?.trim();
	return normalized && normalized.length > 0 ? normalized : fallback;
};

export const _splitEmailList = (value: string | undefined) =>
	(value ?? "")
		.split(/[,\n;]+/)
		.map((candidate) => normalizeEmail(candidate))
		.filter(Boolean);

export const summarizePayload = (
	payload: Record<string, unknown> | null | undefined,
): WebhookDelivery["payloadSummary"] => ({
	object:
		typeof payload?.object === "string" ? payload.object : "unknown_payload",
	entryCount: Array.isArray(payload?.entry) ? payload.entry.length : 0,
});

export const summarizeJobPayload = (payload: Json | undefined) => {
	if (payload == null) {
		return "No payload";
	}

	if (typeof payload === "string") {
		return payload;
	}

	return JSON.stringify(payload).slice(0, 180);
};

export const extractPayloadRecord = (
	payload: Json,
): Record<string, unknown> | null =>
	payload && typeof payload === "object" && !Array.isArray(payload)
		? (payload as Record<string, unknown>)
		: null;

export const toJson = (value: unknown): Json =>
	JSON.parse(JSON.stringify(value ?? null)) as Json;

// The deprecation warning is a config hint, not a per-call event: this runs
// on every AppShell render (getRuntimeIdentity), /health probe and send, so
// it is logged once per process.
let warnedDeprecatedProviderApiVersion = false;

export const resolveEffectiveProviderApiVersion = (env = keys()) => {
	const resolved = resolveProviderApiVersion(env);
	const legacyVersion = env.WHATSAPP_PROVIDER_API_VERSION?.trim();
	const primaryVersion = env.WHATSAPP_META_API_VERSION?.trim();

	if (
		!warnedDeprecatedProviderApiVersion &&
		legacyVersion &&
		primaryVersion &&
		legacyVersion !== primaryVersion
	) {
		warnedDeprecatedProviderApiVersion = true;
		console.warn(
			`WHATSAPP_PROVIDER_API_VERSION (${legacyVersion}) is deprecated and ignored because WHATSAPP_META_API_VERSION (${primaryVersion}) is set.`,
		);
	}

	return resolved;
};

export const parsePositiveNumber = (value: unknown, fallback: number) =>
	typeof value === "number" && Number.isFinite(value) && value > 0
		? value
		: fallback;

export const parseString = (value: unknown, fallback: string) =>
	typeof value === "string" && value.trim().length > 0 ? value : fallback;

export const parseBoolean = (value: unknown, fallback: boolean) =>
	typeof value === "boolean" ? value : fallback;

export const parseIntegrationCategory = (
	value: unknown,
	fallback: IntegrationInstall["category"],
): IntegrationInstall["category"] => {
	switch (value) {
		case "crm":
		case "provider":
		case "marketing":
		case "support":
			return value;
		default:
			return fallback;
	}
};

export const parseIntegrationStatus = (
	value: unknown,
	fallback: IntegrationInstall["status"],
): IntegrationInstall["status"] => {
	switch (value) {
		case "configured":
		case "attention":
		case "planned":
			return value;
		default:
			return fallback;
	}
};

export const mapSubscriberStatus = (
	status: Row<"contacts">["subscriber_status"],
): Contact["subscriberStatus"] => {
	switch (status) {
		case "subscribed":
			return "subscribed";
		case "unsubscribed":
			return "unsubscribed";
		case "pending":
			return "pending";
		default:
			return "unsubscribed";
	}
};

export const mapTagRow = (row: Row<"tags">): Tag => ({
	id: row.id,
	label: row.label,
	tone: row.tone,
});

export const mapContactRow = (
	row: Row<"contacts">,
	tags: readonly Tag[],
): Contact => {
	// `avatar_url` was added in migration 20260423000000_contact_avatars.sql.
	// `last_seen_at` was added in BORD-347. Generated types may lag prod DB,
	// so we read them via a loose cast (repo convention). `consent_state`
	// exists in generated DB types but historically was not exposed on Contact;
	// keep mapping tolerant for older test fixtures.
	const loose = row as unknown as {
		avatar_url?: string | null;
		last_seen_at?: string | null;
		consent_state?: string | null;
	};
	const consentState =
		loose.consent_state === "opted_in" ||
		loose.consent_state === "opted_out" ||
		loose.consent_state === "unknown"
			? loose.consent_state
			: undefined;
	return {
		id: row.id,
		externalReferenceId: row.external_reference_id ?? row.phone_e164,
		name: row.name ?? row.phone_e164,
		phoneNumber: row.phone_e164,
		email: row.email ?? undefined,
		locale: row.locale,
		subscriberStatus: mapSubscriberStatus(row.subscriber_status),
		...(consentState ? { consentState } : {}),
		// BORD-1128: the stored canonical URL, unchanged. apps/api serializes
		// this mapper to API-key clients; the app maps avatars for display at
		// its own boundaries (apps/app/lib/contact-display.ts).
		avatarUrl: loose.avatar_url ?? null,
		waId: row.wa_id ?? null,
		totalOrders: row.total_orders,
		lifetimeValue: row.lifetime_value_cents / 100,
		lastInboundAt: row.last_inbound_at ?? undefined,
		lastOutboundAt: row.last_outbound_at ?? undefined,
		lastSeenAt: loose.last_seen_at ?? null,
		notes: [],
		tags,
	};
};

export const mapWebhookRow = (
	row: Pick<
		Row<"webhook_events">,
		| "id"
		| "source"
		| "direction"
		| "topic"
		| "delivery_id"
		| "dedupe_key"
		| "signature_valid"
		| "processing_status"
		| "attempt_count"
		| "last_error"
		| "received_at"
		| "processed_at"
		| "payload"
	>,
): WebhookDelivery => ({
	id: row.id,
	source: row.source,
	direction: row.direction,
	topic: row.topic ?? undefined,
	deliveryId: row.delivery_id ?? undefined,
	dedupeKey: row.dedupe_key ?? undefined,
	signatureValid: row.signature_valid,
	processingStatus: row.processing_status,
	attemptCount: row.attempt_count,
	lastError: row.last_error ?? undefined,
	receivedAt: row.received_at,
	processedAt: row.processed_at ?? undefined,
	payloadSummary: summarizePayload(extractPayloadRecord(row.payload)),
});

export const mapOutboxRow = (row: Row<"outbox_jobs">): OutboxJob => ({
	id: row.id,
	workspaceId: row.workspace_id,
	jobType: row.job_type,
	status: row.status,
	priority: row.priority,
	createdAt: row.created_at,
	scheduledAt: row.scheduled_at,
	startedAt: row.started_at ?? undefined,
	finishedAt: row.finished_at ?? undefined,
	attemptCount: row.attempt_count,
	maxAttempts: row.max_attempts,
	dedupeKey: row.dedupe_key ?? undefined,
	lastError: row.last_error ?? undefined,
	payloadSummary: summarizeJobPayload(row.payload),
	payload: row.payload,
});

export const mapAuditRow = (row: Row<"audit_logs">): AuditLogEntry => {
	const metadata = extractPayloadRecord(row.metadata);
	const summary =
		typeof metadata?.summary === "string"
			? metadata.summary
			: `${row.action} ${row.entity_type}`;

	return {
		id: String(row.id),
		actorType:
			row.actor_type === "operator" ||
			row.actor_type === "integration" ||
			row.actor_type === "system"
				? row.actor_type
				: "system",
		action: row.action,
		entityType: row.entity_type,
		entityId: row.entity_id ?? undefined,
		createdAt: row.created_at,
		summary,
	};
};

export const expectData = <T>(
	data: T | null,
	error: { message: string } | null,
	context: string,
): T => {
	if (error) {
		throw new Error(`${context}: ${error.message}`);
	}

	if (data == null) {
		throw new Error(`${context}: missing data`);
	}

	return data;
};

export const countRows = async (
	admin: SupabaseClient<Database>,
	table:
		| "campaigns"
		| "contacts"
		| "outbox_jobs"
		| "webhook_events"
		| "audit_logs"
		| "templates"
		| "conversations",
	// biome-ignore lint/suspicious/noExplicitAny: generic query builder callback across multiple table types
	builder: (query: any) => any,
) => {
	const query = builder(
		admin.from(table).select("*", {
			count: "exact",
			head: true,
		}),
	);
	const { count, error } = await query;

	if (error) {
		throw new Error(`count ${table}: ${error.message}`);
	}

	return count ?? 0;
};
