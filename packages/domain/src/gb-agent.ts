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
	| "continuation";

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
	 * Max autonomous GB-Agent sends in one no-human-intervention chain. Default 1
	 * preserves auto-send-first behavior. Range 1–3.
	 */
	readonly proactiveDraftAutoSendMaxDepth: number;
}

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
	readonly proactiveDraftAutoSendMaxDepth?: number;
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
	proactiveDraftAutoSendMaxDepth: 1,
};
