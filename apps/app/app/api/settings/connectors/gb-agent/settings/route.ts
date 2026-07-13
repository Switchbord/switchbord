import {
	getGbAgentWorkspaceSettings,
	getSettingsOverview,
	updateGbAgentWorkspaceSettings,
} from "@repo/database";
import type { WorkspaceMemberRole } from "@repo/domain";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireDeveloperConfigAccess } from "@/lib/settings-auth";

export const runtime = "nodejs";

const MAX_ALLOWED_USER_IDS = 200;
const MAX_LABEL_FILTER_COUNT = 20;
const MAX_LABEL_FILTER_LENGTH = 100;
const MAX_TRIGGER_KEYWORD_COUNT = 20;
const MAX_TRIGGER_KEYWORD_LENGTH = 64;
const MIN_PROACTIVE_DELAY_SECONDS = 0;
const MAX_PROACTIVE_DELAY_SECONDS = 300;
const MIN_AUTO_SEND_MAX_DEPTH = 1;
const MAX_AUTO_SEND_MAX_DEPTH = 25;
const MIN_SUPPRESS_AFTER_HUMAN_REPLY_MINUTES = 0;
const MAX_SUPPRESS_AFTER_HUMAN_REPLY_MINUTES = 1440;
// BORD-922: per-call hard ceiling for the GBCA connector call. Mirrors
// PROACTIVE_DRAFT_GENERATION_TIMEOUT_{MIN,MAX}_SECONDS in @repo/domain;
// hard-coding the bounds here keeps the API layer's zod schema the
// authoritative shape validation (the domain normalizer is the same
// clamp).
const MIN_GENERATION_TIMEOUT_SECONDS = 30;
const MAX_GENERATION_TIMEOUT_SECONDS = 600;
const MIN_GENERATION_MAX_RETRIES = 0;
const MAX_GENERATION_MAX_RETRIES = 6;
const ACCESS_MODES = ["all_members", "allowlist"] as const;
const PROACTIVE_TRIGGER_MODES = ["all_inbound", "flow_completion"] as const;

const userIdSchema = z.string().trim().min(1).max(128);
const labelFilterSchema = z
	.string()
	.trim()
	.min(1)
	.max(MAX_LABEL_FILTER_LENGTH)
	.transform((s) => s.toLowerCase());
const triggerKeywordSchema = z
	.string()
	.trim()
	.min(1)
	.max(MAX_TRIGGER_KEYWORD_LENGTH);

const settingsPatchSchema = z
	.object({
		enabled: z.boolean(),
		draftReplyEnabled: z.boolean(),
		draftWithMeEnabled: z.boolean(),
		humanReviewPreviewEnabled: z.boolean(),
		accessMode: z.enum(ACCESS_MODES),
		allowedUserIds: z.array(userIdSchema).max(MAX_ALLOWED_USER_IDS),
		proactiveDraftEnabled: z.boolean().optional().default(false),
		proactiveDraftDelaySeconds: z
			.number()
			.int()
			.min(MIN_PROACTIVE_DELAY_SECONDS)
			.max(MAX_PROACTIVE_DELAY_SECONDS)
			.optional()
			.default(10),
		proactiveDraftLabelFilters: z
			.array(labelFilterSchema)
			.max(MAX_LABEL_FILTER_COUNT)
			.optional()
			.default([]),
		proactiveDraftTriggerMode: z.enum(PROACTIVE_TRIGGER_MODES).optional(),
		proactiveDraftTriggerKeywords: z
			.array(triggerKeywordSchema)
			.max(MAX_TRIGGER_KEYWORD_COUNT)
			.optional(),
		proactiveDraftAutoSendFirst: z.boolean().optional(),
		proactiveDraftAutoSendAllInbound: z.boolean().optional(),
		proactiveDraftAutoSendMaxDepth: z
			.number()
			.int()
			.min(MIN_AUTO_SEND_MAX_DEPTH)
			.max(MAX_AUTO_SEND_MAX_DEPTH)
			.optional()
			.default(1),
		proactiveDraftSuppressAfterHumanReplyMinutes: z
			.number()
			.int()
			.min(MIN_SUPPRESS_AFTER_HUMAN_REPLY_MINUTES)
			.max(MAX_SUPPRESS_AFTER_HUMAN_REPLY_MINUTES)
			.optional()
			.default(10),
		proactiveDraftGenerationTimeoutSeconds: z
			.number()
			.int()
			.min(MIN_GENERATION_TIMEOUT_SECONDS)
			.max(MAX_GENERATION_TIMEOUT_SECONDS)
			.optional()
			.default(300),
		proactiveDraftGenerationMaxRetries: z
			.number()
			.int()
			.min(MIN_GENERATION_MAX_RETRIES)
			.max(MAX_GENERATION_MAX_RETRIES)
			.optional()
			.default(3),
		includeCustomerTravelContext: z.boolean().optional().default(false),
	})
	.strict();

