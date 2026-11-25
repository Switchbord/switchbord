import type {
	GbAgentAccessDecision,
	GbAgentAccessMode,
	GbAgentMode,
	GbAgentProactiveTriggerMode,
	GbAgentWorkspaceSettings,
	GbAgentWorkspaceSettingsUpdate,
	ProactiveDraftTriggerReason,
} from "@repo/domain";
import {
	DEFAULT_GB_AGENT_WORKSPACE_SETTINGS,
	GB_AGENT_MODES,
	GB_AGENT_PROACTIVE_TRIGGER_MODES,
	matchesProactiveTriggerKeyword,
	normalizeProactiveDraftGenerationMaxRetries,
	normalizeProactiveDraftGenerationTimeoutSeconds,
	normalizeProactiveDraftSuppressAfterHumanReplyMinutes,
	PROACTIVE_DRAFT_JOB_TYPE,
} from "@repo/domain";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";
import { scheduleRealtimeFlushForWorkspace } from "../realtime-relay";
import {
	isOutboxDoorbellEnabled,
	OUTBOX_DOORBELL_JOB_COLUMNS,
	ringAcceptedDraftDispatchDoorbell,
	ringOutboxDoorbellsForRows,
} from "./outbox-doorbell";
import { expectData } from "./shared";

type SupabaseErrorLike = { readonly message?: string } | null;

type GbAgentWorkspaceSettingsRow = {
	readonly workspace_id: string;
	readonly enabled: boolean;
	readonly mode_draft_reply_enabled: boolean;
	readonly mode_draft_with_me_enabled: boolean;
	readonly mode_human_review_preview_enabled: boolean;
	readonly access_mode: string;
	readonly proactive_draft_enabled?: boolean | null;
	readonly proactive_draft_delay_seconds?: number | null;
	readonly proactive_draft_label_filters?: string[] | null;
	readonly proactive_draft_trigger_mode?: string | null;
	readonly proactive_draft_trigger_keywords?: string[] | null;
	readonly proactive_draft_auto_send_first?: boolean | null;
	readonly proactive_draft_auto_send_all_inbound?: boolean | null;
	readonly proactive_draft_auto_send_max_depth?: number | null;
	readonly proactive_draft_suppress_after_human_reply_minutes?: number | null;
	readonly include_customer_travel_context?: boolean | null;
	readonly proactive_draft_generation_timeout_seconds?: number | null;
	readonly proactive_draft_generation_max_retries?: number | null;
};

type UserIdRow = { readonly user_id: string };

const GB_AGENT_MODE_SET = new Set<string>(GB_AGENT_MODES);
const GB_AGENT_ACCESS_MODE_SET = new Set<string>(["all_members", "allowlist"]);

// Columns that have existed on gb_agent_workspace_settings for a long time and
// are safe to select unconditionally. Kept separate from the recent additive
// columns below so a deploy-before-migrate window (a new column selected by
// code before its migration has been applied to prod) degrades gracefully to
// defaults instead of throwing and taking down the ENTIRE GB-Agent worker path
// (every proactive-draft job calls getGbAgentWorkspaceSettingsFromSupabase
// first). See the incident: v0.18.77's proactive_draft_suppress_after_human_
// reply_minutes column shipped in code (#1529) but if its migration
// 20260706000000 wasn't applied, this SELECT 42703'd and autosend stopped.
const SETTINGS_SELECT_CORE =
	"workspace_id, enabled, mode_draft_reply_enabled, mode_draft_with_me_enabled, mode_human_review_preview_enabled, access_mode, proactive_draft_enabled, proactive_draft_delay_seconds, proactive_draft_label_filters, proactive_draft_trigger_mode, proactive_draft_trigger_keywords, proactive_draft_auto_send_first, proactive_draft_auto_send_max_depth";

// Recent additive columns. If a migration adding one of these lags the deploy,
// selectSettingsRow retries with SETTINGS_SELECT_CORE and rowToSettings fills
// each missing field from its normalizer default (undefined -> default).
const SETTINGS_SELECT_RECENT_COLUMNS = [
	"proactive_draft_auto_send_all_inbound",
	"proactive_draft_suppress_after_human_reply_minutes",
	"include_customer_travel_context",
	"proactive_draft_generation_timeout_seconds",
	"proactive_draft_generation_max_retries",
] as const;

const SETTINGS_SELECT = [
	SETTINGS_SELECT_CORE,
	...SETTINGS_SELECT_RECENT_COLUMNS,
].join(", ");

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

const normalizeProactiveLabelFilters = (value: unknown): readonly string[] => {
	if (!Array.isArray(value)) return [];
	return value
		.filter((v): v is string => typeof v === "string" && v.trim().length > 0)
		.map((v) => v.trim().toLowerCase());
};

// Flow-completion trigger + auto-send-first (BORD-818 follow-up)
const normalizeProactiveTriggerMode = (
	value: unknown,
): GbAgentProactiveTriggerMode =>
	GB_AGENT_PROACTIVE_TRIGGER_MODES.includes(
		value as GbAgentProactiveTriggerMode,
	)
		? (value as GbAgentProactiveTriggerMode)
		: "all_inbound";

