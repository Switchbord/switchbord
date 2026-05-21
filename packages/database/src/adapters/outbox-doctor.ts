import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";

type DbRow = Record<string, unknown>;

export type OutboxDoctorBucket = {
	readonly count: number;
};

export type OutboxDoctorTypeStatusBucket = OutboxDoctorBucket & {
	readonly jobType: string;
	readonly status: string;
};

export type OutboxDoctorStatusBucket = OutboxDoctorBucket & {
	readonly status: string;
};

export type OutboxDoctorStatusModeBucket = OutboxDoctorStatusBucket & {
	readonly sendMode: string;
};

export type OutboxDoctorErrorBucket = OutboxDoctorBucket & {
	readonly errorCode: string;
};

export type OutboxDoctorEventBucket = OutboxDoctorBucket & {
	readonly eventType: string;
};

export type OutboxDoctorProblemJob = {
	readonly jobId: string;
	readonly jobType: string;
	readonly status: string;
	readonly createdAt: string;
	readonly scheduledAt?: string;
	readonly startedAt?: string;
	readonly finishedAt?: string;
	readonly attemptCount?: number;
	readonly maxAttempts?: number;
	readonly lastError?: string;
};

export type OutboxDoctorDiagnosis = {
	readonly code:
		| "message_dispatch_failed"
		| "message_dispatch_backlog"
		| "message_dispatch_running"
		| "connector_draft_run_failed"
		| "gb_agent_drafts_pending"
		| "provider_dispatch_failures"
		| "healthy_no_obvious_outbound_blocker";
	readonly severity: "info" | "warning" | "critical";
	readonly summary: string;
};

export type OutboxDoctorSnapshot = {
	readonly workspaceId: string;
	readonly window: {
		readonly sinceHours: number;
		readonly from: string;
		readonly to: string;
	};
	readonly outbox: {
		readonly byTypeStatus: readonly OutboxDoctorTypeStatusBucket[];
		readonly recentProblemJobs: readonly OutboxDoctorProblemJob[];
	};
	readonly messages: {
		readonly byStatus: readonly OutboxDoctorStatusBucket[];
		readonly byStatusMode: readonly OutboxDoctorStatusModeBucket[];
		readonly errorCodes: readonly OutboxDoctorErrorBucket[];
	};
	readonly providerEvents: {
		readonly byType: readonly OutboxDoctorEventBucket[];
	};
	readonly drafts: {
		readonly gbAgentByStatus: readonly OutboxDoctorStatusBucket[];
	};
	readonly diagnosis: readonly OutboxDoctorDiagnosis[];
	readonly safety: {
		readonly redacted: true;
		readonly rawPayloadsIncluded: false;
		readonly workspaceScoped: true;
	};
};

const PROBLEM_OUTBOX_STATUSES = [
	"pending",
	"running",
	"failed",
	"rate_limited",
] as const;
const OUTBOUND_MESSAGE_DIRECTIONS = ["outbound"] as const;
const GB_AGENT_CONNECTOR_ID = "gb-customer-agent" as const;

const clampSinceHours = (value: number | undefined) => {
	const parsed = Number.isFinite(value) ? Math.round(value ?? 24) : 24;
	return Math.max(1, Math.min(parsed, 168));
};

const stringValue = (value: unknown, fallback = "unknown") =>
	typeof value === "string" && value.trim() ? value.trim() : fallback;

const numberValue = (value: unknown): number | undefined =>
	typeof value === "number" && Number.isFinite(value) ? value : undefined;

const sanitizeDiagnosticText = (value: unknown): string | undefined => {
	if (typeof value !== "string" || !value.trim()) return undefined;
	return value
		.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[EMAIL]")
		.replace(/(?:\+?\d[\s().-]*){8,}/g, "[PHONE]")
		.replace(/bearer\s+[A-Za-z0-9._~+/-]+=*/gi, "bearer [REDACTED]")
		.replace(
			/\b(?:sk|pk|ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_=-]{8,}\b/g,
			"[REDACTED]",
		)
		.replace(/\b[A-Za-z0-9_=-]{24,}\b/g, (token) =>
			/[A-Za-z]/.test(token) && /\d/.test(token) ? "[REDACTED]" : token,
		)
		.slice(0, 240);
};

const groupRows = <T extends DbRow>(
	rows: readonly T[],
	keyFn: (row: T) => readonly string[],
) => {
	const counts = new Map<string, { keys: readonly string[]; count: number }>();
	for (const row of rows) {
		const keys = keyFn(row);
		const id = JSON.stringify(keys);
		const current = counts.get(id);
		counts.set(id, { keys, count: (current?.count ?? 0) + 1 });
	}
	return [...counts.values()].sort((a, b) => {
		for (
			let index = 0;
			index < Math.max(a.keys.length, b.keys.length);
			index += 1
		) {
			const cmp = (a.keys[index] ?? "").localeCompare(b.keys[index] ?? "");
			if (cmp !== 0) return cmp;
		}
		return 0;
	});
};

