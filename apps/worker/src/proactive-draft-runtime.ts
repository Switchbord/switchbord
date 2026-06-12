/**
 * BORD-818: Proactive GB-Agent draft worker runtime.
 *
 * Handles `connector.proactive_draft` outbox jobs which are enqueued automatically
 * by the webhook adapter when a new inbound message arrives and the workspace has
 * proactiveDraftEnabled = true in gb_agent_workspace_settings.
 *
 * This runtime is the late-binding layer: it receives a lean
 * { conversationId, inboundMessageId } payload, loads the full conversation from
 * Supabase, resolves the workspace's GB-Agent connector endpoint, builds the
 * canonical ConnectorDraftRunJobPayload, and delegates to runConnectorDraftRunJob.
 *
 * Design invariants:
 *  - No auto-send: the resulting message_drafts row has safeToAutoSend = false and
 *    requiresHumanApproval = true, same as manually-triggered draft_run jobs.
 *  - The inbox surfaces the draft in the composer amber state via the existing
 *    pending-draft polling/realtime path — no UI change needed for the draft itself.
 *  - If the job is cancelled before the worker claims it (follow-up message arrived),
 *    the job.status will be 'cancelled' and the worker skips it entirely.
 */

import { randomUUID } from "node:crypto";
import {
	type createAdminClient,
	getGbAgentWorkspaceSettingsFromSupabase,
} from "@repo/database";
import type { OutboxJob } from "@repo/domain";
import {
	type ConnectorDraftRunJobPayload,
	parseConnectorDraftRunJobPayload,
	runConnectorDraftRunJob,
} from "./connector-draft-run-runtime";

type AdminClient = ReturnType<typeof createAdminClient>;

// ── Lean job payload (what the webhook adapter enqueues) ──────────────────────

export type ProactiveDraftJobPayload = {
	readonly conversationId: string;
	readonly inboundMessageId: string;
};

export const parseProactiveDraftJobPayload = (
	job: OutboxJob,
): ProactiveDraftJobPayload => {
	const p = (job.payload ?? {}) as Record<string, unknown>;
	const conversationId =
		typeof p.conversationId === "string" ? p.conversationId.trim() : "";
	const inboundMessageId =
		typeof p.inboundMessageId === "string" ? p.inboundMessageId.trim() : "";

	if (!conversationId || !inboundMessageId) {
		throw new Error(
			`connector.proactive_draft job ${job.id} missing conversationId or inboundMessageId`,
		);
	}
	return { conversationId, inboundMessageId };
};

// ── Constants shared with the app-layer buildPayload ─────────────────────────

const GB_AGENT_CONNECTOR_ID = "gb-customer-agent" as const;
const CONNECTOR_DRAFT_RUN_ACTION_ID = "draft_run" as const;
const CONNECTOR_DRAFT_RUN_JOB_TYPE = "connector.draft_run" as const;
const CONNECTOR_DRAFT_RUN_PRIORITY = 50;
const CONNECTOR_DRAFT_RUN_MAX_ATTEMPTS = 3;

// ── Helper: retrieve the GB-Agent endpoint URL from workspace metadata ────────

const resolveGbAgentEndpointUrl = async (
	admin: AdminClient,
	workspaceId: string,
): Promise<string | null> => {
	// biome-ignore lint/suspicious/noExplicitAny: workspaces.metadata.integrations not in generated types
	const result = await (admin as any)
		.from("workspaces")
		.select("metadata")
		.eq("id", workspaceId)
		.maybeSingle();

	if (result.error || !result.data) return null;

	const meta = (result.data.metadata as Record<string, unknown> | null) ?? {};
	const integrations = Array.isArray(meta.integrations)
		? (meta.integrations as Array<Record<string, unknown>>)
		: [];

	const gbAgent = integrations.find(
		(i) => i.id === GB_AGENT_CONNECTOR_ID && i.enabled === true,
	);
	if (!gbAgent) return null;

	const url =
		typeof gbAgent.endpointUrl === "string" ? gbAgent.endpointUrl.trim() : "";
	return url || null;
};

// ── Helper: redact phone numbers to match existing pattern ────────────────────

const redactPhone = (phone: string | undefined | null): string | undefined => {
	if (!phone) return undefined;
	const digits = phone.replace(/\D/g, "");
	if (digits.length < 7) return undefined;
	return `+${digits.slice(0, 2)}******${digits.slice(-3)}`.slice(0, 32);
};

// ── Helper: build the minimal ConnectorDraftRunJobPayload ─────────────────────

type RawMessage = {
	id: string;
	direction: string;
	body?: string | null;
	created_at: string;
};

type RawContact = {
	id: string;
	phone_e164?: string | null;
	display_name?: string | null;
	locale?: string | null;
} | null;

