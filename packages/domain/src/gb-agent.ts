// ── Canonical GB-Agent connector identifiers (BORD-854) ──────────────────────
// Single source of truth for the string identifiers shared across the app
// routes, the worker runtimes, and the database adapters. Numeric tuning
// constants (priority, max attempts) intentionally stay local per surface.

export const GB_AGENT_CONNECTOR_ID = "gb-customer-agent" as const;
export const GB_AGENT_DRAFT_RUN_ACTION_ID = "draft_run" as const;
// GBCA playground-style generation branch. Used by Draft-with-me and by
// proactive/auto-send-first drafts that must run with the same full-agent
// mode instead of the legacy deterministic/heuristic pre-gates.
export const GB_AGENT_DRAFT_GENERATE_ACTION_ID = "draft.generate" as const;
export const CONNECTOR_DRAFT_RUN_JOB_TYPE = "connector.draft_run" as const;
export const PROACTIVE_DRAFT_JOB_TYPE = "connector.proactive_draft" as const;
export const GB_AGENT_SECRET_KIND = "gb-agent-tool-surface-token" as const;

export const GB_AGENT_MODES = [
	"draft_reply",
	"draft_with_me",
	"human_review_preview",
] as const;

export type GbAgentMode = (typeof GB_AGENT_MODES)[number];

export const GB_AGENT_ACCESS_MODES = ["all_members", "allowlist"] as const;

export type GbAgentAccessMode = (typeof GB_AGENT_ACCESS_MODES)[number];

// ── Proactive draft trigger modes (BORD-818 follow-up: flow-completion
// trigger + auto-send-first) ─────────────────────────────────────────────────

export const GB_AGENT_PROACTIVE_TRIGGER_MODES = [
	"all_inbound",
	"flow_completion",
] as const;

export type GbAgentProactiveTriggerMode =
	(typeof GB_AGENT_PROACTIVE_TRIGGER_MODES)[number];

/**
 * Why a proactive draft job was queued.  Carried in the outbox job payload
 * (optional — absent on in-flight jobs queued before this feature shipped;
 * consumers must default to "all_inbound").
 */
export type ProactiveDraftTriggerReason =
	| "all_inbound"
	| "flow_completion"
	| "keyword"
	| "continuation"
	// BORD website-widget: a visitor message arrived on a website_widget
	// channel whose per-widget AI mode is 'draft' or 'auto_send'. Auto-send
	// eligibility for this reason is decided by the widget's own aiMode (the
	// worker re-reads website_widget_channels.settings at accept time), NOT by
	// the WhatsApp proactiveDraftAutoSendFirst workspace setting.
	| "website_widget";

/**
 * Case-insensitive exact-match of an inbound message body against the
 * configured proactive trigger keywords.  Both sides are trimmed and
 * lowercased; an empty/absent body or empty keyword list never matches.
 */
export const matchesProactiveTriggerKeyword = (
	body: string | null | undefined,
	keywords: readonly string[],
): boolean => {
	if (!body || keywords.length === 0) return false;
	const normalized = body.trim().toLowerCase();
	if (normalized.length === 0) return false;
	return keywords.some(
		(keyword) => keyword.trim().toLowerCase() === normalized,
	);
};

export interface GbAgentWorkspaceSettings {
	readonly workspaceId: string;
	readonly enabled: boolean;
	readonly draftReplyEnabled: boolean;
	readonly draftWithMeEnabled: boolean;
	readonly humanReviewPreviewEnabled: boolean;
	readonly accessMode: GbAgentAccessMode;
	readonly allowedUserIds: readonly string[];
	/** Master toggle: auto-generate a draft on every new inbound message. */
	readonly proactiveDraftEnabled: boolean;
	/**
	 * Seconds to wait after the inbound message arrives before firing the
	 * proactive draft job. Default 10. Range 0–300.
	 */
	readonly proactiveDraftDelaySeconds: number;
	/**
	 * When non-empty, proactive drafts only fire for conversations that carry
	 * at least one of these conversation-label names. Empty = all conversations.
	 */
	readonly proactiveDraftLabelFilters: readonly string[];
	/**
	 * How proactive drafts are triggered.  "all_inbound" = every new inbound
	 * message (BORD-818 default).  "flow_completion" = drafts fire ONLY when
	 * the inbound is a WhatsApp Flow completion (payload.replyKind ===
	 * "interactive_flow") or its trimmed lowercase body exactly matches one of
	 * proactiveDraftTriggerKeywords.
	 */
	readonly proactiveDraftTriggerMode: GbAgentProactiveTriggerMode;
	/**
	 * Case-insensitive exact-match keywords that also trigger a proactive
	 * draft in flow_completion mode.  Stored trimmed + lowercased. Empty =
	 * flow completions only.
	 */
	readonly proactiveDraftTriggerKeywords: readonly string[];
	/**
	 * When true, the worker may auto-send the first successful flow/keyword
	 * proactive draft, plus bounded continuation replies up to
	 * proactiveDraftAutoSendMaxDepth.
	 */
	readonly proactiveDraftAutoSendFirst: boolean;
	/**
	 * Explicit YOLO opt-in: when true, plain all_inbound proactive drafts may
	 * also be accepted and sent automatically without operator review.
	 * Human-review handoffs and non-sendable drafts remain blocked.
	 */
	readonly proactiveDraftAutoSendAllInbound: boolean;
	/**
	 * Max autonomous GB-Agent sends in one no-human-intervention chain. Default 1
	 * preserves auto-send-first behavior. Range 1–3.
	 */
	readonly proactiveDraftAutoSendMaxDepth: number;
	/**
	 * Split-brain guard: after a HUMAN operator sends an outbound reply in a
	 * conversation, suppress proactive drafts / auto-send for this many minutes
	 * so the auto-responder can't fire a second reply right behind the operator.
	 * On a human send the webhook/send path also cancels any still-pending
	 * proactive job for the conversation. Default 10. Range 0–1440 (0 = no
	 * suppression window; a human send still cancels the in-flight pending job).
	 */
	readonly proactiveDraftSuppressAfterHumanReplyMinutes: number;
	/**
	 * When true, include the bounded gb_travel_context_v1 customer travel context
	 * in the JSON request sent to GB-Agent. The snapshot is server-only and
	 * sanitized before it reaches the connector; off keeps draft requests to chat
	 * and campaign context only.
	 */
	readonly includeCustomerTravelContext: boolean;
}