// Flow-completion trigger + auto-send-first (BORD-818 follow-up): keywords are
// trimmed non-empty strings, stored lowercased for case-insensitive matching.
const normalizeProactiveTriggerKeywords = (
	value: unknown,
): readonly string[] => {
	if (!Array.isArray(value)) return [];
	return value
		.filter((v): v is string => typeof v === "string" && v.trim().length > 0)
		.map((v) => v.trim().toLowerCase());
};

/**
 * Pure trigger decision for the webhook adapter (BORD-818 follow-up:
 * flow-completion trigger + auto-send-first).
 *
 * • all_inbound mode → always fires. The reason is still CLASSIFIED: a
 *   WhatsApp Flow completion → "flow_completion", an exact keyword match →
 *   "keyword", everything else → "all_inbound". Classification matters
 *   because the worker's auto-send gate (b) only permits
 *   flow_completion/keyword/continuation reasons — before this change,
 *   switching a workspace from flow_completion mode to all_inbound (to get
 *   drafts on every inbound) silently KILLED auto-send entirely, because
 *   every job (including genuine Flow completions) was blanket-labelled
 *   "all_inbound" and hard-blocked at the gate. Observed in prod
 *   2026-07-07 18:03Z: last auto-send at 18:03, mode flipped via settings UI,
 *   zero auto-sends after. all_inbound is now a superset of flow_completion
 *   mode: same auto-send behavior, plus draft-only coverage of the rest.
 * • flow_completion mode → fires when the inbound is a WhatsApp Flow
 *   completion (payload.replyKind === "interactive_flow" → "flow_completion")
 *   or its trimmed lowercase body exactly matches a configured trigger
 *   keyword ("keyword").  Otherwise null = do not queue.
 */
export const resolveProactiveTriggerReason = (input: {
	readonly settings: Pick<
		GbAgentWorkspaceSettings,
		"proactiveDraftTriggerMode" | "proactiveDraftTriggerKeywords"
	>;
	readonly replyKind: string | null | undefined;
	readonly body: string | null | undefined;
}): ProactiveDraftTriggerReason | null => {
	if (input.settings.proactiveDraftTriggerMode !== "flow_completion") {
		// all_inbound: everything fires, but PRESERVE the specific classification
		// so the worker's auto-send gate (flow_completion/keyword/continuation
		// only) keeps working. See doc comment: blanket "all_inbound" labelling
		// here silently disabled auto-send when the mode was switched.
		if (input.replyKind === "interactive_flow") return "flow_completion";
		if (
			matchesProactiveTriggerKeyword(
				input.body,
				input.settings.proactiveDraftTriggerKeywords,
			)
		) {
			return "keyword";
		}
		return "all_inbound";
	}
	if (input.replyKind === "interactive_flow") return "flow_completion";
	if (
		matchesProactiveTriggerKeyword(
			input.body,
			input.settings.proactiveDraftTriggerKeywords,
		)
	) {
		return "keyword";
	}
	return null;
};

