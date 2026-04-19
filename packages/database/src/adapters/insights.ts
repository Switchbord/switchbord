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

import { countRows, expectData, extractPayloadRecord, mapAuditRow, mapOutboxRow, mapWebhookRow, resolveEffectiveProviderApiVersion } from "./shared";
import { readPrimaryChannel, resolveWorkspaceContext } from "./workspaces";

// ─── INSIGHTS domain ───

export const ACCOUNT_ALERT_SEVERITIES = [
	"critical",
	"high",
	"medium",
	"low",
	"info",
] as const;


export const ACCOUNT_ALERT_STATUSES = ["open", "acknowledged", "resolved"] as const;


export const inferSeverityFromAuditAction = (
	action: string,
	summary: string,
): AccountAlertSeverity => {
	const normalized = `${action} ${summary}`.toLowerCase();
	if (
		normalized.includes("failed") ||
		normalized.includes("dead_letter") ||
		normalized.includes("invalid") ||
		normalized.includes("error")
	) {
		return "critical";
	}
	if (
		normalized.includes("replay") ||
		normalized.includes("blocked") ||
		normalized.includes("revoke")
	) {
		return "high";
	}
	if (
		normalized.includes("warning") ||
		normalized.includes("pending") ||
		normalized.includes("attention")
	) {
		return "medium";
	}
	if (
		normalized.includes("created") ||
		normalized.includes("updated") ||
		normalized.includes("queued")
	) {
		return "low";
	}
	return "info";
};


export const inferStatusFromAuditAction = (
	action: string,
	summary: string,
): AccountAlertStatus => {
	const normalized = `${action} ${summary}`.toLowerCase();
	if (
		normalized.includes("resolved") ||
		normalized.includes("completed") ||
		normalized.includes("processed") ||
		normalized.includes("dispatched")
	) {
		return "resolved";
	}
	if (normalized.includes("ack") || normalized.includes("replay")) {
		return "acknowledged";
	}
	return "open";
};


export const toAccountAlertSeverity = (
	value: string | undefined,
	fallback: AccountAlertSeverity,
): AccountAlertSeverity => {
	if (
		typeof value === "string" &&
		(ACCOUNT_ALERT_SEVERITIES as readonly string[]).includes(value)
	) {
		return value as AccountAlertSeverity;
	}
	return fallback;
};


export const toAccountAlertStatus = (
	value: string | undefined,
	fallback: AccountAlertStatus,
): AccountAlertStatus => {
	if (
		typeof value === "string" &&
		(ACCOUNT_ALERT_STATUSES as readonly string[]).includes(value)
	) {
		return value as AccountAlertStatus;
	}
	return fallback;
};


export const mapAuditRowToAccountAlert = (row: Row<"audit_logs">): AccountAlert => {
	const metadata = extractPayloadRecord(row.metadata);
	const summary =
		typeof metadata?.summary === "string"
			? metadata.summary
			: `${row.action} ${row.entity_type}`;
	const inferredSeverity = inferSeverityFromAuditAction(row.action, summary);
	const inferredStatus = inferStatusFromAuditAction(row.action, summary);
	const severity = toAccountAlertSeverity(
		typeof metadata?.severity === "string" ? metadata.severity : undefined,
		inferredSeverity,
	);
	const status = toAccountAlertStatus(
		typeof metadata?.status === "string" ? metadata.status : undefined,
		inferredStatus,
	);
	const type =
		typeof metadata?.type === "string" && metadata.type.length > 0
			? metadata.type
			: row.action;
	const description =
		typeof metadata?.description === "string" && metadata.description.length > 0
			? metadata.description
			: summary;

	return {
		id: `audit-${row.id}`,
		workspaceId: row.workspace_id,
		severity,
		status,
		type,
		description,
		createdAt: row.created_at,
	};
};


