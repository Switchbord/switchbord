// ── Canonical GB-Agent connector identifiers (BORD-854) ──────────────────────
// Single source of truth for the string identifiers shared across the app
// routes, the worker runtimes, and the database adapters. Numeric tuning
// constants (priority, max attempts) intentionally stay local per surface.

export const GB_AGENT_CONNECTOR_ID = "gb-customer-agent" as const;
export const GB_AGENT_DRAFT_RUN_ACTION_ID = "draft_run" as const;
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
};