export const resolveProactiveContinuationTriggerReason = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly conversationId: string;
		readonly messageType: string | null | undefined;
		readonly replyKind: string | null | undefined;
		readonly settings: Pick<
			GbAgentWorkspaceSettings,
			| "proactiveDraftTriggerMode"
			| "proactiveDraftAutoSendFirst"
			| "proactiveDraftAutoSendMaxDepth"
		>;
	},
): Promise<ProactiveDraftTriggerReason | null> => {
	// Continuations are valid in BOTH trigger modes: flow_completion (this is
	// its original home) and all_inbound (where the initial classification is
	// "all_inbound" = draft-only, but a plain-text reply inside an existing
	// autonomous chain must still classify as "continuation" so the chain can
	// keep auto-sending up to the depth cap). Only disable when the workspace
	// hasn't opted into auto-send at all.
	if (
		input.settings.proactiveDraftTriggerMode !== "flow_completion" &&
		input.settings.proactiveDraftTriggerMode !== "all_inbound"
	)
		return null;
	if (input.settings.proactiveDraftAutoSendFirst !== true) return null;
	if (input.settings.proactiveDraftAutoSendMaxDepth <= 1) return null;
	// Continuation is intentionally plain-text only. Interactive replies,
	// buttons/lists, media placeholders, reactions, and Flow replies should not
	// extend an autonomous chain; Flow/keyword starters are handled by
	// resolveProactiveTriggerReason before this fallback is considered.
	if (input.messageType !== "text") return null;
	if (input.replyKind !== null && input.replyKind !== undefined) return null;

	// A continuation is allowed only inside an existing GB-Agent autonomous
	// chain: at least one prior autoSent draft exists after the last real human
	// operator outbound, and the chain has not reached the configured cap.
	// Automated journey acknowledgements have created_by NULL and deliberately do
	// not break the chain.
	// biome-ignore lint/suspicious/noExplicitAny: messages.created_by pending generated types refresh.
	const latestHumanOutbound = await (admin as any)
		.from("messages")
		.select("created_at")
		.eq("workspace_id", input.workspaceId)
		.eq("conversation_id", input.conversationId)
		.eq("direction", "outbound")
		.not("created_by", "is", null)
		.order("created_at", { ascending: false })
		.limit(1);
	if (latestHumanOutbound.error) {
		throw new Error(
			`resolve proactive continuation latest human outbound failed: ${latestHumanOutbound.error.message}`,
		);
	}
	const boundary = Array.isArray(latestHumanOutbound.data)
		? latestHumanOutbound.data[0]?.created_at
		: null;

	// Chain boundary: count only auto-sends from the latest Flow/keyword starter,
	// not ancient auto-send history. This preserves the trigger-scoped re-engage
	// behavior from v0.18.69 while still bounding each autonomous chain.
	// biome-ignore lint/suspicious/noExplicitAny: metadata JSONB not in generated types.
	let starterQuery = (admin as any)
		.from("message_drafts")
		.select("id, proposed_at, metadata")
		.eq("workspace_id", input.workspaceId)
		.eq("conversation_id", input.conversationId)
		.eq("metadata->>autoSent", "true")
		.order("proposed_at", { ascending: false })
		.limit(10);
	if (typeof boundary === "string") {
		starterQuery = starterQuery.gte("proposed_at", boundary);
	}
	const starter = await starterQuery;
	if (starter.error) {
		throw new Error(
			`resolve proactive continuation starter lookup failed: ${starter.error.message}`,
		);
	}
	const starterRow = Array.isArray(starter.data)
		? starter.data.find((row: Record<string, unknown>) => {
				const metadata =
					typeof row.metadata === "object" && row.metadata !== null
						? (row.metadata as Record<string, unknown>)
						: {};
				const reason = metadata.autoSendReason;
				return reason === "flow_completion" || reason === "keyword";
			})
		: null;
	const starterProposedAt =
		typeof starterRow?.proposed_at === "string" ? starterRow.proposed_at : null;
	if (!starterProposedAt) return null;

	// biome-ignore lint/suspicious/noExplicitAny: metadata JSONB not in generated types.
	const autoSent = await (admin as any)
		.from("message_drafts")
		.select("id")
		.eq("workspace_id", input.workspaceId)
		.eq("conversation_id", input.conversationId)
		.eq("metadata->>autoSent", "true")
		.gte("proposed_at", starterProposedAt)
		.order("proposed_at", { ascending: true })
		.limit(input.settings.proactiveDraftAutoSendMaxDepth);
	if (autoSent.error) {
		throw new Error(
			`resolve proactive continuation autoSent lookup failed: ${autoSent.error.message}`,
		);
	}
	const autoSentCount = Array.isArray(autoSent.data) ? autoSent.data.length : 0;
	if (
		autoSentCount === 0 ||
		autoSentCount >= input.settings.proactiveDraftAutoSendMaxDepth
	) {
		return null;
	}

	// ── Soft-end barrier (PR B) ───────────────────────────────────────────────
	// Depth alone is not enough: if the LAST connector outcome in this chain was
	// a `no_reply` (the responder decided the exchange is closed), extending the
	// chain would talk past a customer who just said they're done. Refuse the
	// continuation upgrade so this inbound falls back to the mode's default
	// (draft-only in all_inbound, nothing in flow_completion).
	//
	// Deliberately NARROW:
	//   • scoped to workspace + conversation + THIS chain (started_at >= starter);
	//   • connector-owned runs only (`trigger_source = 'connector:%'`), so
	//     Draft-with-me operator-assist rows can never end a chain;
	//   • does NOT set robot_paused_until and does NOT permanently suppress the
	//     conversation — a later Flow/keyword starter opens a brand-new chain;
	//   • bounded: one indexed row, three columns.
	//
	// Reads both the persisted `route` (already `no_reply` today) and the typed
	// `metadata.softEnd.stopAutonomousContinuation` flag written by
	// connector-draft-runs, so an explicit GBCA
	// `stopAutonomousContinuation: true` on any status is honoured too.
	// biome-ignore lint/suspicious/noExplicitAny: responder_runs metadata JSONB not in generated types.
	const latestConnectorOutcome = await (admin as any)
		.from("responder_runs")
		.select("id, route, metadata")
		.eq("workspace_id", input.workspaceId)
		.eq("conversation_id", input.conversationId)
		.eq("run_status", "completed")
		.like("trigger_source", "connector:%")
		.gte("started_at", starterProposedAt)
		.order("started_at", { ascending: false })
		.limit(1);
	if (latestConnectorOutcome.error) {
		// Fail CLOSED for autonomous send: if we cannot confirm the chain is still
		// open, do not upgrade to a continuation (which is auto-send eligible).
		// The inbound still gets the mode's default handling.
		console.warn(
			`[resolveProactiveContinuationTriggerReason] soft-end barrier lookup failed for conversation ${input.conversationId}; refusing continuation: ${latestConnectorOutcome.error.message}`,
		);
		return null;
	}
	const latestRow = Array.isArray(latestConnectorOutcome.data)
		? (latestConnectorOutcome.data[0] as Record<string, unknown> | undefined)
		: undefined;
	if (latestRow) {
		if (latestRow.route === "no_reply") return null;
		const metadata =
			typeof latestRow.metadata === "object" && latestRow.metadata !== null
				? (latestRow.metadata as Record<string, unknown>)
				: {};
		const softEnd =
			typeof metadata.softEnd === "object" && metadata.softEnd !== null
				? (metadata.softEnd as Record<string, unknown>)
				: {};
		if (softEnd.stopAutonomousContinuation === true) return null;
	}

	return "continuation";
};