type SafeGbAgentSettings = {
	readonly enabled: boolean;
	readonly draftReplyEnabled: boolean;
	readonly draftWithMeEnabled: boolean;
	readonly humanReviewPreviewEnabled: boolean;
	readonly accessMode: (typeof ACCESS_MODES)[number];
	readonly allowedUserIds: readonly string[];
	readonly proactiveDraftEnabled: boolean;
	readonly proactiveDraftDelaySeconds: number;
	readonly proactiveDraftLabelFilters: readonly string[];
	readonly proactiveDraftTriggerMode: (typeof PROACTIVE_TRIGGER_MODES)[number];
	readonly proactiveDraftTriggerKeywords: readonly string[];
	readonly proactiveDraftAutoSendFirst: boolean;
	readonly proactiveDraftAutoSendAllInbound: boolean;
	readonly proactiveDraftAutoSendMaxDepth: number;
	readonly proactiveDraftSuppressAfterHumanReplyMinutes: number;
	readonly proactiveDraftGenerationTimeoutSeconds: number;
	readonly proactiveDraftGenerationMaxRetries: number;
	readonly includeCustomerTravelContext: boolean;
};

type EligibleGbAgentMember = {
	readonly userId: string;
	readonly email: string;
	readonly displayName: string;
	readonly role: WorkspaceMemberRole;
};

type SettingsOverviewWithMembers = {
	readonly access?: {
		readonly members?: readonly EligibleGbAgentMember[];
	};
};

const toSafeSettings = (
	settings: SafeGbAgentSettings,
): SafeGbAgentSettings => ({
	enabled: settings.enabled,
	draftReplyEnabled: settings.draftReplyEnabled,
	draftWithMeEnabled: settings.draftWithMeEnabled,
	humanReviewPreviewEnabled: settings.humanReviewPreviewEnabled,
	accessMode: settings.accessMode,
	allowedUserIds: settings.allowedUserIds,
	proactiveDraftEnabled: settings.proactiveDraftEnabled,
	proactiveDraftDelaySeconds: settings.proactiveDraftDelaySeconds,
	proactiveDraftLabelFilters: settings.proactiveDraftLabelFilters,
	proactiveDraftTriggerMode: settings.proactiveDraftTriggerMode,
	proactiveDraftTriggerKeywords: settings.proactiveDraftTriggerKeywords,
	proactiveDraftAutoSendFirst: settings.proactiveDraftAutoSendFirst,
	proactiveDraftAutoSendAllInbound: settings.proactiveDraftAutoSendAllInbound,
	proactiveDraftAutoSendMaxDepth: settings.proactiveDraftAutoSendMaxDepth,
	proactiveDraftSuppressAfterHumanReplyMinutes:
		settings.proactiveDraftSuppressAfterHumanReplyMinutes,
	proactiveDraftGenerationTimeoutSeconds:
		settings.proactiveDraftGenerationTimeoutSeconds,
	proactiveDraftGenerationMaxRetries:
		settings.proactiveDraftGenerationMaxRetries,
	includeCustomerTravelContext: settings.includeCustomerTravelContext,
});