/**
 * Clamp helper for the human-reply suppression window (0–1440 min, default 10).
 * Exported so the DB adapter, the API route, and the settings UI all agree on
 * the bounds. Non-finite / non-numeric input falls back to the default.
 */
export const PROACTIVE_DRAFT_SUPPRESS_AFTER_HUMAN_REPLY_MIN = 0;
export const PROACTIVE_DRAFT_SUPPRESS_AFTER_HUMAN_REPLY_MAX = 1440;
export const PROACTIVE_DRAFT_SUPPRESS_AFTER_HUMAN_REPLY_DEFAULT = 10;

export const normalizeProactiveDraftSuppressAfterHumanReplyMinutes = (
	value: unknown,
): number => {
	const n =
		typeof value === "number" && Number.isFinite(value)
			? value
			: PROACTIVE_DRAFT_SUPPRESS_AFTER_HUMAN_REPLY_DEFAULT;
	return Math.max(
		PROACTIVE_DRAFT_SUPPRESS_AFTER_HUMAN_REPLY_MIN,
		Math.min(PROACTIVE_DRAFT_SUPPRESS_AFTER_HUMAN_REPLY_MAX, Math.round(n)),
	);
};

export interface GbAgentWorkspaceSettingsUpdate {
	readonly workspaceId: string;
	readonly enabled?: boolean;
	readonly draftReplyEnabled?: boolean;
	readonly draftWithMeEnabled?: boolean;
	readonly humanReviewPreviewEnabled?: boolean;
	readonly accessMode?: GbAgentAccessMode;
	readonly allowedUserIds?: readonly string[];
	readonly updatedBy?: string | null;
	readonly proactiveDraftEnabled?: boolean;
	readonly proactiveDraftDelaySeconds?: number;
	readonly proactiveDraftLabelFilters?: readonly string[];
	readonly proactiveDraftTriggerMode?: GbAgentProactiveTriggerMode;
	readonly proactiveDraftTriggerKeywords?: readonly string[];
	readonly proactiveDraftAutoSendFirst?: boolean;
	readonly proactiveDraftAutoSendAllInbound?: boolean;
	readonly proactiveDraftAutoSendMaxDepth?: number;
	readonly proactiveDraftSuppressAfterHumanReplyMinutes?: number;
	readonly includeCustomerTravelContext?: boolean;
}

export type GbAgentAccessDeniedReason =
	| "invalid_mode"
	| "workspace_disabled"
	| "mode_disabled"
	| "not_workspace_member"
	| "not_allowlisted";

export interface GbAgentAccessDecision {
	readonly workspaceId: string;
	readonly userId: string;
	readonly mode: GbAgentMode | null;
	readonly allowed: boolean;
	readonly reason: GbAgentAccessDeniedReason | null;
	readonly settings: GbAgentWorkspaceSettings;
}

export const DEFAULT_GB_AGENT_WORKSPACE_SETTINGS = {
	enabled: false,
	draftReplyEnabled: true,
	draftWithMeEnabled: false,
	humanReviewPreviewEnabled: false,
	accessMode: "all_members" as const,
	allowedUserIds: [] as const,
	proactiveDraftEnabled: false,
	proactiveDraftDelaySeconds: 10,
	proactiveDraftLabelFilters: [] as const,
	proactiveDraftTriggerMode: "all_inbound" as const,
	proactiveDraftTriggerKeywords: [] as const,
	proactiveDraftAutoSendFirst: false,
	proactiveDraftAutoSendAllInbound: false,
	proactiveDraftAutoSendMaxDepth: 1,
	proactiveDraftSuppressAfterHumanReplyMinutes: 10,
	includeCustomerTravelContext: false,
};