const normalizeProactiveDraftDelaySeconds = (value: unknown): number => {
	const n = typeof value === "number" ? value : 10;
	return Math.max(0, Math.min(300, Math.round(n)));
};

const normalizeProactiveAutoSendMaxDepth = (value: unknown): number => {
	const n = typeof value === "number" ? value : 1;
	return Math.max(1, Math.min(25, Math.round(n)));
};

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
		proactiveDraftEnabled: row.proactive_draft_enabled === true,
		proactiveDraftDelaySeconds: normalizeProactiveDraftDelaySeconds(
			row.proactive_draft_delay_seconds,
		),
		proactiveDraftLabelFilters: normalizeProactiveLabelFilters(
			row.proactive_draft_label_filters,
		),
		proactiveDraftTriggerMode: normalizeProactiveTriggerMode(
			row.proactive_draft_trigger_mode,
		),
		proactiveDraftTriggerKeywords: normalizeProactiveTriggerKeywords(
			row.proactive_draft_trigger_keywords,
		),
		proactiveDraftAutoSendFirst: row.proactive_draft_auto_send_first === true,
		proactiveDraftAutoSendAllInbound:
			row.proactive_draft_auto_send_all_inbound === true,
		proactiveDraftAutoSendMaxDepth: normalizeProactiveAutoSendMaxDepth(
			row.proactive_draft_auto_send_max_depth,
		),
		proactiveDraftSuppressAfterHumanReplyMinutes:
			normalizeProactiveDraftSuppressAfterHumanReplyMinutes(
				row.proactive_draft_suppress_after_human_reply_minutes,
			),
		includeCustomerTravelContext: row.include_customer_travel_context === true,
		proactiveDraftGenerationTimeoutSeconds:
			normalizeProactiveDraftGenerationTimeoutSeconds(
				row.proactive_draft_generation_timeout_seconds,
			),
		proactiveDraftGenerationMaxRetries:
			normalizeProactiveDraftGenerationMaxRetries(
				row.proactive_draft_generation_max_retries,
			),
	};
};