const toEligibleMembers = (
	overview: SettingsOverviewWithMembers,
): readonly EligibleGbAgentMember[] =>
	[...(overview.access?.members ?? [])]
		.map((member) => ({
			userId: member.userId,
			email: member.email,
			displayName: member.displayName,
			role: member.role,
		}))
		.sort((left, right) =>
			(left.displayName || left.email).localeCompare(
				right.displayName || right.email,
			),
		);

const uniqueUserIds = (ids: readonly string[]) =>
	Array.from(new Set(ids.map((id) => id.trim()).filter(Boolean)));

const parseJson = async (request: Request) => {
	try {
		return await request.json();
	} catch {
		throw new Error("invalid_payload");
	}
};

const loadSettingsPayload = async (workspaceId: string) => {
	const [settings, overview] = await Promise.all([
		getGbAgentWorkspaceSettings(workspaceId),
		getSettingsOverview(workspaceId) as Promise<SettingsOverviewWithMembers>,
	]);

	return {
		settings: toSafeSettings(settings),
		members: toEligibleMembers(overview),
	};
};

const errorResponse = (error: unknown) => {
	if (error instanceof Error && error.message === "unauthenticated") {
		return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
	}
	if (error instanceof Error && error.message === "forbidden") {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
	}
	if (
		(error instanceof Error && error.message === "invalid_payload") ||
		error instanceof z.ZodError
	) {
		return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
	}
	return NextResponse.json(
		{ error: "gb_agent_settings_update_failed" },
		{ status: 400 },
	);
};

export const GET = async () => {
	try {
		const { workspaceId } = await requireDeveloperConfigAccess();
		return NextResponse.json(await loadSettingsPayload(workspaceId));
	} catch (error) {
		return errorResponse(error);
	}
};

export const PATCH = async (request: Request) => {
	try {
		const { userId, workspaceId } = await requireDeveloperConfigAccess();
		const payload = settingsPatchSchema.parse(await parseJson(request));
		const overview = (await getSettingsOverview(
			workspaceId,
		)) as SettingsOverviewWithMembers;
		const members = toEligibleMembers(overview);
		const memberIds = new Set(members.map((member) => member.userId));
		const allowedUserIds =
			payload.accessMode === "allowlist"
				? uniqueUserIds(payload.allowedUserIds)
				: [];
		const invalidUserIds = allowedUserIds.filter((id) => !memberIds.has(id));
		if (invalidUserIds.length > 0) {
			throw new Error("invalid_payload");
		}

		const settings = await updateGbAgentWorkspaceSettings({
			workspaceId,
			updatedBy: userId,
			enabled: payload.enabled,
			draftReplyEnabled: payload.draftReplyEnabled,
			draftWithMeEnabled: payload.draftWithMeEnabled,
			humanReviewPreviewEnabled: payload.humanReviewPreviewEnabled,
			accessMode: payload.accessMode,
			allowedUserIds,
			proactiveDraftEnabled: payload.proactiveDraftEnabled,
			proactiveDraftDelaySeconds: payload.proactiveDraftDelaySeconds,
			proactiveDraftLabelFilters: payload.proactiveDraftLabelFilters,
			proactiveDraftTriggerMode: payload.proactiveDraftTriggerMode,
			proactiveDraftTriggerKeywords: payload.proactiveDraftTriggerKeywords,
			proactiveDraftAutoSendFirst: payload.proactiveDraftAutoSendFirst,
			proactiveDraftAutoSendAllInbound:
				payload.proactiveDraftAutoSendAllInbound,
			proactiveDraftAutoSendMaxDepth: payload.proactiveDraftAutoSendMaxDepth,
			proactiveDraftSuppressAfterHumanReplyMinutes:
				payload.proactiveDraftSuppressAfterHumanReplyMinutes,
			proactiveDraftGenerationTimeoutSeconds:
				payload.proactiveDraftGenerationTimeoutSeconds,
			proactiveDraftGenerationMaxRetries:
				payload.proactiveDraftGenerationMaxRetries,
			includeCustomerTravelContext: payload.includeCustomerTravelContext,
		});

		return NextResponse.json({ settings: toSafeSettings(settings), members });
	} catch (error) {
		return errorResponse(error);
	}
};
