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
};
