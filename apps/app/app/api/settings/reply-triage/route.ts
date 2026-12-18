/**
 * GET /api/settings/reply-triage — the workspace's "needs a reply" triage
 *     settings, whether the feature is available (migration applied) and
 *     whether an OpenRouter key is configured. Never returns the key.
 * PUT /api/settings/reply-triage — save { enabled, model, contextMessages }.
 *     Workspace roles with AI provider access only.
 */
import {
	getReplyTriageSettingsForWorkspace,
	isValidReplyTriageModelId,
	REPLY_TRIAGE_DEFAULT_MODEL,
	REPLY_TRIAGE_MAX_CONTEXT_MESSAGES,
	readWorkspaceSecret,
	saveReplyTriageSettingsForWorkspace,
} from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { z } from "zod";
import { REPLY_TRIAGE_RECOMMENDED_MODELS } from "@/lib/reply-triage-models";
import {
	requireAiProviderConfigAccess,
	requireWorkspaceSettingsAccess,
} from "@/lib/settings-auth";
import { settingsAuthErrorResponse } from "@/lib/settings-auth-errors";

const saveSchema = z.object({
	enabled: z.boolean(),
	model: z
		.string()
		.trim()
		.refine(isValidReplyTriageModelId, { message: "invalid_model" }),
	contextMessages: z
		.number()
		.int()
		.min(1)
		.max(REPLY_TRIAGE_MAX_CONTEXT_MESSAGES),
});

// Same switch as the worker (apps/worker/src/jobs/reply-triage-sweep.ts):
// the server's OPENROUTER_API_KEY counts only when explicitly allowed, since
// it bills the platform for every workspace without its own key.
const platformKeyFallbackEnabled = () => {
	const raw = process.env.REPLY_TRIAGE_PLATFORM_KEY_FALLBACK;
	return raw === "1" || raw?.toLowerCase() === "true";
};

const hasOpenRouterKey = async (workspaceId: string): Promise<boolean> => {
	try {
		const vaultKey = await readWorkspaceSecret({
			workspaceId,
			kind: "openrouter-api-key",
			allowMissing: true,
		});
		if (vaultKey?.trim()) return true;
	} catch {
		// Treated as missing below.
	}
	return (
		platformKeyFallbackEnabled() &&
		Boolean(process.env.OPENROUTER_API_KEY?.trim())
	);
};

const errorResponse = (error: unknown, fallback: string) => {
	const authResponse = settingsAuthErrorResponse(error);
	if (authResponse) return authResponse;
	if (
		error instanceof Error &&
		error.message === "reply_triage_migration_required"
	) {
		return NextResponse.json(
			{ error: "reply_triage_migration_required" },
			{ status: 409 },
		);
	}
	captureException(error);
	return NextResponse.json({ error: fallback }, { status: 500 });
};

export const GET = async () => {
	try {
		const { workspaceId } = await requireWorkspaceSettingsAccess();
		const [{ available, settings }, openRouterConfigured] = await Promise.all([
			getReplyTriageSettingsForWorkspace(workspaceId),
			hasOpenRouterKey(workspaceId),
		]);
		return NextResponse.json({
			available,
			openRouterConfigured,
			defaultModel: REPLY_TRIAGE_DEFAULT_MODEL,
			maxContextMessages: REPLY_TRIAGE_MAX_CONTEXT_MESSAGES,
			recommendedModels: REPLY_TRIAGE_RECOMMENDED_MODELS,
			settings: {
				enabled: settings.enabled,
				model: settings.model,
				contextMessages: settings.contextMessages,
				lastSuccessAt: settings.lastSuccessAt,
				lastError: settings.lastError,
				lastErrorAt: settings.lastErrorAt,
			},
		});
	} catch (error) {
		return errorResponse(error, "load_reply_triage_settings_failed");
	}
};

export const PUT = async (request: Request) => {
	try {
		const { workspaceId, userId } = await requireAiProviderConfigAccess();
		const parsed = saveSchema.safeParse(await request.json().catch(() => null));
		if (!parsed.success) {
			return NextResponse.json(
				{ error: "invalid_reply_triage_settings" },
				{ status: 400 },
			);
		}
		const settings = await saveReplyTriageSettingsForWorkspace({
			workspaceId,
			userId,
			...parsed.data,
		});
		return NextResponse.json({
			settings: {
				enabled: settings.enabled,
				model: settings.model,
				contextMessages: settings.contextMessages,
				lastSuccessAt: settings.lastSuccessAt,
				lastError: settings.lastError,
				lastErrorAt: settings.lastErrorAt,
			},
		});
	} catch (error) {
		return errorResponse(error, "save_reply_triage_settings_failed");
	}
};