// Detects a PostgREST/Postgres "column does not exist" error, i.e. a recent
// additive column is selected by code before its migration was applied to prod.
// Mirrors the deploy-before-migrate resilience pattern used in user-settings.ts
// and contact-context-rows.ts. Scoped to our known recent columns so a genuine
// query bug on an unrelated column still surfaces as a hard error.
const isMissingSettingsColumnError = (
	error: SupabaseErrorLike | { readonly code?: string } | null,
): boolean => {
	if (!error) return false;
	const message = (error as { message?: string }).message ?? "";
	const mentionsRecentColumn = SETTINGS_SELECT_RECENT_COLUMNS.some((col) =>
		message.includes(col),
	);
	const looksLikeMissingColumn = /(column|schema cache|does not exist)/i.test(
		message,
	);
	const code = (error as { code?: string }).code;
	const codeMatches =
		code === undefined ||
		code === "42703" ||
		code === "PGRST204" ||
		code === "PGRST205" ||
		code === "400";
	return (
		looksLikeMissingColumn && codeMatches && (mentionsRecentColumn || !message)
	);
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
		// Deploy-before-migrate resilience: if a recent additive column isn't in
		// prod yet, DON'T take down the whole GB-Agent worker path. Retry with the
		// long-stable core columns; rowToSettings fills the missing fields from
		// their normalizer defaults. Any other error is still fatal.
		if (isMissingSettingsColumnError(result.error)) {
			console.warn(
				"[gb-agent-settings] settings SELECT hit a missing additive column — " +
					"retrying with core columns; a migration likely lags this deploy",
				{ workspaceId, error: result.error.message },
			);
			// biome-ignore lint/suspicious/noExplicitAny: generated Database types may lag this additive migration.
			const coreResult = await (admin as any)
				.from("gb_agent_workspace_settings")
				.select(SETTINGS_SELECT_CORE)
				.eq("workspace_id", workspaceId)
				.maybeSingle();
			if (coreResult.error) {
				throw new Error(
					`get gb-agent workspace settings failed (core fallback): ${coreResult.error.message}`,
				);
			}
			return coreResult.data as GbAgentWorkspaceSettingsRow | null;
		}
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
		proactive_draft_enabled:
			input.proactiveDraftEnabled ?? current.proactiveDraftEnabled,
		proactive_draft_delay_seconds: normalizeProactiveDraftDelaySeconds(
			input.proactiveDraftDelaySeconds ?? current.proactiveDraftDelaySeconds,
		),
		proactive_draft_label_filters: normalizeProactiveLabelFilters(
			input.proactiveDraftLabelFilters ?? current.proactiveDraftLabelFilters,
		),
		proactive_draft_trigger_mode: normalizeProactiveTriggerMode(
			input.proactiveDraftTriggerMode ?? current.proactiveDraftTriggerMode,
		),
		proactive_draft_trigger_keywords: normalizeProactiveTriggerKeywords(
			input.proactiveDraftTriggerKeywords ??
				current.proactiveDraftTriggerKeywords,
		),
		proactive_draft_auto_send_first:
			input.proactiveDraftAutoSendFirst ?? current.proactiveDraftAutoSendFirst,
		proactive_draft_auto_send_all_inbound:
			input.proactiveDraftAutoSendAllInbound ??
			current.proactiveDraftAutoSendAllInbound,
		proactive_draft_auto_send_max_depth: normalizeProactiveAutoSendMaxDepth(
			input.proactiveDraftAutoSendMaxDepth ??
				current.proactiveDraftAutoSendMaxDepth,
		),
		proactive_draft_suppress_after_human_reply_minutes:
			normalizeProactiveDraftSuppressAfterHumanReplyMinutes(
				input.proactiveDraftSuppressAfterHumanReplyMinutes ??
					current.proactiveDraftSuppressAfterHumanReplyMinutes,
			),
		include_customer_travel_context:
			input.includeCustomerTravelContext ??
			current.includeCustomerTravelContext,
		proactive_draft_generation_timeout_seconds:
			normalizeProactiveDraftGenerationTimeoutSeconds(
				input.proactiveDraftGenerationTimeoutSeconds ??
					current.proactiveDraftGenerationTimeoutSeconds,
			),
		proactive_draft_generation_max_retries:
			normalizeProactiveDraftGenerationMaxRetries(
				input.proactiveDraftGenerationMaxRetries ??
					current.proactiveDraftGenerationMaxRetries,
			),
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

// ─── Proactive auto-send-first accept (flow-completion trigger) ─────────────
//
// Small dedicated accept path for the worker's auto-send-first behavior.
// Reuses the SAME atomic accept RPC as the operator path
// (accept_message_draft_for_dispatch: transitions the pending draft, inserts
// the outbound message, enqueues message.dispatch idempotently) but with
// p_user_id = NULL — there is no human operator in the loop. The RPC's
// workspace-membership guard applies only to non-NULL callers as of
// supabase/migrations/20260702000001_gb_agent_auto_send_accept.sql; execute
// is service_role-only, so a NULL caller is by definition the trusted worker.
//
// Lives here (not campaign-responder-drafts.ts) because auto-send-first is a
// GB-Agent workspace-settings feature and this file owns its worker-facing
// adapter surface.

export type ProactiveAutoSendAcceptResult = {
	readonly accepted: boolean;
	readonly messageId: string | null;
	/** RPC action, or "send_blocked:<reason>" when the DB refused the send. */
	readonly reason: string;
};

export const acceptProactiveDraftForAutoSendInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly conversationId: string;
		readonly draftId: string;
		readonly authorLabel?: string;
		/** Merged into draft metadata as autoSendReason on success. */
		readonly autoSendReason: ProactiveDraftTriggerReason;
	},
): Promise<ProactiveAutoSendAcceptResult> => {
	// biome-ignore lint/suspicious/noExplicitAny: RPC pending generated Supabase types refresh
	const rpcResult = await (admin as any).rpc(
		"accept_message_draft_for_dispatch",
		{
			p_workspace_id: input.workspaceId,
			p_conversation_id: input.conversationId,
			p_draft_id: input.draftId,
			// System accept: NO operator. accepted_by / created_by /
			// actor_user_id are nullable; the RPC audits actor_type='agent'.
			p_user_id: null,
			p_author_label: input.authorLabel ?? "GB Agent",
		},
	);
	if (rpcResult.error) {
		throw new Error(
			`proactive auto-send accept rpc: ${rpcResult.error.message}`,
		);
	}
	const row = (rpcResult.data ?? null) as Record<string, unknown> | null;
	const action = typeof row?.action === "string" ? row.action : "unknown";
	if (action !== "accepted") {
		const blockedReason =
			typeof row?.reason === "string" ? `:${row.reason}` : "";
		return {
			accepted: false,
			messageId: null,
			reason: `${action}${blockedReason}`,
		};
	}
	const messageId = typeof row?.message_id === "string" ? row.message_id : null;
	// BORD-1091: the RPC enqueued message.dispatch in its transaction; ring it now.
	if (isOutboxDoorbellEnabled()) {
		await ringAcceptedDraftDispatchDoorbell(row, input.workspaceId);
	}

	// Merge the autoSent marker into the draft metadata. Re-read AFTER the RPC
	// so the accepted* keys the RPC just merged are preserved. Best-effort: the
	// durable "only once per conversation" backstop is the accepted-status row
	// itself (the worker's first-send gate also skips when ANY accepted draft
	// exists), so a lost marker can never cause a second auto-send.
	try {
		// biome-ignore lint/suspicious/noExplicitAny: metadata jsonb not in generated types
		const read = await (admin as any)
			.from("message_drafts")
			.select("metadata")
			.eq("id", input.draftId)
			.eq("workspace_id", input.workspaceId)
			.maybeSingle();
		const current =
			read?.data?.metadata && typeof read.data.metadata === "object"
				? (read.data.metadata as Record<string, unknown>)
				: {};
		// biome-ignore lint/suspicious/noExplicitAny: metadata jsonb not in generated types
		await (admin as any)
			.from("message_drafts")
			.update({
				metadata: {
					...current,
					autoSent: true,
					autoSendReason: input.autoSendReason,
				},
			})
			.eq("id", input.draftId)
			.eq("workspace_id", input.workspaceId);
	} catch {
		// Marker write is best-effort — see comment above.
	}

	return { accepted: true, messageId, reason: "accepted" };
};

