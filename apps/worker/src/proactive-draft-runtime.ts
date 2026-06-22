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
import {
	buildSharedConnectorContext,
	CONNECTOR_DRAFT_RUN_JOB_TYPE,
	type Conversation,
	GB_AGENT_CONNECTOR_ID,
	type Message,
	type OutboxJob,
} from "@repo/domain";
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
// GB_AGENT_CONNECTOR_ID / GB_AGENT_DRAFT_RUN_ACTION_ID / CONNECTOR_DRAFT_RUN_JOB_TYPE
// now come from @repo/domain (BORD-854). Priority + max attempts stay local —
// they are tuning knobs for this surface, not shared identifiers.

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

// ── Raw Supabase row shapes (lean joins; snake_case from the DB) ──────────────
// The proactive worker loads conversation/contact/message rows directly. To get
// EXACT parity with the manual app path we map these raw rows into the domain
// Conversation/Message shape and hand them to the SAME shared builder
// (@repo/domain buildSharedConnectorContext) the app's buildPayload uses. The
// redaction/bounding/email-opt-out contract therefore lives in one place.

type RawMessage = {
	id: string;
	direction: string;
	body?: string | null;
	created_at: string;
	author_label?: string | null;
	template_name?: string | null;
	// The messages.payload JSONB IS the persisted meta blob (ctwaReferral,
	// replyKind, flowResponseRedacted, …). It maps 1:1 onto Message.meta.
	payload?: Record<string, unknown> | null;
};

type RawContact = {
	id: string;
	phone_e164?: string | null;
	display_name?: string | null;
	name?: string | null;
	locale?: string | null;
	email?: string | null;
	subscriber_status?: string | null;
	subscriberStatus?: string | null;
	consent_state?: string | null;
	email_opt_out?: boolean | null;
} | null;

type RawAttribution = Record<string, unknown> | null;
type RawCampaign = { id?: string | null; name?: string | null } | null;
type RawClientContext = Record<string, unknown> | null;

// ── Raw → domain mappers ──────────────────────────────────────────────────────
// Only the fields the shared connector builders read are mapped; everything else
// is left undefined. The shared builders re-clamp + redact every value, so a
// missing field can only ever NARROW the payload (never widen it).

const VISIBLE_DIRECTIONS = new Set(["inbound", "outbound", "internal"]);

const toDomainMessage = (raw: RawMessage): Message =>
	({
		id: raw.id,
		direction: VISIBLE_DIRECTIONS.has(raw.direction)
			? (raw.direction as Message["direction"])
			: "inbound",
		deliveryStatus: "delivered",
		authorLabel: typeof raw.author_label === "string" ? raw.author_label : "",
		body: typeof raw.body === "string" ? raw.body : "",
		createdAt: raw.created_at,
		...(typeof raw.template_name === "string"
			? { templateName: raw.template_name }
			: {}),
		...(raw.payload && typeof raw.payload === "object"
			? { meta: raw.payload as Message["meta"] }
			: {}),
	}) as Message;

const toDomainContact = (raw: RawContact): Conversation["contact"] =>
	({
		id: raw?.id ?? "",
		name: raw?.name ?? raw?.display_name ?? "",
		phoneNumber: raw?.phone_e164 ?? "",
		// Surface BOTH casings so the shared phone picker and opt-out predicate
		// (which probe phone_e164 / subscriberStatus / consent_state / email_opt_out)
		// see the raw DB columns unchanged.
		phone_e164: raw?.phone_e164 ?? undefined,
		displayName: raw?.display_name ?? undefined,
		locale: raw?.locale ?? "",
		email: raw?.email ?? undefined,
		subscriberStatus:
			raw?.subscriberStatus ?? raw?.subscriber_status ?? undefined,
		consent_state: raw?.consent_state ?? undefined,
		email_opt_out: raw?.email_opt_out ?? undefined,
	}) as unknown as Conversation["contact"];

const toDomainConversation = (input: {
	conversationId: string;
	channelId?: string | null;
	contact: RawContact;
	messages: ReadonlyArray<RawMessage>;
	attribution?: RawAttribution;
	campaign?: RawCampaign;
	clientContext?: RawClientContext;
}): Conversation => {
	const orderedMessages = [...input.messages]
		.filter((m) => VISIBLE_DIRECTIONS.has(m.direction))
		.sort(
			(a, b) =>
				new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
		)
		.map(toDomainMessage);
	return {
		id: input.conversationId,
		contact: toDomainContact(input.contact),
		channel: {
			...(input.channelId ? { id: input.channelId } : {}),
			provider: "meta_whatsapp_cloud",
		},
		messages: orderedMessages,
		...(input.attribution && typeof input.attribution === "object"
			? {
					attribution:
						input.attribution as unknown as Conversation["attribution"],
				}
			: {}),
		...(input.campaign?.id
			? {
					campaign: {
						id: input.campaign.id,
						...(input.campaign.name ? { name: input.campaign.name } : {}),
					} as Conversation["campaign"],
				}
			: {}),
		...(input.clientContext && typeof input.clientContext === "object"
			? {
					clientContext:
						input.clientContext as unknown as Conversation["clientContext"],
				}
			: {}),
	} as unknown as Conversation;
};

