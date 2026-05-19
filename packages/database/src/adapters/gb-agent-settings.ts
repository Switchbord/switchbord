import type {
	GbAgentAccessDecision,
	GbAgentAccessMode,
	GbAgentMode,
	GbAgentWorkspaceSettings,
	GbAgentWorkspaceSettingsUpdate,
} from "@repo/domain";
import {
	DEFAULT_GB_AGENT_WORKSPACE_SETTINGS,
	GB_AGENT_MODES,
} from "@repo/domain";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";
import { expectData } from "./shared";

type SupabaseErrorLike = { readonly message?: string } | null;

type GbAgentWorkspaceSettingsRow = {
	readonly workspace_id: string;
	readonly enabled: boolean;
	readonly mode_draft_reply_enabled: boolean;
	readonly mode_draft_with_me_enabled: boolean;
	readonly mode_human_review_preview_enabled: boolean;
	readonly access_mode: string;
};

type UserIdRow = { readonly user_id: string };

const GB_AGENT_MODE_SET = new Set<string>(GB_AGENT_MODES);
const GB_AGENT_ACCESS_MODE_SET = new Set<string>(["all_members", "allowlist"]);

const SETTINGS_SELECT =
	"workspace_id, enabled, mode_draft_reply_enabled, mode_draft_with_me_enabled, mode_human_review_preview_enabled, access_mode";

const safeExpectData = <T>(
	data: T | null,
	error: SupabaseErrorLike,
	context: string,
): T => expectData(data, error as { message: string } | null, context);

const uniqueSortedIds = (ids: readonly string[] = []) =>
	Array.from(
		new Set(ids.map((id) => id.trim()).filter((id) => id.length > 0)),
	).sort((left, right) => left.localeCompare(right));

const normalizeAccessMode = (value: unknown): GbAgentAccessMode =>
	value === "allowlist" ? "allowlist" : "all_members";

export const normalizeGbAgentMode = (value: unknown): GbAgentMode | null => {
	if (typeof value !== "string") return null;
	return GB_AGENT_MODE_SET.has(value) ? (value as GbAgentMode) : null;
};

export const getDefaultGbAgentWorkspaceSettings = (
	workspaceId: string,
): GbAgentWorkspaceSettings => ({
	workspaceId,
	...DEFAULT_GB_AGENT_WORKSPACE_SETTINGS,
	allowedUserIds: [],
});

const rowToSettings = (
	workspaceId: string,
	row: GbAgentWorkspaceSettingsRow | null,
	allowedUserIds: readonly string[],
): GbAgentWorkspaceSettings => {
	if (!row) return getDefaultGbAgentWorkspaceSettings(workspaceId);
	return {
		workspaceId,
		enabled: row.enabled === true,
		draftReplyEnabled: row.mode_draft_reply_enabled !== false,
		draftWithMeEnabled: row.mode_draft_with_me_enabled === true,
		humanReviewPreviewEnabled: row.mode_human_review_preview_enabled === true,
		accessMode: normalizeAccessMode(row.access_mode),
		allowedUserIds: uniqueSortedIds(allowedUserIds),
	};
};

const selectSettingsRow = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<GbAgentWorkspaceSettingsRow | null> => {
	// biome-ignore lint/suspicious/noExplicitAny: generated Database types may lag this additive migration.
	const result = await (admin as any)
		.from("gb_agent_workspace_settings")
		.select(SETTINGS_SELECT)
		.eq("workspace_id", workspaceId)
		.maybeSingle();
	if (result.error) {
		throw new Error(
			`get gb-agent workspace settings failed: ${result.error.message}`,
		);
	}
	return result.data as GbAgentWorkspaceSettingsRow | null;
};

const selectAllowedUserIds = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<string[]> => {
	// biome-ignore lint/suspicious/noExplicitAny: generated Database types may lag this additive migration.
	const result = await (admin as any)
		.from("gb_agent_user_access")
		.select("user_id")
		.eq("workspace_id", workspaceId)
		.order("user_id", { ascending: true });
	if (result.error) {
		throw new Error(`get gb-agent allowlist failed: ${result.error.message}`);
	}
	return uniqueSortedIds(
		((result.data ?? []) as UserIdRow[]).map((row) => row.user_id),
	);
};

const selectWorkspaceMemberIds = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	userIds: readonly string[],
): Promise<Set<string>> => {
	const normalized = uniqueSortedIds(userIds);
	if (normalized.length === 0) return new Set();
	// biome-ignore lint/suspicious/noExplicitAny: query builder typing is cumbersome for dynamic membership validation.
	const result = await (admin as any)
		.from("workspace_members")
		.select("user_id")
		.eq("workspace_id", workspaceId)
		.in("user_id", normalized);
	if (result.error) {
		throw new Error(
			`validate gb-agent allowlist failed: ${result.error.message}`,
		);
	}
	return new Set(
		((result.data ?? []) as UserIdRow[]).map((row) => row.user_id),
	);
};

const isWorkspaceMember = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	userId: string,
): Promise<boolean> => {
	// biome-ignore lint/suspicious/noExplicitAny: generated Database types may lag migrations in tests and deploys.
	const result = await (admin as any)
		.from("workspace_members")
		.select("user_id")
		.eq("workspace_id", workspaceId)
		.eq("user_id", userId)
		.maybeSingle();
	if (result.error) {
		throw new Error(
			`check gb-agent workspace member failed: ${result.error.message}`,
		);
	}
	return result.data != null;
};

export const getGbAgentWorkspaceSettingsFromSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<GbAgentWorkspaceSettings> => {
	const [row, allowedUserIds] = await Promise.all([
		selectSettingsRow(admin, workspaceId),
		selectAllowedUserIds(admin, workspaceId),
	]);
	return rowToSettings(workspaceId, row, allowedUserIds);
};

export const updateGbAgentWorkspaceSettingsInSupabase = async (
	admin: SupabaseClient<Database>,
	input: GbAgentWorkspaceSettingsUpdate,
): Promise<GbAgentWorkspaceSettings> => {
	const current = await getGbAgentWorkspaceSettingsFromSupabase(
		admin,
		input.workspaceId,
	);
	const accessMode = input.accessMode ?? current.accessMode;
	if (!GB_AGENT_ACCESS_MODE_SET.has(accessMode)) {
		throw new Error(`invalid gb-agent access mode: ${String(accessMode)}`);
	}

	const allowedUserIds =
		accessMode === "allowlist"
			? uniqueSortedIds(input.allowedUserIds ?? current.allowedUserIds)
			: [];
	const memberIds = await selectWorkspaceMemberIds(
		admin,
		input.workspaceId,
		allowedUserIds,
	);
	const invalidUserIds = allowedUserIds.filter((id) => !memberIds.has(id));
	if (invalidUserIds.length > 0) {
		throw new Error(
			`gb-agent allowedUserIds are not workspace members: ${invalidUserIds.join(", ")}`,
		);
	}

	const patch = {
		workspace_id: input.workspaceId,
		enabled: input.enabled ?? current.enabled,
		mode_draft_reply_enabled:
			input.draftReplyEnabled ?? current.draftReplyEnabled,
		mode_draft_with_me_enabled:
			input.draftWithMeEnabled ?? current.draftWithMeEnabled,
		mode_human_review_preview_enabled:
			input.humanReviewPreviewEnabled ?? current.humanReviewPreviewEnabled,
		access_mode: accessMode,
		updated_by: input.updatedBy ?? null,
	};

	// biome-ignore lint/suspicious/noExplicitAny: generated Database types may lag this additive migration.
	const upsertResult = await (admin as any)
		.from("gb_agent_workspace_settings")
		.upsert(patch, { onConflict: "workspace_id" })
		.select(SETTINGS_SELECT)
		.single();
	const updatedRow = safeExpectData(
		upsertResult.data,
		upsertResult.error,
		"upsert gb-agent workspace settings",
	) as GbAgentWorkspaceSettingsRow;

	// biome-ignore lint/suspicious/noExplicitAny: generated Database types may lag this additive migration.
	const deleteResult = await (admin as any)
		.from("gb_agent_user_access")
		.delete()
		.eq("workspace_id", input.workspaceId);
	if (deleteResult.error) {
		throw new Error(
			`clear gb-agent allowlist failed: ${deleteResult.error.message}`,
		);
	}

	if (accessMode === "allowlist" && allowedUserIds.length > 0) {
		// biome-ignore lint/suspicious/noExplicitAny: generated Database types may lag this additive migration.
		const insertResult = await (admin as any)
			.from("gb_agent_user_access")
			.insert(
				allowedUserIds.map((userId) => ({
					workspace_id: input.workspaceId,
					user_id: userId,
					created_by: input.updatedBy ?? null,
				})),
			);
		if (insertResult.error) {
			throw new Error(
				`replace gb-agent allowlist failed: ${insertResult.error.message}`,
			);
		}
	}

	const persistedAllowedUserIds = await selectAllowedUserIds(
		admin,
		input.workspaceId,
	);
	return rowToSettings(input.workspaceId, updatedRow, persistedAllowedUserIds);
};

const isModeEnabled = (
	settings: GbAgentWorkspaceSettings,
	mode: GbAgentMode,
) => {
	switch (mode) {
		case "draft_reply":
			return settings.draftReplyEnabled;
		case "draft_with_me":
			return settings.draftWithMeEnabled;
		case "human_review_preview":
			return settings.humanReviewPreviewEnabled;
	}
};

export const getGbAgentAccessDecisionFromSupabase = async (
	admin: SupabaseClient<Database>,
	input: { workspaceId: string; userId: string; mode: unknown },
): Promise<GbAgentAccessDecision> => {
	const mode = normalizeGbAgentMode(input.mode);
	const settings = await getGbAgentWorkspaceSettingsFromSupabase(
		admin,
		input.workspaceId,
	);
	if (!mode) {
		return {
			workspaceId: input.workspaceId,
			userId: input.userId,
			mode: null,
			allowed: false,
			reason: "invalid_mode",
			settings,
		};
	}

	if (!settings.enabled) {
		return {
			workspaceId: input.workspaceId,
			userId: input.userId,
			mode,
			allowed: false,
			reason: "workspace_disabled",
			settings,
		};
	}

	if (!isModeEnabled(settings, mode)) {
		return {
			workspaceId: input.workspaceId,
			userId: input.userId,
			mode,
			allowed: false,
			reason: "mode_disabled",
			settings,
		};
	}

	if (!(await isWorkspaceMember(admin, input.workspaceId, input.userId))) {
		return {
			workspaceId: input.workspaceId,
			userId: input.userId,
			mode,
			allowed: false,
			reason: "not_workspace_member",
			settings,
		};
	}

	if (
		settings.accessMode === "allowlist" &&
		!settings.allowedUserIds.includes(input.userId)
	) {
		return {
			workspaceId: input.workspaceId,
			userId: input.userId,
			mode,
			allowed: false,
			reason: "not_allowlisted",
			settings,
		};
	}

	return {
		workspaceId: input.workspaceId,
		userId: input.userId,
		mode,
		allowed: true,
		reason: null,
		settings,
	};
};