// ─── Proactive draft trigger ────────────────────────────────────────────────
//
// Called from the webhook adapter after a new inbound message is persisted.
// Returns the outbox job id when a job was queued, null when the workspace has
// proactive draft disabled or the label filter does not match.
//
// Design: enqueues a LEAN "connector.proactive_draft" job carrying only the
// workspace/conversation/message IDs.  The worker's proactive-draft runtime
// then loads the full conversation, resolves the endpoint from workspace
// metadata, builds the GBCA payload, and dispatches the connector.draft_run.
// This keeps packages/database free of app-layer concerns (buildPayload,
// GB_AGENT_CONNECTOR_ID, getConfiguredGbAgentIntegration).
//
// Label-filter logic:
//   • If settings.proactiveDraftLabelFilters is empty → match all convs.
//   • Otherwise: load conversation_label_links for the conv, resolve names,
//     and require at least one overlap with the configured filter list.
//
// Deduplication:
//   • dedupeKey = `gb-agent-proactive:${conversationId}:${inboundMessageId}`
//     so replaying the same inbound message cannot double-queue.
//   • When a follow-up arrives while a job is still pending, the caller
//     cancels the old job and queues a new one via replaceProactiveDraftInSupabase.
//
// PROACTIVE_DRAFT_JOB_TYPE lives in @repo/domain (BORD-854).

const PROACTIVE_DRAFT_PRIORITY = 55; // slightly lower than manual (50) — background
// BORD-922: max attempts is now per-workspace, driven by
// settings.proactiveDraftGenerationMaxRetries (default 3). The constant
// below is the absolute lower-bound floor used to defend against a misconfigured
// 0 + untrusted caller combo: the outbox will always allow at least one attempt
// before dead-lettering, so a misconfigured workspace can never silently drop
// every inbound-driven generation.
const PROACTIVE_DRAFT_MIN_ATTEMPTS = 1;

export const queueProactiveDraftInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly conversationId: string;
		readonly inboundMessageId: string;
		readonly settings: GbAgentWorkspaceSettings;
		/**
		 * Why the draft was triggered (flow-completion trigger + auto-send-first).
		 * Optional for backward compat — in-flight jobs queued before this
		 * feature carried none; consumers default to "all_inbound".
		 * The dedupe_key format is unchanged.
		 */
		readonly triggerReason?: ProactiveDraftTriggerReason;
	},
): Promise<{ readonly jobId: string } | null> => {
	if (!input.settings.proactiveDraftEnabled) return null;

	// Label-filter check
	const filters = input.settings.proactiveDraftLabelFilters;
	if (filters.length > 0) {
		// biome-ignore lint/suspicious/noExplicitAny: conversation_label_links not in generated types
		const linksResult = await (admin as any)
			.from("conversation_label_links")
			// conversation_label_links has TWO foreign keys into conversation_labels
			// (the plain label_id -> id FK, plus a compound
			// (workspace_id, label_id) -> (workspace_id, id) FK added for
			// workspace-scoped integrity). PostgREST can't infer which one to
			// embed through and throws "more than one relationship was found"
			// without an explicit hint — disambiguate with the simple FK's
			// constraint name (see supabase/migrations for
			// conversation_label_links_label_id_fkey).
			.select(
				"conversation_labels!conversation_label_links_label_id_fkey(name)",
			)
			.eq("conversation_id", input.conversationId);
		if (linksResult.error) {
			throw new Error(
				`proactive draft label check failed: ${linksResult.error.message}`,
			);
		}
		const attached: string[] = (
			(linksResult.data ?? []) as Array<{
				conversation_labels: { name: string } | null;
			}>
		)
			.map((r) => r.conversation_labels?.name ?? "")
			.filter((n) => n.length > 0)
			.map((n) => n.toLowerCase());

		const hasMatch = filters.some((f) => attached.includes(f));
		if (!hasMatch) return null;
	}

	const delayMs = input.settings.proactiveDraftDelaySeconds * 1000;
	const scheduledAt = new Date(Date.now() + delayMs).toISOString();
	const dedupeKey = `gb-agent-proactive:${input.conversationId}:${input.inboundMessageId}`;
	// BORD-922: outbox's max_attempts counts the initial attempt + retries
	// (so 0 = "try once, dead-letter on any error"; 3 = "initial + 3 retries").
	// Clamp to >=1 to guarantee at least one wall-clock attempt — a misconfigured
	// 0 must never silently drop every inbound-driven generation.
	const maxAttempts = Math.max(
		PROACTIVE_DRAFT_MIN_ATTEMPTS,
		Math.round(input.settings.proactiveDraftGenerationMaxRetries) + 1,
	);

	const doorbell = isOutboxDoorbellEnabled();
	// biome-ignore lint/suspicious/noExplicitAny: outbox_jobs generated types lag migration
	const insertResult = await (admin as any)
		.from("outbox_jobs")
		.upsert(
			{
				workspace_id: input.workspaceId,
				job_type: PROACTIVE_DRAFT_JOB_TYPE,
				status: "pending",
				priority: PROACTIVE_DRAFT_PRIORITY,
				scheduled_at: scheduledAt,
				attempt_count: 0,
				max_attempts: maxAttempts,
				dedupe_key: dedupeKey,
				payload: {
					conversationId: input.conversationId,
					inboundMessageId: input.inboundMessageId,
					triggerReason: input.triggerReason ?? "all_inbound",
					// BORD-922: forward the per-workspace generation timeout so the
					// worker can read it from the outbox job payload without
					// round-tripping to the settings table for each retry.
					generationTimeoutSeconds:
						input.settings.proactiveDraftGenerationTimeoutSeconds,
				},
			},
			{ onConflict: "workspace_id,dedupe_key", ignoreDuplicates: true },
		)
		// BORD-1091: the doorbell needs the row; flag-off request unchanged.
		.select(doorbell ? OUTBOX_DOORBELL_JOB_COLUMNS : "id")
		.single();

	if (insertResult.error) {
		// ignoreDuplicates means no data on conflict — treat as "already queued"
		if (
			insertResult.error.message?.includes("duplicate") ||
			insertResult.error.message?.includes("No rows") ||
			insertResult.error.message?.includes("multiple")
		) {
			return null;
		}
		throw new Error(
			`queue proactive draft failed: ${insertResult.error.message}`,
		);
	}

	if (doorbell) await ringOutboxDoorbellsForRows(insertResult.data);
	return { jobId: insertResult.data?.id ?? "" };
};

