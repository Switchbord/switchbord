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
 *  - Draft-first: the resulting message_drafts row has safeToAutoSend = false and
 *    requiresHumanApproval = true, same as manually-triggered draft_run jobs.
 *    The ONLY exception is the explicitly opted-in auto-send path below
 *    (proactiveDraftAutoSendFirst + flow_completion/keyword/continuation trigger
 *    + bounded autonomous depth), which accepts the draft through the SAME atomic
 *    accept RPC operators use — never a parallel send path.
 *  - The inbox surfaces the draft in the composer amber state via the existing
 *    pending-draft polling/realtime path — no UI change needed for the draft itself.
 *  - If the job is cancelled before the worker claims it (follow-up message arrived),
 *    the job.status will be 'cancelled' and the worker skips it entirely.
 */

import { randomUUID } from "node:crypto";
import {
	acceptProactiveDraftForAutoSendInSupabase,
	type createAdminClient,
	getGbAgentWorkspaceSettingsFromSupabase,
	hasRecentHumanReplyInSupabase,
} from "@repo/database";
import {
	buildCustomerTravelContext,
	buildSharedConnectorContext,
	CONNECTOR_DRAFT_RUN_JOB_TYPE,
	type Conversation,
	type CustomerTravelContext,
	GB_AGENT_CONNECTOR_ID,
	GB_AGENT_DRAFT_GENERATE_ACTION_ID,
	type GbAgentWorkspaceSettings,
	isRobotPausedAt,
	type Message,
	type OutboxJob,
	type ProactiveDraftTriggerReason,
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
	/**
	 * Why the draft was queued. Optional in the raw payload (in-flight jobs
	 * queued before the flow-completion trigger shipped carry none) and
	 * defaults to "all_inbound" — which NEVER auto-sends.
	 */
	readonly triggerReason: ProactiveDraftTriggerReason;
};

const TRIGGER_REASONS: ReadonlySet<string> = new Set([
	"all_inbound",
	"flow_completion",
	"keyword",
	"continuation",
	// BORD website-widget: visitor message on a website_widget channel whose
	// per-widget aiMode is 'draft' or 'auto_send'. Must round-trip through the
	// parser (NOT downgrade to all_inbound) so the widget auto-send gating and
	// autoSendReason metadata see the real reason.
	"website_widget",
]);

export const parseProactiveDraftJobPayload = (
	job: OutboxJob,
): ProactiveDraftJobPayload => {
	const p = (job.payload ?? {}) as Record<string, unknown>;
	const conversationId =
		typeof p.conversationId === "string" ? p.conversationId.trim() : "";
	const inboundMessageId =
		typeof p.inboundMessageId === "string" ? p.inboundMessageId.trim() : "";
	const triggerReason =
		typeof p.triggerReason === "string" && TRIGGER_REASONS.has(p.triggerReason)
			? (p.triggerReason as ProactiveDraftTriggerReason)
			: "all_inbound";

	if (!conversationId || !inboundMessageId) {
		throw new Error(
			`connector.proactive_draft job ${job.id} missing conversationId or inboundMessageId`,
		);
	}
	return { conversationId, inboundMessageId, triggerReason };
};

// ── Auto-send-first kill switch ───────────────────────────────────────────────
// Ships ACTIVE: only the explicit string "false" disables auto-send. Absent /
// empty / any other value = enabled. Ops can flip the env var to instantly
// degrade every workspace back to draft-only without a deploy.