const buildProactivePayload = (input: {
	readonly workspaceId: string;
	readonly conversationId: string;
	readonly inboundMessageId: string;
	readonly endpointUrl: string;
	readonly messages: ReadonlyArray<RawMessage>;
	readonly contact: RawContact;
	readonly channelId?: string | null;
}): ConnectorDraftRunJobPayload => {
	const url = new URL(input.endpointUrl);

	return {
		enabled: true,
		connectorId: GB_AGENT_CONNECTOR_ID,
		connectorRunId: randomUUID(),
		actionId: CONNECTOR_DRAFT_RUN_ACTION_ID,
		endpointUrl: input.endpointUrl,
		expectedEndpointHost: url.host,
		conversationId: input.conversationId,
		inboundMessageId: input.inboundMessageId,
		...(input.channelId ? { channelId: input.channelId } : {}),
		...(input.contact?.locale ? { locale: input.contact.locale } : {}),
		contact: input.contact
			? {
					id: input.contact.id,
					...(input.contact.display_name
						? { displayName: input.contact.display_name }
						: {}),
					...(redactPhone(input.contact.phone_e164)
						? { phoneE164Redacted: redactPhone(input.contact.phone_e164) }
						: {}),
				}
			: undefined,
		messages: input.messages.map((m) => ({
			id: m.id,
			direction: m.direction as "inbound" | "outbound" | "internal",
			body: typeof m.body === "string" ? m.body : "",
			createdAt: new Date(m.created_at).toISOString(),
		})),
		context: {
			allowedActions: ["draft_reply"],
		},
	} as unknown as ConnectorDraftRunJobPayload;
};

// ── Main runtime ─────────────────────────────────────────────────────────────

export const runProactiveDraftJob = async (input: {
	readonly job: OutboxJob;
	readonly admin: AdminClient;
}): Promise<{ readonly jobType: string; readonly summary: string }> => {
	const { job, admin } = input;
	const jobPayload = parseProactiveDraftJobPayload(job);
	const { conversationId, inboundMessageId } = jobPayload;

	// 1. Verify GB-Agent is enabled and proactive drafts are on
	const settings = await getGbAgentWorkspaceSettingsFromSupabase(
		admin,
		job.workspaceId,
	);
	if (!settings.enabled || !settings.proactiveDraftEnabled) {
		return {
			jobType: job.jobType,
			summary: `connector.proactive_draft skipped: proactive draft disabled for workspace ${job.workspaceId}`,
		};
	}

	// 2. Resolve endpoint URL
	const endpointUrl = await resolveGbAgentEndpointUrl(admin, job.workspaceId);
	if (!endpointUrl) {
		return {
			jobType: job.jobType,
			summary: `connector.proactive_draft skipped: no configured GB-Agent endpoint for workspace ${job.workspaceId}`,
		};
	}

	// 3. Load conversation + messages + contact
	// biome-ignore lint/suspicious/noExplicitAny: joined query shape not in generated types
	const convResult = await (admin as any)
		.from("conversations")
		.select(
			"id, workspace_id, channel_id, contacts(id, phone_e164, display_name, locale), messages(id, direction, body, created_at)",
		)
		.eq("id", conversationId)
		.eq("workspace_id", job.workspaceId)
		.maybeSingle();

	if (convResult.error || !convResult.data) {
		return {
			jobType: job.jobType,
			summary: `connector.proactive_draft skipped: conversation ${conversationId} not found — ${convResult.error?.message ?? "missing"}`,
		};
	}

	const conv = convResult.data;
	const messages = Array.isArray(conv.messages)
		? (conv.messages as RawMessage[])
		: [];

	// Verify the target inbound message still exists
	const targetMessage = messages.find((m) => m.id === inboundMessageId);
	if (!targetMessage) {
		return {
			jobType: job.jobType,
			summary: `connector.proactive_draft skipped: inbound message ${inboundMessageId} not found in conversation`,
		};
	}

	// 4. Build a synthetic connector.draft_run payload and delegate to the runtime
	const draftRunJobPayload = buildProactivePayload({
		workspaceId: job.workspaceId,
		conversationId,
		inboundMessageId,
		endpointUrl,
		messages,
		contact: conv.contacts as RawContact,
		channelId: conv.channel_id ?? null,
	});

	// Synthesize an OutboxJob for the connector.draft_run runtime
	const syntheticJob: OutboxJob = {
		id: randomUUID(),
		workspaceId: job.workspaceId,
		jobType: CONNECTOR_DRAFT_RUN_JOB_TYPE,
		priority: CONNECTOR_DRAFT_RUN_PRIORITY,
		status: "running",
		createdAt: new Date().toISOString(),
		scheduledAt: new Date().toISOString(),
		startedAt: new Date().toISOString(),
		attemptCount: 1,
		maxAttempts: CONNECTOR_DRAFT_RUN_MAX_ATTEMPTS,
		payloadSummary: `proactive:${conversationId}:${inboundMessageId}`,
		payload: draftRunJobPayload as unknown as Record<string, unknown>,
	};

	const result = await runConnectorDraftRunJob({
		admin,
		job: syntheticJob,
		payload: parseConnectorDraftRunJobPayload(
			draftRunJobPayload as unknown as Record<string, unknown>,
		),
	});

	return {
		jobType: job.jobType,
		summary: `connector.proactive_draft → ${result.summary}`,
	};
};