/**
 * When a follow-up inbound message arrives while a prior proactive draft is
 * still pending, cancel the stale job and queue a new one for the latest message.
 *
 * The cancellation step marks the prior pending job as 'cancelled' (idempotent;
 * noop if it already started running or completed).  Then we call
 * queueProactiveDraftInSupabase for the new message.
 */
export const replaceProactiveDraftInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly conversationId: string;
		/** The NEW inbound message we are pre-generating for. */
		readonly inboundMessageId: string;
		/** The PREVIOUS inbound message whose pending job we want to supersede. */
		readonly supersededMessageId: string;
		readonly settings: GbAgentWorkspaceSettings;
		/** See queueProactiveDraftInSupabase — forwarded into the new job payload. */
		readonly triggerReason?: ProactiveDraftTriggerReason;
	},
): Promise<{
	readonly jobId: string;
	readonly supersededCount: number;
} | null> => {
	const newDedupeKey = `gb-agent-proactive:${input.conversationId}:${input.inboundMessageId}`;

	// Cancel ALL pending proactive jobs for this conversation (idempotent).
	// Under rapid parallel webhooks more than one pending job can exist for
	// the same conversation (different message IDs); cancelling by the
	// conversation prefix instead of a single superseded key heals any stray
	// rows the race left behind. The new job's own dedupe key is excluded so
	// a replayed webhook can't cancel the job it is about to (re-)queue.
	// biome-ignore lint/suspicious/noExplicitAny: outbox_jobs generated types lag migration
	const cancelResult = await (admin as any)
		.from("outbox_jobs")
		.update({ status: "cancelled" })
		.eq("workspace_id", input.workspaceId)
		.eq("job_type", PROACTIVE_DRAFT_JOB_TYPE)
		.like("dedupe_key", `gb-agent-proactive:${input.conversationId}:%`)
		.neq("dedupe_key", newDedupeKey)
		.eq("status", "pending");

	const supersededCount: number = cancelResult.count ?? 0;

	const queued = await queueProactiveDraftInSupabase(admin, {
		workspaceId: input.workspaceId,
		conversationId: input.conversationId,
		inboundMessageId: input.inboundMessageId,
		settings: input.settings,
		triggerReason: input.triggerReason,
	});

	if (!queued) return null;
	return { jobId: queued.jobId, supersededCount };
};

// ─── Split-brain guard: human-reply cancellation + suppression ──────────────
//
// When a HUMAN operator sends an outbound reply we must stop the auto-responder
// from firing a second reply right behind them. This has two parts:
//
//   1. cancelPendingProactiveDraftsInSupabase — called from the outbound send
//      path (sendOutboundMessage) whenever created_by is set (a real operator,
//      not a NULL system/auto-send). It marks every still-pending proactive
//      job for the conversation 'cancelled' so a queued-but-not-yet-run draft
//      never fires. Idempotent; noop when nothing is pending.
//
//   2. hasRecentHumanReplyInSupabase — a worker/gate helper that returns true
//      when a human outbound (direction='outbound', created_by IS NOT NULL)
//      exists within the last `windowMinutes`. The proactive worker consults
//      this BEFORE generating so a draft the operator's send raced past (or one
//      queued just before they typed) is skipped for the suppression window.
//
// Both are best-effort on the send path (must never fail the operator's send)
// and authoritative on the worker path (a suppressed draft is simply skipped).

export const cancelPendingProactiveDraftsInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly conversationId: string;
	},
): Promise<{ readonly cancelledCount: number }> => {
	// biome-ignore lint/suspicious/noExplicitAny: outbox_jobs generated types lag migration
	const result = await (admin as any)
		.from("outbox_jobs")
		.update({ status: "cancelled" })
		.eq("workspace_id", input.workspaceId)
		.eq("job_type", PROACTIVE_DRAFT_JOB_TYPE)
		.like("dedupe_key", `gb-agent-proactive:${input.conversationId}:%`)
		.eq("status", "pending");
	if (result.error) {
		throw new Error(
			`cancel pending proactive drafts failed: ${result.error.message}`,
		);
	}
	return { cancelledCount: result.count ?? 0 };
};