export const isProactiveAutoSendEnabled = (
	env: Record<string, string | undefined>,
): boolean => env.GB_AGENT_PROACTIVE_AUTO_SEND_ENABLED !== "false";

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
type RawTravelSnapshot = {
	readonly context?: unknown;
	readonly client_master_data_id?: string | null;
	readonly snapshot_at?: string | null;
} | null;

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
	channelProvider?: string | null;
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
			// Widget conversations carry their real provider; everything else
			// keeps the historical WhatsApp default (in-flight jobs / legacy rows).
			provider:
				input.channelProvider === "website_widget"
					? "website_widget"
					: "meta_whatsapp_cloud",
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
	readonly channelProvider?: string | null;
	readonly attribution?: RawAttribution;
	readonly campaign?: RawCampaign;
	readonly clientContext?: RawClientContext;
	readonly includeCustomerTravelContext?: boolean;
	readonly redactionMode?: "redacted" | "passthrough";
	/**
	 * Soft-end (PR B): why this proactive job was queued. Forwarded to GBCA as
	 * bounded `context.automation` so its (future) soft-ending policy can only
	 * choose silence inside an autonomous continuation chain.
	 *
	 * Comes from the trusted outbox job payload (`parseProactiveDraftJobPayload`),
	 * never from chat text. Optional so legacy/synthetic callers keep working;
	 * when omitted no automation block is sent at all (a manual-shaped request).
	 */
	readonly triggerReason?: ProactiveDraftTriggerReason;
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
	// the manual path uses. Proactive drafts intentionally use passthrough visible
	// message context for parity with Draft-with-me / Copy-chat → GBCA playground;
	// the connector request still remains bounded, schema-validated, and stripped
	// of raw provider payloads.
	const conversation = toDomainConversation({
		conversationId: input.conversationId,
		channelId: input.channelId,
		channelProvider: input.channelProvider,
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

	const shared = buildSharedConnectorContext(
		{ conversation, inboundMessage },
		{ redactionMode: input.redactionMode ?? "passthrough" },
	);

	const clientContext =
		input.clientContext && typeof input.clientContext === "object"
			? (input.clientContext as Record<string, unknown>)
			: undefined;
	const travelContext =
		clientContext?.travel && typeof clientContext.travel === "object"
			? (clientContext.travel as CustomerTravelContext)
			: undefined;
	const customerTravelContext = input.includeCustomerTravelContext
		? buildCustomerTravelContext(travelContext)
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
		actionId: GB_AGENT_DRAFT_GENERATE_ACTION_ID,
		endpointUrl: input.endpointUrl,
		expectedEndpointHost: url.host,
		conversationId: input.conversationId,
		inboundMessageId: input.inboundMessageId,
		...(input.channelId ? { channelId: input.channelId } : {}),
		// Thread the real channel provider through so the connector request maps
		// widget conversations to channel.provider 'web' instead of 'whatsapp'.
		...(input.channelProvider === "website_widget"
			? { channelProvider: "website_widget" }
			: {}),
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
			...(customerTravelContext ? { customerTravelContext } : {}),
			// Soft-end (PR B): bounded automation metadata. `autonomousContinuation`
			// is the TRIGGER REASON fact ("this send is the next leg of a chain
			// Switchbord already started"), NOT the depth cap and NOT anything
			// inferred from the conversation. website_widget sends false until the
			// product defines widget continuation semantics.
			...(input.triggerReason
				? {
						automation: {
							triggerReason: input.triggerReason,
							autonomousContinuation: input.triggerReason === "continuation",
						},
					}
				: {}),
		},
	} as unknown as ConnectorDraftRunJobPayload;
};

// ── Main runtime ─────────────────────────────────────────────────────────────

// ── Auto-send-first (flow-completion trigger + explicit workspace opt-in) ────
//
// After a successful draft run, the FIRST flow/keyword-triggered proactive
// draft in a conversation may be auto-accepted through the SAME atomic accept
// RPC operators use (accept_message_draft_for_dispatch, called with a NULL
// system user — see acceptProactiveDraftForAutoSendInSupabase). Every gate
// below must pass; any failure or uncertainty degrades to draft-only, never
// fails the job, and leaves the pending draft for the operator.
//
// GBCA connector drafts always persist with metadata.policyDecisions
// { draftOnly: true, requiresHumanApproval: true } — the connector never
// grants send authority. The approval requirement is satisfied HERE by the
// workspace admin's explicit proactiveDraftAutoSendFirst opt-in, and only for
// a sendable route: route='draft_reply' with status='pending'. human_review
// rows are refused both here and by the DB layer-4 guard inside the RPC.

const AUTO_SEND_AUTHOR_LABEL = "GB Agent";

type GateQueryRow = Record<string, unknown>;

