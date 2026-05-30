/**
 * STT (speech-to-text) configuration settings.
 * GET  → { config: SttConfig }
 * POST → saves config to workspaces.stt_config, returns { success: true, config }
 */
import { createAdminClient } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAiProviderConfigAccess } from "@/lib/settings-auth";
import {
	DEFAULT_STT_CONFIG,
	normalizeSttConfig,
	THINKING_LEVELS,
} from "@/lib/stt-settings";

const sttProviderIds = ["groq", "openai", "openrouter"] as const;
const stage2ProviderIds = [
	"openrouter",
	"openai",
	"anthropic",
	"groq",
] as const;
const thinkingLevels = THINKING_LEVELS;

const sttConfigSchema = z.object({
	enabled: z.boolean(),
	stt_provider: z.enum(sttProviderIds),
	stt_model: z.string().min(1).max(128),
	default_locale: z.string().max(10).nullable(),
	post_processing_enabled: z.boolean(),
	post_processing_provider: z.enum(stage2ProviderIds).nullable(),
	post_processing_model: z.string().max(256).nullable(),
	post_processing_reasoning: z.enum(thinkingLevels),
	system_prompt: z.string().max(4096),
});

export const GET = async () => {
	try {
		const { workspaceId } = await requireAiProviderConfigAccess();
		const admin = createAdminClient();
		// biome-ignore lint/suspicious/noExplicitAny: stt_config pending generated-types refresh
		const { data, error } = await (admin as any)
			.from("workspaces")
			.select("stt_config")
			.eq("id", workspaceId)
			.single();

		if (error || !data) {
			return NextResponse.json({ config: DEFAULT_STT_CONFIG });
		}
		const config = normalizeSttConfig(data.stt_config);
		return NextResponse.json({ config });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated")
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		if (error instanceof Error && error.message === "forbidden")
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		return NextResponse.json({ config: DEFAULT_STT_CONFIG });
	}
};

export const POST = async (request: Request) => {
	try {
		const { workspaceId } = await requireAiProviderConfigAccess();
		const body = await request.json();
		// Validate before any DB work — ZodError returns 400, not 500
		const configResult = sttConfigSchema.safeParse(body);
		if (!configResult.success) {
			return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
		}
		const config = normalizeSttConfig(configResult.data);
		const admin = createAdminClient();
		// biome-ignore lint/suspicious/noExplicitAny: stt_config pending generated-types refresh
		const { data: updated, error } = await (admin as any)
			.from("workspaces")
			.update({ stt_config: config })
			.eq("id", workspaceId)
			.select("id")
			.single();

		if (error || !updated) {
			captureException(error);
			return NextResponse.json(
				{ error: "stt_config_save_failed" },
				{ status: 500 },
			);
		}
		return NextResponse.json({ success: true, config });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated")
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		if (error instanceof Error && error.message === "forbidden")
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		captureException(error);
		return NextResponse.json(
			{ error: "stt_config_save_failed" },
			{ status: 500 },
		);
	}
};