export const mapWebhookRowToAccountAlert = (
	row: Row<"webhook_events">,
): AccountAlert => {
	const payload = extractPayloadRecord(row.payload);
	const summaryBits = [
		row.topic ?? "webhook.event",
		`status=${row.processing_status}`,
		row.last_error ? `error=${row.last_error}` : undefined,
		`signature=${row.signature_valid ? "valid" : "invalid"}`,
	];
	const description = summaryBits.filter(Boolean).join(" · ");
	const severity: AccountAlertSeverity = row.last_error
		? "critical"
		: row.processing_status === "dead_letter" ||
				row.processing_status === "failed"
			? "high"
			: row.signature_valid
				? "low"
				: "high";
	const status: AccountAlertStatus =
		row.processing_status === "processed"
			? "resolved"
			: row.processing_status === "queued" ||
					row.processing_status === "validated"
				? "acknowledged"
				: "open";
	const type =
		typeof payload?.object === "string" && payload.object.length > 0
			? payload.object
			: (row.topic ?? "webhook");

	return {
		id: `webhook-${row.id}`,
		workspaceId: row.workspace_id as string,
		severity,
		status,
		type,
		description,
		createdAt: row.received_at,
	};
};


export const mapOutboxRowToAccountAlert = (row: Row<"outbox_jobs">): AccountAlert => {
	const description = row.last_error
		? `Outbox ${row.job_type} failed: ${row.last_error}`
		: `Outbox ${row.job_type} is ${row.status}`;
	const severity: AccountAlertSeverity = row.last_error
		? "critical"
		: row.status === "failed"
			? "high"
			: row.status === "running" || row.status === "pending"
				? "medium"
				: "low";
	const status: AccountAlertStatus =
		row.status === "completed" || row.status === "cancelled"
			? "resolved"
			: row.status === "running"
				? "acknowledged"
				: "open";

	return {
		id: `outbox-${row.id}`,
		workspaceId: row.workspace_id,
		severity,
		status,
		type: row.job_type,
		description,
		createdAt: row.created_at,
	};
};


export const getRuntimeStatusFromSupabase = async (
	admin: SupabaseClient<Database>,
	buildVersion: string,
	environment: RuntimeStatus["environment"],
	workspaceId: string,
): Promise<RuntimeStatus> => {
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{
			workspaceId,
		},
	);
	const [queueBacklog, failedWebhookCount, activeCampaigns] = await Promise.all(
		[
			countRows(admin, "outbox_jobs", (query) =>
				query
					.eq("workspace_id", workspaceId)
					.in("status", ["pending", "running"]),
			),
			countRows(admin, "webhook_events", (query) =>
				query
					.eq("workspace_id", workspaceId)
					.in("processing_status", ["failed", "dead_letter"]),
			),
			countRows(admin, "campaigns", (query) =>
				query.eq("workspace_id", workspaceId).eq("status", "running"),
			),
		],
	);

	return {
		buildVersion,
		environment,
		providerApiVersion: resolveEffectiveProviderApiVersion(),
		webhookMode: "supabase",
		queueBacklog,
		failedWebhookCount,
		activeCampaigns,
		providerLatencyMsP50: 0,
		providerLatencyMsP95: 0,
	};
};


export const listWebhookDeliveriesFromSupabase = async (
	admin: SupabaseClient<Database>,
	limit = 25,
	workspaceId: string,
): Promise<WebhookDelivery[]> => {
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{
			workspaceId,
		},
	);
	const result = await admin
		.from("webhook_events")
		.select("*")
		.eq("workspace_id", workspaceId)
		.order("received_at", { ascending: false })
		.limit(limit);
	const rows = expectData(result.data, result.error, "list webhook deliveries");
	return rows.map(mapWebhookRow);
};


export const listWebhookRejectionsFromSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<WebhookDelivery[]> => {
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{
			workspaceId,
		},
	);
	const result = await admin
		.from("webhook_events")
		.select("*")
		.eq("workspace_id", workspaceId)
		.eq("signature_valid", false)
		.order("received_at", { ascending: false });
	const rows = expectData(result.data, result.error, "list webhook rejections");
	return rows.map(mapWebhookRow);
};


export const listOutboxJobsFromSupabase = async (
	admin: SupabaseClient<Database>,
	limit = 25,
	workspaceId: string,
): Promise<OutboxJob[]> => {
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{
			workspaceId,
		},
	);
	const result = await admin
		.from("outbox_jobs")
		.select("*")
		.eq("workspace_id", workspaceId)
		.order("created_at", { ascending: false })
		.limit(limit);
	const rows = expectData(result.data, result.error, "list outbox jobs");
	return rows.map(mapOutboxRow);
};