// ─── At-most-one-live-draft invariant: expire stale/superseded drafts ───────
//
// The inbox tints a conversation "amber" whenever it has a `message_drafts`
// row with status='pending'. Two lifecycle gaps used to leave those rows
// pending forever (a huge pile-up on prod):
//
//   1. A HUMAN operator replies but the staged AI draft is never touched →
//      the chat stays amber even though the human already handled it.
//   2. The connector finalizer inserts a fresh pending draft per inbound
//      without retiring the prior pending one(s) → 10-20 stacked drafts.
//
// The invariant is "at most one live AI draft per conversation, and none once
// a human has replied". `expirePendingConversationDraftsInSupabase` enforces
// it by flipping every still-pending draft for the conversation to 'expired'
// (a value already allowed by the status CHECK constraint). Because the amber
// tint keys purely off status='pending', flipping to 'expired' clears the
// amber with zero UI change.
//
// Auditability is preserved: we merge (never clobber) a marker into each row's
// jsonb metadata recording WHY it was expired (`expiredReason`) and WHEN
// (`expiredAt`), so the escalation/history survives. Supabase can't merge jsonb
// in a single `.update()`, so we SELECT the pending rows' id+metadata first and
// then update each row with its own merged metadata.
export const expirePendingConversationDraftsInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly conversationId: string;
		/** Recorded into metadata.expiredReason (e.g. 'human_reply_takeover'). */
		readonly reason: string;
		/**
		 * When set, this draft id is left untouched (e.g. the newly-inserted
		 * draft that is superseding the older ones).
		 */
		readonly exceptDraftId?: string;
	},
): Promise<{ readonly expiredCount: number }> => {
	// biome-ignore lint/suspicious/noExplicitAny: message_drafts extended columns lag generated types
	let selectQuery = (admin as any)
		.from("message_drafts")
		.select("id, metadata")
		.eq("workspace_id", input.workspaceId)
		.eq("conversation_id", input.conversationId)
		.eq("status", "pending");
	if (input.exceptDraftId) {
		selectQuery = selectQuery.neq("id", input.exceptDraftId);
	}
	const selectResult = await selectQuery;
	if (selectResult.error) {
		throw new Error(
			`expire pending conversation drafts (select) failed: ${selectResult.error.message}`,
		);
	}
	const pending: ReadonlyArray<{
		id: string;
		metadata: Record<string, unknown> | null;
	}> = Array.isArray(selectResult.data) ? selectResult.data : [];
	if (pending.length === 0) return { expiredCount: 0 };

	const expiredAt = new Date().toISOString();
	let expiredCount = 0;
	for (const draft of pending) {
		const mergedMetadata = {
			...(draft.metadata && typeof draft.metadata === "object"
				? draft.metadata
				: {}),
			expiredReason: input.reason,
			expiredAt,
		};
		// biome-ignore lint/suspicious/noExplicitAny: message_drafts extended columns lag generated types
		const updateResult = await (admin as any)
			.from("message_drafts")
			.update({ status: "expired", metadata: mergedMetadata })
			.eq("id", draft.id)
			.eq("status", "pending");
		if (updateResult.error) {
			throw new Error(
				`expire pending conversation drafts (update ${draft.id}) failed: ${updateResult.error.message}`,
			);
		}
		expiredCount += 1;
	}
	if (expiredCount > 0)
		void scheduleRealtimeFlushForWorkspace(input.workspaceId);
	return { expiredCount };
};

export const hasRecentHumanReplyInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly conversationId: string;
		/** Suppression window in minutes. <= 0 disables the time gate (returns false). */
		readonly windowMinutes: number;
		/**
		 * Optional cutoff for "now" (ISO). Injectable for deterministic tests;
		 * defaults to the current time.
		 */
		readonly nowIso?: string;
	},
): Promise<boolean> => {
	if (!Number.isFinite(input.windowMinutes) || input.windowMinutes <= 0) {
		return false;
	}
	const now = input.nowIso ? new Date(input.nowIso) : new Date();
	const cutoff = new Date(
		now.getTime() - input.windowMinutes * 60_000,
	).toISOString();
	// A human reply is an outbound message with a non-null created_by (an
	// operator/user id). Campaign/template sends carry created_by NULL and must
	// NOT trigger suppression.
	// biome-ignore lint/suspicious/noExplicitAny: messages.created_by not in generated types
	const result = await (admin as any)
		.from("messages")
		.select("id")
		.eq("workspace_id", input.workspaceId)
		.eq("conversation_id", input.conversationId)
		.eq("direction", "outbound")
		.not("created_by", "is", null)
		.gte("created_at", cutoff)
		.limit(1);
	if (result.error) {
		throw new Error(`check recent human reply failed: ${result.error.message}`);
	}
	const rows = Array.isArray(result.data) ? result.data : [];
	return rows.length > 0;
};