const createdAtDesc = (a: DbRow, b: DbRow) =>
	stringValue(b.created_at, "").localeCompare(stringValue(a.created_at, ""));

const isGbAgentDraft = (row: DbRow) => {
	const metadata = row.metadata;
	if (!metadata || typeof metadata !== "object" || Array.isArray(metadata))
		return false;
	const connector = (metadata as Record<string, unknown>).connector;
	if (!connector || typeof connector !== "object" || Array.isArray(connector))
		return false;
	return (connector as Record<string, unknown>).id === GB_AGENT_CONNECTOR_ID;
};

const buildDiagnosis = (input: {
	messageDispatchFailed: number;
	messageDispatchBacklog: number;
	messageDispatchRunning: number;
	connectorDraftRunFailed: number;
	gbAgentPendingDrafts: number;
	providerDispatchFailed: number;
}): OutboxDoctorDiagnosis[] => {
	const diagnosis: OutboxDoctorDiagnosis[] = [];
	if (input.messageDispatchFailed > 0) {
		diagnosis.push({
			code: "message_dispatch_failed",
			severity: "critical",
			summary: `${input.messageDispatchFailed} message.dispatch job(s) failed in the diagnostic window.`,
		});
	}
	if (input.messageDispatchBacklog > 0) {
		diagnosis.push({
			code: "message_dispatch_backlog",
			severity: "warning",
			summary: `${input.messageDispatchBacklog} message.dispatch job(s) are pending or rate limited.`,
		});
	}
	if (input.messageDispatchRunning > 0) {
		diagnosis.push({
			code: "message_dispatch_running",
			severity: "info",
			summary: `${input.messageDispatchRunning} message.dispatch job(s) are currently running.`,
		});
	}
	if (input.connectorDraftRunFailed > 0) {
		diagnosis.push({
			code: "connector_draft_run_failed",
			severity: "critical",
			summary: `${input.connectorDraftRunFailed} connector.draft_run job(s) failed in the diagnostic window.`,
		});
	}
	if (input.gbAgentPendingDrafts > 0) {
		diagnosis.push({
			code: "gb_agent_drafts_pending",
			severity: "warning",
			summary: `${input.gbAgentPendingDrafts} GB-agent draft(s) are pending operator acceptance.`,
		});
	}
	if (input.providerDispatchFailed > 0) {
		diagnosis.push({
			code: "provider_dispatch_failures",
			severity: "critical",
			summary: `${input.providerDispatchFailed} provider.dispatch_failed event(s) were recorded.`,
		});
	}
	if (diagnosis.length === 0) {
		diagnosis.push({
			code: "healthy_no_obvious_outbound_blocker",
			severity: "info",
			summary:
				"No obvious outbound blocker was found in the aggregate diagnostic window.",
		});
	}
	return diagnosis;
};

export const getOutboxDoctorSnapshotInSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	options: { readonly sinceHours?: number; readonly nowIso?: string } = {},
): Promise<OutboxDoctorSnapshot> => {
	const sinceHours = clampSinceHours(options.sinceHours);
	const to = options.nowIso ?? new Date().toISOString();
	const from = new Date(
		Date.parse(to) - sinceHours * 60 * 60 * 1000,
	).toISOString();

	const [
		outboxResult,
		problemJobsResult,
		messagesResult,
		providerEventsResult,
		draftsResult,
	] = await Promise.all([
		admin
			.from("outbox_jobs")
			.select(
				"id, workspace_id, job_type, status, created_at, scheduled_at, started_at, finished_at, attempt_count, max_attempts, last_error",
			)
			.eq("workspace_id", workspaceId)
			.gte("created_at", from),
		admin
			.from("outbox_jobs")
			.select(
				"id, workspace_id, job_type, status, created_at, scheduled_at, started_at, finished_at, attempt_count, max_attempts, last_error",
			)
			.eq("workspace_id", workspaceId)
			.gte("created_at", from)
			.in("status", [...PROBLEM_OUTBOX_STATUSES])
			.order("created_at", { ascending: false })
			.limit(25),
		admin
			.from("messages")
			.select(
				"id, workspace_id, direction, status, send_mode, error_code, created_at",
			)
			.eq("workspace_id", workspaceId)
			.gte("created_at", from)
			.in("direction", [...OUTBOUND_MESSAGE_DIRECTIONS]),
		admin
			.from("message_events")
			.select("id, workspace_id, event_type, created_at")
			.eq("workspace_id", workspaceId)
			.gte("created_at", from),
		admin
			.from("message_drafts")
			.select("id, workspace_id, status, source, metadata, proposed_at")
			.eq("workspace_id", workspaceId)
			.gte("proposed_at", from),
	]);

	if (outboxResult.error)
		throw new Error(
			`outbox doctor: read outbox jobs: ${outboxResult.error.message}`,
		);
	if (problemJobsResult.error)
		throw new Error(
			`outbox doctor: read problem jobs: ${problemJobsResult.error.message}`,
		);
	if (messagesResult.error)
		throw new Error(
			`outbox doctor: read messages: ${messagesResult.error.message}`,
		);
	if (providerEventsResult.error)
		throw new Error(
			`outbox doctor: read message events: ${providerEventsResult.error.message}`,
		);
	if (draftsResult.error)
		throw new Error(
			`outbox doctor: read message drafts: ${draftsResult.error.message}`,
		);

	const outboxRows = (outboxResult.data ?? []) as DbRow[];
	const problemRows = ((problemJobsResult.data ?? []) as DbRow[]).sort(
		createdAtDesc,
	);
	const messageRows = (messagesResult.data ?? []) as DbRow[];
	const eventRows = (providerEventsResult.data ?? []) as DbRow[];
	const gbAgentDraftRows = ((draftsResult.data ?? []) as DbRow[]).filter(
		isGbAgentDraft,
	);

	const byTypeStatus = groupRows(outboxRows, (row) => [
		stringValue(row.job_type),
		stringValue(row.status),
	]).map(({ keys, count }) => ({
		jobType: keys[0] ?? "unknown",
		status: keys[1] ?? "unknown",
		count,
	}));

	const byStatus = groupRows(messageRows, (row) => [
		stringValue(row.status),
	]).map(({ keys, count }) => ({
		status: keys[0] ?? "unknown",
		count,
	}));

	const byStatusMode = groupRows(messageRows, (row) => [
		stringValue(row.status),
		stringValue(row.send_mode),
	]).map(({ keys, count }) => ({
		status: keys[0] ?? "unknown",
		sendMode: keys[1] ?? "unknown",
		count,
	}));

	const errorCodes = groupRows(
		messageRows.filter(
			(row) => typeof row.error_code === "string" && row.error_code.trim(),
		),
		(row) => [sanitizeDiagnosticText(row.error_code) ?? "unknown"],
	).map(({ keys, count }) => ({ errorCode: keys[0] ?? "unknown", count }));

	const byType = groupRows(eventRows, (row) => [
		stringValue(row.event_type),
	]).map(({ keys, count }) => ({
		eventType: keys[0] ?? "unknown",
		count,
	}));

	const gbAgentByStatus = groupRows(gbAgentDraftRows, (row) => [
		stringValue(row.status),
	]).map(({ keys, count }) => ({
		status: keys[0] ?? "unknown",
		count,
	}));

	const recentProblemJobs = problemRows.map((row) => ({
		jobId: stringValue(row.id),
		jobType: stringValue(row.job_type),
		status: stringValue(row.status),
		createdAt: stringValue(row.created_at, ""),
		...(typeof row.scheduled_at === "string"
			? { scheduledAt: row.scheduled_at }
			: {}),
		...(typeof row.started_at === "string"
			? { startedAt: row.started_at }
			: {}),
		...(typeof row.finished_at === "string"
			? { finishedAt: row.finished_at }
			: {}),
		...(numberValue(row.attempt_count) !== undefined
			? { attemptCount: numberValue(row.attempt_count) }
			: {}),
		...(numberValue(row.max_attempts) !== undefined
			? { maxAttempts: numberValue(row.max_attempts) }
			: {}),
		...(sanitizeDiagnosticText(row.last_error)
			? { lastError: sanitizeDiagnosticText(row.last_error) }
			: {}),
	}));

	const countOutbox = (jobType: string, status: string) =>
		outboxRows.filter(
			(row) => row.job_type === jobType && row.status === status,
		).length;
	const countOutboxIn = (jobType: string, statuses: readonly string[]) =>
		outboxRows.filter(
			(row) =>
				row.job_type === jobType && statuses.includes(stringValue(row.status)),
		).length;
	const countEvents = (eventType: string) =>
		eventRows.filter((row) => row.event_type === eventType).length;

	return {
		workspaceId,
		window: { sinceHours, from, to },
		outbox: { byTypeStatus, recentProblemJobs },
		messages: { byStatus, byStatusMode, errorCodes },
		providerEvents: { byType },
		drafts: { gbAgentByStatus },
		diagnosis: buildDiagnosis({
			messageDispatchFailed: countOutbox("message.dispatch", "failed"),
			messageDispatchBacklog: countOutboxIn("message.dispatch", [
				"pending",
				"rate_limited",
			]),
			messageDispatchRunning: countOutbox("message.dispatch", "running"),
			connectorDraftRunFailed: countOutbox("connector.draft_run", "failed"),
			gbAgentPendingDrafts: gbAgentDraftRows.filter(
				(row) => row.status === "pending",
			).length,
			providerDispatchFailed: countEvents("provider.dispatch_failed"),
		}),
		safety: {
			redacted: true,
			rawPayloadsIncluded: false,
			workspaceScoped: true,
		},
	};
};