export const listAccountAlertsFromSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	input?: {
		limit?: number;
		severity?: AccountAlertSeverity;
		status?: AccountAlertStatus;
	},
): Promise<AccountAlert[]> => {
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{
			workspaceId,
		},
	);
	const limit = Math.min(Math.max(input?.limit ?? 25, 1), 100);

	const [auditResult, webhookResult, outboxResult] = await Promise.all([
		admin
			.from("audit_logs")
			.select("*")
			.eq("workspace_id", workspaceId)
			.order("created_at", { ascending: false })
			.limit(limit),
		admin
			.from("webhook_events")
			.select("*")
			.eq("workspace_id", workspaceId)
			.in("processing_status", ["failed", "dead_letter", "queued", "validated"])
			.order("received_at", { ascending: false })
			.limit(Math.max(8, Math.ceil(limit / 2))),
		admin
			.from("outbox_jobs")
			.select("*")
			.eq("workspace_id", workspaceId)
			.in("status", ["pending", "running", "failed"])
			.order("created_at", { ascending: false })
			.limit(Math.max(8, Math.ceil(limit / 2))),
	]);

	const auditRows = expectData(
		auditResult.data,
		auditResult.error,
		"list account alerts from audit logs",
	);
	const webhookRows = expectData(
		webhookResult.data,
		webhookResult.error,
		"list account alerts from webhook events",
	);
	const outboxRows = expectData(
		outboxResult.data,
		outboxResult.error,
		"list account alerts from outbox jobs",
	);

	const merged = [
		...auditRows.map(mapAuditRowToAccountAlert),
		...webhookRows.map(mapWebhookRowToAccountAlert),
		...outboxRows.map(mapOutboxRowToAccountAlert),
	]
		.sort(
			(a, b) =>
				new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
		)
		.filter((alert) =>
			input?.severity ? alert.severity === input.severity : true,
		)
		.filter((alert) => (input?.status ? alert.status === input.status : true));

	return merged.slice(0, limit);
};


export const listAuditLogsFromSupabase = async (
	admin: SupabaseClient<Database>,
	limit = 25,
	opts: {
		workspaceId: string;
		action?: string;
		resourceType?: string;
		actorId?: string;
		offset?: number;
	},
): Promise<{ logs: AuditLogEntry[]; total: number }> => {
	const { workspaceId } = await resolveWorkspaceContext(admin, {
		workspaceId: opts.workspaceId,
	});
	const effectiveLimit = limit;
	const effectiveOffset = opts?.offset ?? 0;

	let query = admin
		.from("audit_logs")
		.select("*", { count: "exact" })
		.eq("workspace_id", workspaceId)
		.order("created_at", { ascending: false })
		.range(effectiveOffset, effectiveOffset + effectiveLimit - 1);

	if (opts?.action) query = query.eq("action", opts.action);
	if (opts?.resourceType) query = query.eq("resource_type", opts.resourceType);
	if (opts?.actorId) query = query.eq("actor_user_id", opts.actorId);

	const { data, error, count } = await query;
	if (error) throw new Error(`list audit logs: ${error.message}`);
	const rows = (data ?? []) as Row<"audit_logs">[];
	return { logs: rows.map(mapAuditRow), total: count ?? 0 };
};


export const getOperationsSnapshotFromSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<OperationsSnapshot> => {
	const lookbackWindowHours = 24;
	const lookbackWindowStart = new Date(
		Date.now() - lookbackWindowHours * 60 * 60 * 1000,
	).toISOString();
	const workspace = await admin
		.from("workspaces")
		.select("id, slug, name, locale, timezone, metadata")
		.eq("id", workspaceId)
		.single()
		.then((r) => {
			if (r.error) throw new Error(`read workspace by id: ${r.error.message}`);
			return r.data!;
		});
	const channel = await readPrimaryChannel(
		admin,
		workspace.id,
		workspace.metadata,
	);

	const [
		webhookQueueDepth,
		pendingOutboxJobs,
		failedOutboxJobs,
		unresolvedWebhookFailures,
		auditEntriesLast24Hours,
		webhooksReceivedInLookbackWindow,
		validSignaturesInLookbackWindow,
		invalidSignaturesInLookbackWindow,
		latestWebhookResult,
	] = await Promise.all([
		countRows(admin, "webhook_events", (query) =>
			query
				.eq("workspace_id", workspace.id)
				.in("processing_status", ["received", "queued"]),
		),
		countRows(admin, "outbox_jobs", (query) =>
			query
				.eq("workspace_id", workspace.id)
				.in("status", ["pending", "running"]),
		),
		countRows(admin, "outbox_jobs", (query) =>
			query.eq("workspace_id", workspace.id).eq("status", "failed"),
		),
		countRows(admin, "webhook_events", (query) =>
			query
				.eq("workspace_id", workspace.id)
				.in("processing_status", ["failed", "dead_letter"]),
		),
		countRows(admin, "audit_logs", (query) =>
			query
				.eq("workspace_id", workspace.id)
				.gte("created_at", lookbackWindowStart),
		),
		countRows(admin, "webhook_events", (query) =>
			query
				.eq("workspace_id", workspace.id)
				.gte("received_at", lookbackWindowStart),
		),
		countRows(admin, "webhook_events", (query) =>
			query
				.eq("workspace_id", workspace.id)
				.gte("received_at", lookbackWindowStart)
				.eq("signature_valid", true),
		),
		countRows(admin, "webhook_events", (query) =>
			query
				.eq("workspace_id", workspace.id)
				.gte("received_at", lookbackWindowStart)
				.eq("signature_valid", false),
		),
		admin
			.from("webhook_events")
			.select("received_at")
			.eq("workspace_id", workspace.id)
			.order("received_at", { ascending: false })
			.limit(1)
			.maybeSingle(),
	]);

	if (latestWebhookResult.error) {
		throw new Error(
			`read latest webhook timestamp: ${latestWebhookResult.error.message}`,
		);
	}

	return {
		webhookQueueDepth,
		pendingOutboxJobs,
		failedOutboxJobs,
		unresolvedWebhookFailures,
		auditEntriesLast24Hours,
		noTrafficDiagnostics: {
			lookbackWindowHours,
			latestWebhookReceivedAt:
				latestWebhookResult.data?.received_at ?? undefined,
			webhooksReceivedInLookbackWindow,
			validSignaturesInLookbackWindow,
			invalidSignaturesInLookbackWindow,
			workspaceName: workspace.name,
			workspaceSlug: workspace.slug,
			channelResolved: true,
			channelId: channel.id,
			channelDisplayName: channel.displayName,
			channelPhoneNumberId: channel.phoneNumberId,
			channelWabaId: channel.wabaId,
			channelIsActive: channel.isActive,
		},
	};
};


export type UsageStats = {
	messagesSentThisMonth: number;
	messagesSentLast30Days: number;
	outboxJobsSuccess: number;
	outboxJobsFailed: number;
	outboxJobsPending: number;
};


export const getUsageStatsFromSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<UsageStats> => {
	const now = new Date();
	const startOfMonth = new Date(
		now.getFullYear(),
		now.getMonth(),
		1,
	).toISOString();
	const thirtyDaysAgo = new Date(
		Date.now() - 30 * 24 * 60 * 60 * 1000,
	).toISOString();

	const monthlyQuery = admin
		.from("messages")
		.select("id", { count: "exact", head: true })
		.gte("created_at", startOfMonth)
		.eq("direction", "outbound")
		.eq("workspace_id", workspaceId);

	const last30Query = admin
		.from("messages")
		.select("id", { count: "exact", head: true })
		.gte("created_at", thirtyDaysAgo)
		.eq("direction", "outbound")
		.eq("workspace_id", workspaceId);

	const jobQuery = admin
		.from("outbox_jobs")
		.select("status")
		.limit(1000)
		.eq("workspace_id", workspaceId);

	const [monthlyMessages, last30Messages, jobStats] = await Promise.all([
		monthlyQuery,
		last30Query,
		jobQuery,
	]);

	const jobs = jobStats.data ?? [];
	return {
		messagesSentThisMonth: monthlyMessages.count ?? 0,
		messagesSentLast30Days: last30Messages.count ?? 0,
		outboxJobsSuccess: jobs.filter((j) => j.status === "completed").length,
		outboxJobsFailed: jobs.filter((j) => j.status === "failed").length,
		outboxJobsPending: jobs.filter((j) => j.status === "pending").length,
	};
};