// ── Build the canonical ConnectorDraftRunJobPayload (parity with buildPayload) ─

export const buildProactivePayload = (input: {
	readonly workspaceId: string;
	readonly conversationId: string;
	readonly inboundMessageId: string;
	readonly endpointUrl: string;
	readonly messages: ReadonlyArray<RawMessage>;
	readonly contact: RawContact;
	readonly channelId?: string | null;
	readonly attribution?: RawAttribution;
	readonly campaign?: RawCampaign;
	readonly clientContext?: RawClientContext;
}): ConnectorDraftRunJobPayload | null => {
	// endpointUrl comes from the workspaces.metadata JSON blob — it was
	// validated at settings-save time but nothing guarantees the stored value
	// still parses. A throw here would burn all retry attempts; return null
	// so the caller can skip gracefully instead.
	let url: URL;
	try {
		url = new URL(input.endpointUrl);
	} catch {
		return null;
	}

	// Map the lean raw rows into the domain shape and run the SAME shared builder
	// the manual path uses. This gives the proactive payload identical
	// campaignSummary / activeInquiry / contact.email(+source/opt-out) /
<<<<<<< HEAD
	// redaction (redactMessageText) / bounding (<=30 messages, body <=4096,
=======
	// redaction (redactMessageText) / bounding (<=200 messages, body <=50000,
>>>>>>> bord-818-proactive-draft
	// masked phone) — the whole point of BORD-853.
	const conversation = toDomainConversation({
		conversationId: input.conversationId,
		channelId: input.channelId,
		contact: input.contact,
		messages: input.messages,
		attribution: input.attribution,
		campaign: input.campaign,
		clientContext: input.clientContext,
	});
	const inboundMessage = conversation.messages.find(
		(m) => m.id === input.inboundMessageId,
	);
	if (!inboundMessage) return null;

	const shared = buildSharedConnectorContext({ conversation, inboundMessage });

	const clientContext =
		input.clientContext && typeof input.clientContext === "object"
			? (input.clientContext as Record<string, unknown>)
			: undefined;
	const campaignId =
		(typeof clientContext?.campaignId === "string"
			? clientContext.campaignId.trim()
			: "") ||
		(typeof input.campaign?.id === "string" ? input.campaign.id.trim() : "");
	const campaignRecipientId =
		typeof clientContext?.campaignRecipientId === "string"
			? clientContext.campaignRecipientId.trim()
			: "";

	return {
		enabled: true,
		connectorId: GB_AGENT_CONNECTOR_ID,
		connectorRunId: randomUUID(),
		// "draft.generate" makes GBCA run the SAME playground-style generation as the
		// streaming "Draft with me" path (drained to one envelope), instead of the
		// deterministic ack/checkout path. This is what gives proactive drafts the
		// playground-quality offers operators expect. GBCA still stages the draft with
		// safeToAutoSend:false / requiresHumanApproval:true — never auto-sends. Same
		// /api/agent/draft-run endpoint; only the actionId selects the generation branch.
		actionId: "draft.generate",
		endpointUrl: input.endpointUrl,
		expectedEndpointHost: url.host,
		conversationId: input.conversationId,
		inboundMessageId: input.inboundMessageId,
		...(input.channelId ? { channelId: input.channelId } : {}),
		...(shared.locale ? { locale: shared.locale } : {}),
		contact: shared.contact,
		messages: shared.messages,
		context: {
			...(campaignId ? { campaignId } : {}),
			...(campaignRecipientId ? { campaignRecipientId } : {}),
			...(shared.campaignSummary
				? { campaignSummary: shared.campaignSummary }
				: {}),
			activeInquiry: shared.activeInquiry,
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
	// Pull the richer columns the shared connector builder reads so the
	// proactive payload reaches PARITY with the manual path: contact
	// email/consent/subscriber_status (for contact.email + opt-out gating),
	// and per-message author_label / template_name / payload (the payload JSONB
	// is the persisted meta blob carrying ctwaReferral + replyKind +
	// flowResponseRedacted that drive campaignSummary / activeInquiry).
	// biome-ignore lint/suspicious/noExplicitAny: joined query shape not in generated types
	const convResult = await (admin as any)
		.from("conversations")
		.select(
			"id, workspace_id, channel_id, contacts(id, phone_e164, display_name, name, locale, email, subscriber_status, consent_state), messages(id, direction, body, created_at, author_label, template_name, payload)",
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

	if (!draftRunJobPayload) {
		return {
			jobType: job.jobType,
			summary: `connector.proactive_draft skipped: invalid GB-Agent endpoint URL for workspace ${job.workspaceId}`,
		};
	}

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