const firstRowOrNull = async (
	// biome-ignore lint/suspicious/noExplicitAny: supabase query builder shape not in generated types
	query: any,
	context: string,
): Promise<GateQueryRow | null> => {
	const result = await query;
	if (result.error) {
		throw new Error(`${context}: ${result.error.message}`);
	}
	const rows = Array.isArray(result.data) ? result.data : [];
	return (rows[0] as GateQueryRow | undefined) ?? null;
};

const maybeAutoSendFirstProactiveDraft = async (input: {
	readonly admin: AdminClient;
	readonly workspaceId: string;
	readonly conversationId: string;
	readonly inboundMessageId: string;
	readonly triggerReason: ProactiveDraftTriggerReason;
	readonly settings: GbAgentWorkspaceSettings;
	readonly channelId?: string | null;
	readonly env: Record<string, string | undefined>;
}): Promise<string> => {
	const { admin, workspaceId, conversationId, inboundMessageId } = input;
	// Single hoisted cast: message_drafts / messages.created_by are not yet in
	// the generated Supabase types (they lag migrations; the whole repo uses
	// this pattern for these tables).
	// biome-ignore lint/suspicious/noExplicitAny: message_drafts/messages columns pending generated types refresh
	const db = admin as any;

	const isWidgetTrigger = input.triggerReason === "website_widget";

	if (!isWidgetTrigger) {
		// Gate (a): workspace explicitly opted in to auto-send-first. The widget
		// path deliberately BYPASSES this WhatsApp workspace toggle — widget
		// auto-send authority comes from the per-widget aiMode read below.
		if (input.settings.proactiveDraftAutoSendFirst !== true) return "";

		// Gate (b): flow_completion / keyword / continuation triggers may
		// auto-send here. Plain all_inbound proactive drafts (including legacy
		// jobs whose payload carries no triggerReason) are draft-only unless the
		// workspace explicitly opts into the dangerous YOLO all-inbound mode.
		const yoloAllInbound =
			input.triggerReason === "all_inbound" &&
			input.settings.proactiveDraftAutoSendAllInbound === true;
		if (
			input.triggerReason !== "flow_completion" &&
			input.triggerReason !== "keyword" &&
			input.triggerReason !== "continuation" &&
			!yoloAllInbound
		) {
			return "";
		}
	}

	// Gate (c): ops kill switch. Shipped active; only the literal string
	// "false" disables it (see isProactiveAutoSendEnabled). Applies to the
	// widget path too.
	if (!isProactiveAutoSendEnabled(input.env)) return "";

	// Pause Robot re-check: operator may have paused after draft generation
	// but before this auto-send path runs — refuse autonomous accept/send.
	try {
		// biome-ignore lint/suspicious/noExplicitAny: robot_paused_until lags generated types
		const pauseRow = await (admin as any)
			.from("conversations")
			.select("robot_paused_until")
			.eq("id", conversationId)
			.eq("workspace_id", workspaceId)
			.maybeSingle();
		const until =
			typeof pauseRow?.data?.robot_paused_until === "string"
				? pauseRow.data.robot_paused_until
				: null;
		if (isRobotPausedAt(until)) {
			console.log("[proactive-draft] auto-send skipped: robot paused", {
				workspaceId,
				conversationId,
				until,
			});
			return " [auto-send skipped: robot_paused]";
		}
	} catch (pauseError) {
		// Fail closed for autonomous send: do not auto-send if we cannot confirm
		// the conversation is unpaused.
		console.warn(
			"[proactive-draft] auto-send robot pause check failed; refusing auto-send",
			{
				workspaceId,
				conversationId,
				error:
					pauseError instanceof Error ? pauseError.message : String(pauseError),
			},
		);
		return " [auto-send skipped: robot_pause_check_failed]";
	}

	try {
		if (isWidgetTrigger) {
			// Widget gate (a'/b'): FRESH read of the widget's own settings at
			// accept time — the operator may have flipped aiMode since the job
			// was enqueued. Fail closed: missing channelId, missing row, query
			// error (caught below), or any aiMode other than 'auto_send' keeps
			// the draft pending for the operator.
			if (!input.channelId) return "";
			const widgetRow = await firstRowOrNull(
				db
					.from("website_widget_channels")
					.select("settings")
					.eq("workspace_id", workspaceId)
					.eq("channel_id", input.channelId)
					.limit(1),
				"auto-send gate: website widget settings lookup",
			);
			if (!widgetRow) return "";
			const widgetSettings =
				typeof widgetRow.settings === "object" && widgetRow.settings !== null
					? (widgetRow.settings as Record<string, unknown>)
					: {};
			if (widgetSettings.aiMode !== "auto_send") return "";
		}

		const triggerMessage = await firstRowOrNull(
			db
				.from("messages")
				.select("id, created_at")
				.eq("workspace_id", workspaceId)
				.eq("conversation_id", conversationId)
				.eq("id", inboundMessageId)
				.limit(1),
			"auto-send gate: trigger message lookup",
		);
		const triggerCreatedAt =
			typeof triggerMessage?.created_at === "string"
				? triggerMessage.created_at
				: null;
		if (!triggerCreatedAt) return "";

		// Gate (d): FIRST auto-send after THIS trigger. "First" means:
		//   1. No draft proposed after the trigger carries the durable
		//      metadata.autoSent='true' marker;
		//   2. No ACCEPTED message_drafts row proposed after the trigger (an
		//      operator — or a prior auto-send whose marker write was lost — already
		//      sent a draft for this trigger window);
		//   3. No outbound messages row with created_by set after the trigger (a
		//      human already engaged via the composer after the Flow completion).
		// Deliberately NOT gated on "any outbound after the first inbound":
		// campaign/template sends have created_by NULL and must not block the
		// first auto-send. Historical human/operator replies from an old booking
		// thread must also not block a new re-engage Flow completion; scope the
		// gates to triggerCreatedAt so resurrected conversations can auto-send.
		const priorAutoSent = await firstRowOrNull(
			db
				.from("message_drafts")
				.select("id")
				.eq("workspace_id", workspaceId)
				.eq("conversation_id", conversationId)
				.eq("metadata->>autoSent", "true")
				.gte("proposed_at", triggerCreatedAt)
				.limit(1),
			"auto-send gate: prior autoSent draft",
		);
		if (priorAutoSent) return "";

		const priorAccepted = await firstRowOrNull(
			db
				.from("message_drafts")
				.select("id")
				.eq("workspace_id", workspaceId)
				.eq("conversation_id", conversationId)
				.eq("status", "accepted")
				.gte("proposed_at", triggerCreatedAt)
				.limit(1),
			"auto-send gate: prior accepted draft",
		);
		if (priorAccepted) return "";

		const humanOutbound = await firstRowOrNull(
			db
				.from("messages")
				.select("id")
				.eq("workspace_id", workspaceId)
				.eq("conversation_id", conversationId)
				.eq("direction", "outbound")
				.not("created_by", "is", null)
				.gte("created_at", triggerCreatedAt)
				.limit(1),
			"auto-send gate: human outbound message",
		);
		if (humanOutbound) return "";

		// Gate (e): the run actually produced a sendable PENDING draft for this
		// inbound message. recordConnectorDraftRunInSupabase stamps
		// inbound_message_id on the row; route must be 'draft_reply' (the only
		// sendable connector route — 'human_review' is a non-sendable handoff
		// packet and is additionally hard-refused inside the accept RPC).
		const draftRow = await firstRowOrNull(
			db
				.from("message_drafts")
				.select("id, route, status, content, proposed_at")
				.eq("workspace_id", workspaceId)
				.eq("conversation_id", conversationId)
				.eq("inbound_message_id", inboundMessageId)
				.eq("status", "pending")
				.order("proposed_at", { ascending: false })
				.limit(1),
			"auto-send gate: pending draft lookup",
		);
		const draftId = typeof draftRow?.id === "string" ? draftRow.id : null;
		if (!draftId || draftRow?.route !== "draft_reply") return "";

		// Gate (f): bounded autonomous depth for continuation replies only.
		// Flow/keyword triggers remain chain starters, preserving the existing
		// trigger-scoped auto-send-first behavior for resurrected conversations
		// that may have ancient autoSent history. A configured depth >1 lets a
		// customer reply after a prior GB-Agent auto-send trigger/send another draft,
		// but only until a real human operator sends an outbound message.
		const maxDepth = Math.max(
			1,
			Math.min(25, Math.round(input.settings.proactiveDraftAutoSendMaxDepth)),
		);
		let previousAutoSentCount = 0;
		if (input.triggerReason === "continuation") {
			const latestHumanBeforeTrigger = await firstRowOrNull(
				db
					.from("messages")
					.select("id, created_at")
					.eq("workspace_id", workspaceId)
					.eq("conversation_id", conversationId)
					.eq("direction", "outbound")
					.not("created_by", "is", null)
					.lt("created_at", triggerCreatedAt)
					.order("created_at", { ascending: false })
					.limit(1),
				"auto-send gate: latest human outbound before trigger",
			);
			let starterQuery = db
				.from("message_drafts")
				.select("id, proposed_at, metadata")
				.eq("workspace_id", workspaceId)
				.eq("conversation_id", conversationId)
				.eq("metadata->>autoSent", "true")
				.lt("proposed_at", triggerCreatedAt)
				.order("proposed_at", { ascending: false })
				.limit(10);
			if (typeof latestHumanBeforeTrigger?.created_at === "string") {
				starterQuery = starterQuery.gte(
					"proposed_at",
					latestHumanBeforeTrigger.created_at,
				);
			}
			const starterResult = await starterQuery;
			if (starterResult.error) {
				throw new Error(
					`auto-send gate: autonomous starter lookup: ${starterResult.error.message}`,
				);
			}
			const starterRow = Array.isArray(starterResult.data)
				? starterResult.data.find((row: Record<string, unknown>) => {
						const metadata =
							typeof row.metadata === "object" && row.metadata !== null
								? (row.metadata as Record<string, unknown>)
								: {};
						const reason = metadata.autoSendReason;
						return reason === "flow_completion" || reason === "keyword";
					})
				: null;
			const starterProposedAt =
				typeof starterRow?.proposed_at === "string"
					? starterRow.proposed_at
					: null;
			if (!starterProposedAt) return "";

			const previousAutoSentResult = await db
				.from("message_drafts")
				.select("id")
				.eq("workspace_id", workspaceId)
				.eq("conversation_id", conversationId)
				.eq("metadata->>autoSent", "true")
				.gte("proposed_at", starterProposedAt)
				.lt("proposed_at", triggerCreatedAt)
				.order("proposed_at", { ascending: true })
				.limit(maxDepth);
			if (previousAutoSentResult.error) {
				throw new Error(
					`auto-send gate: prior autonomous depth count: ${previousAutoSentResult.error.message}`,
				);
			}
			previousAutoSentCount = Array.isArray(previousAutoSentResult.data)
				? previousAutoSentResult.data.length
				: 0;
			if (previousAutoSentCount === 0) return "";
			if (previousAutoSentCount >= maxDepth) return "";
		}

		// All remaining duplicate/race checks live inside the accept RPC. Do not
		// short-circuit here: the RPC can settle a duplicate-skipped draft
		// transactionally so it does not remain pending and reseed the composer.
		// This worker only finds the candidate draft and delegates the final decision.

		// All gates passed: accept atomically as the system (NULL user), which
		// also merges {autoSent: true, autoSendReason} into the draft metadata.
		const accept = await acceptProactiveDraftForAutoSendInSupabase(admin, {
			workspaceId,
			conversationId,
			draftId,
			authorLabel: AUTO_SEND_AUTHOR_LABEL,
			autoSendReason: input.triggerReason,
		});
		if (!accept.accepted) {
			// send_blocked / not_pending / raced accept — draft-only degradation.
			console.log("[proactive-draft] auto-send skipped by accept rpc", {
				workspaceId,
				conversationId,
				draftId,
				reason: accept.reason,
			});
			return ` [auto-send skipped: ${accept.reason}]`;
		}

		// Single structured success line — IDs only, no PII.
		console.log("[proactive-draft] auto-sent draft", {
			workspaceId,
			conversationId,
			draftId,
			triggerReason: input.triggerReason,
			previousAutoSentCount,
			maxDepth,
		});
		return ` [auto-sent draft=${draftId}]`;
	} catch (error) {
		// Requirement: auto-send failures must NEVER fail the job. The draft
		// stays pending for the operator (draft-only degradation).
		console.error("[proactive-draft] auto-send failed; draft left pending", {
			workspaceId,
			conversationId,
			error: error instanceof Error ? error.message : String(error),
		});
		return " [auto-send failed: draft left pending]";
	}
};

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

	// Run before expensive endpoint/GBCA work so a paused conversation skips quickly.
	// Soft-fail open on lookup errors (mirrors suppression); fail closed when the
	// column is present and active.
	try {
		// biome-ignore lint/suspicious/noExplicitAny: robot_paused_until lags generated types
		const pauseLookup = await (admin as any)
			.from("conversations")
			.select("robot_paused_until")
			.eq("id", conversationId)
			.eq("workspace_id", job.workspaceId)
			.maybeSingle();
		const robotPausedUntil =
			typeof pauseLookup?.data?.robot_paused_until === "string"
				? pauseLookup.data.robot_paused_until
				: pauseLookup?.data?.robot_paused_until === null
					? null
					: undefined;
		if (isRobotPausedAt(robotPausedUntil ?? null)) {
			return {
				jobType: job.jobType,
				summary: `connector.proactive_draft skipped: robot paused on conversation ${conversationId} until ${robotPausedUntil ?? "unknown"}`,
			};
		}
	} catch (pauseError) {
		console.warn("[proactive-draft] robot pause check failed; proceeding", {
			workspaceId: job.workspaceId,
			conversationId,
			error:
				pauseError instanceof Error ? pauseError.message : String(pauseError),
		});
	}

	// Split-brain guard: if a HUMAN operator sent an outbound reply in this
	// conversation within the suppression window, skip generating entirely so
	// the auto-responder doesn't fire a reply right behind the operator. This
	// backstops the send-path cancellation (which cancels jobs still PENDING) by
	// also catching the race where a job was already claimed/running when the
	// operator hit send. Best-effort — a lookup failure degrades to generating
	// (the send-path cancel + auto-send gates remain as further guards).
	try {
		const suppressed = await hasRecentHumanReplyInSupabase(admin, {
			workspaceId: job.workspaceId,
			conversationId,
			windowMinutes: settings.proactiveDraftSuppressAfterHumanReplyMinutes,
		});
		if (suppressed) {
			return {
				jobType: job.jobType,
				summary: `connector.proactive_draft skipped: human reply within ${settings.proactiveDraftSuppressAfterHumanReplyMinutes}m suppression window for conversation ${conversationId}`,
			};
		}
	} catch (suppressionError) {
		console.warn("[proactive-draft] suppression check failed; proceeding", {
			workspaceId: job.workspaceId,
			conversationId,
			error:
				suppressionError instanceof Error
					? suppressionError.message
					: String(suppressionError),
		});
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
			"id, workspace_id, channel_id, contact_id, robot_paused_until, channels(provider), contacts(id, phone_e164, name, locale, email, subscriber_status, consent_state), messages(id, direction, body, created_at, author_label, template_name, payload)",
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
	// Defense in depth: re-check after full conversation load (column may have
	// flipped mid-flight between the lean lookup and this select).
	if (isRobotPausedAt(conv.robot_paused_until ?? null)) {
		return {
			jobType: job.jobType,
			summary: `connector.proactive_draft skipped: robot paused on conversation ${conversationId} until ${conv.robot_paused_until ?? "unknown"}`,
		};
	}
	// channels(provider) embed: object for a single-row FK join; be defensive
	// about array shape (PostgREST returns arrays for non-unique embeds).
	const channelEmbed = Array.isArray(conv.channels)
		? conv.channels[0]
		: conv.channels;
	const channelProvider: string | null =
		channelEmbed && typeof channelEmbed.provider === "string"
			? channelEmbed.provider
			: null;
	let travelSnapshot: RawTravelSnapshot = null;
	if (settings.includeCustomerTravelContext && conv.contact_id) {
		// biome-ignore lint/suspicious/noExplicitAny: contact_travel_context_snapshots generated types lag migration.
		const travelResult = await (admin as any)
			.from("contact_travel_context_snapshots")
			.select("context, client_master_data_id, snapshot_at")
			.eq("workspace_id", job.workspaceId)
			.eq("contact_id", conv.contact_id)
			.order("snapshot_at", { ascending: false })
			.limit(1);
		if (travelResult.error) {
			console.warn("[proactive-draft] travel context lookup failed; omitting", {
				workspaceId: job.workspaceId,
				conversationId,
				error: travelResult.error.message,
			});
		} else {
			travelSnapshot = Array.isArray(travelResult.data)
				? ((travelResult.data[0] as RawTravelSnapshot | undefined) ?? null)
				: null;
		}
	}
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
		channelProvider,
		includeCustomerTravelContext: settings.includeCustomerTravelContext,
		// Soft-end (PR B): propagate the trusted outbox trigger reason so GBCA
		// receives context.automation on every proactive run.
		triggerReason: jobPayload.triggerReason,
		clientContext:
			settings.includeCustomerTravelContext && travelSnapshot?.context
				? {
						source: "udb_travel_context",
						travel: {
							...(travelSnapshot.context &&
							typeof travelSnapshot.context === "object" &&
							!Array.isArray(travelSnapshot.context)
								? (travelSnapshot.context as Record<string, unknown>)
								: {}),
							clientMasterDataId:
								travelSnapshot.client_master_data_id ?? undefined,
						} as CustomerTravelContext,
					}
				: undefined,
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

	let result: { readonly jobType: string; readonly summary: string };
	try {
		result = await runConnectorDraftRunJob({
			admin,
			job: syntheticJob,
			// BORD-922: honor the workspace's per-call hard ceiling. 5min default
			// keeps a stuck GBCA generation from holding the violet "thinking"
			// cell open for the operator; the outbox retry mechanism (up to
			// settings.proactiveDraftGenerationMaxRetries additional attempts)
			// handles transient failures, so the timeout SHOULD fire only on
			// truly stuck generations.
			timeoutMs: settings.proactiveDraftGenerationTimeoutSeconds * 1000,
			payload: parseConnectorDraftRunJobPayload(
				draftRunJobPayload as unknown as Record<string, unknown>,
			),
		});
	} catch (error) {
		// BORD-922: structured single-line log so ops can grep for stuck cells
		// AND for the final attempt that just dead-lettered. The connector
		// runtime already broadcast a `failed` event for the app UI, so the
		// operator's violet cell flips to red via realtime; this log is the
		// server-side audit trail.
		const outerAttempt = job.attemptCount ?? 0;
		const outerMaxAttempts = job.maxAttempts ?? 0;
		const isFinalAttempt =
			outerMaxAttempts > 0 && outerAttempt >= outerMaxAttempts;
		const reason = error instanceof Error ? error.message : String(error);
		console.warn("[proactive-draft] generation timed out", {
			workspaceId: job.workspaceId,
			conversationId,
			inboundMessageId,
			triggerReason: jobPayload.triggerReason,
			attempt: outerAttempt,
			maxAttempts: outerMaxAttempts,
			isFinalAttempt,
			timeoutMs: settings.proactiveDraftGenerationTimeoutSeconds * 1000,
			timeoutSeconds: settings.proactiveDraftGenerationTimeoutSeconds,
			maxRetries: settings.proactiveDraftGenerationMaxRetries,
			reason: reason.slice(0, 300),
		});
		throw error;
	}

	// 5. Auto-send-first: only after a SUCCESSFUL draft run, and only when every
	// gate passes (workspace opt-in, flow/keyword trigger, kill switch, first
	// send in the conversation, sendable pending draft). Failures inside never
	// throw — the job stays successful and the draft stays pending.
	const autoSendNote = await maybeAutoSendFirstProactiveDraft({
		admin,
		workspaceId: job.workspaceId,
		conversationId,
		inboundMessageId,
		triggerReason: jobPayload.triggerReason,
		settings,
		channelId: conv.channel_id ?? null,
		env: process.env,
	});

	return {
		jobType: job.jobType,
		summary: `connector.proactive_draft → ${result.summary}${autoSendNote}`,
	};
};
