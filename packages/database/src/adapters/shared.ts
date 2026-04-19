import { randomUUID } from "node:crypto";
import type {
	AccountAlert,
	AccountAlertSeverity,
	AccountAlertStatus,
	AuditLogEntry,
	BillingSettings,
	Campaign,
	ChannelSettingsSummary,
	Contact,
	Conversation,
	CredentialSource,
	CredentialStatus,
	CredentialValidationStatus,
	CustomerDataSettings,
	DeveloperEndpoint,
	IntegrationInstall,
	Journey,
	Message,
	OnboardingStatus,
	OperationsSnapshot,
	Operator,
	OperatorAccessState,
	OutboxJob,
	RuntimeStatus,
	SettingsOverview,
	Tag,
	Template,
	WebhookDelivery,
	WorkspaceAccessSettings,
	WorkspaceContext,
	WorkspaceInviteStatus,
	WorkspaceInviteSummary,
	WorkspaceMemberRole,
	WorkspaceSecretKind,
} from "@repo/domain";
import {
	buildMetaSendPayload,
	detectConsentKeyword,
	extractMetaWebhookSignals,
	fetchMetaTemplates,
	type NormalizedWebhookAccountAlert,
	parseMetaSendResponse,
	providerConstraints,
	resolveProviderApiVersion,
	validateSendEligibility,
	validateTemplateSend,
	webhookEnvelopeSchema,
} from "@repo/whatsapp";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
	keys,
	resolveSupabasePublicKey,
	resolveSupabaseServerKey,
} from "../../keys";
import type {
	Database,
	Json,
	RecordWebhookEventInput,
	Row,
	TablesInsert,
	TablesUpdate,
} from "../../types";
import {
	listWorkspaceSecretBindings,
	readWorkspaceSecret,
	storeWorkspaceSecret,
	updateWorkspaceSecretValidation,
} from "../vault-store";

import { normalizeEmail } from "./workspaces";

// ─── SHARED domain ───

export const nowIso = () => new Date().toISOString();


export const addHours = (timestamp: string, hours: number) =>
	new Date(Date.parse(timestamp) + hours * 60 * 60 * 1000).toISOString();


export const resolvePublicUrl = (value: string | undefined, fallback: string) => {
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


export const extractPayloadRecord = (payload: Json): Record<string, unknown> | null =>
	payload && typeof payload === "object" && !Array.isArray(payload)
		? (payload as Record<string, unknown>)
		: null;


export const toJson = (value: unknown): Json =>
	JSON.parse(JSON.stringify(value ?? null)) as Json;


export const resolveEffectiveProviderApiVersion = (env = keys()) => {
	const resolved = resolveProviderApiVersion(env);
	const legacyVersion = env.WHATSAPP_PROVIDER_API_VERSION?.trim();
	const primaryVersion = env.WHATSAPP_META_API_VERSION?.trim();

	if (legacyVersion && primaryVersion && legacyVersion !== primaryVersion) {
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
): Contact => ({
	id: row.id,
	externalReferenceId: row.external_reference_id ?? row.phone_e164,
	name: row.name ?? row.phone_e164,
	phoneNumber: row.phone_e164,
	email: row.email ?? undefined,
	locale: row.locale,
	subscriberStatus: mapSubscriberStatus(row.subscriber_status),
	totalOrders: row.total_orders,
	lifetimeValue: row.lifetime_value_cents / 100,
	lastInboundAt: row.last_inbound_at ?? undefined,
	lastOutboundAt: row.last_outbound_at ?? undefined,
	notes: [],
	tags,
});


export const mapWebhookRow = (row: Row<"webhook_events">): WebhookDelivery => ({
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
	scheduledAt: row.scheduled_at,
	startedAt: row.started_at ?? undefined,
	finishedAt: row.finished_at ?? undefined,
	attemptCount: row.attempt_count,
	maxAttempts: row.max_attempts,
	dedupeKey: row.dedupe_key ?? undefined,
	lastError: row.last_error ?? undefined,
	payloadSummary: summarizeJobPayload(row.payload),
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

