/**
 * STT (speech-to-text) configuration settings.
 * GET  → { config: SttConfig }
 * POST → saves config to workspaces.stt_config, returns { success: true, config }
 */
import { createAdminClient } from "@repo/database";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAiProviderConfigAccess } from "@/lib/settings-auth";
export const DEFAULT_STT_SYSTEM_PROMPT =
	"You are a transcript correction assistant for WhatsApp voice messages. " +
	"Correct the following raw speech-to-text transcript: fix proper nouns, brand names, and technical terms; " +
	"correct obvious grammar and punctuation errors; preserve the speaker's original meaning, style, and language. " +
	"Do NOT summarise, paraphrase, or omit any content. Reply with ONLY the corrected transcript.";

const sttConfigSchema = z.object({
	enabled: z.boolean(),
	stt_provider: z.string().min(1).max(64),
	stt_model: z.string().min(1).max(128),
	default_locale: z.string().max(10).nullable(),
	post_processing_enabled: z.boolean(),
	post_processing_provider: z.string().max(64).nullable(),
	post_processing_model: z.string().max(256).nullable(),
	system_prompt: z.string().max(4096),
});

type SttConfig = z.infer<typeof sttConfigSchema>;

const DEFAULT_STT_CONFIG: SttConfig = {
	enabled: false,
	stt_provider: "groq",
	stt_model: "whisper-large-v3-turbo",
	default_locale: null,
	post_processing_enabled: false,
	post_processing_provider: "openrouter",
	post_processing_model: "~google/gemini-flash-latest",
	system_prompt: DEFAULT_STT_SYSTEM_PROMPT,
};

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
		const config: SttConfig = (() => {
			const merged = {
				...DEFAULT_STT_CONFIG,
				...(typeof data.stt_config === "object" && data.stt_config !== null
					? data.stt_config
					: {}),
			};
			const parsed = sttConfigSchema.safeParse(merged);
			return parsed.success ? parsed.data : DEFAULT_STT_CONFIG;
		})();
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
		const config = configResult.data;
		const admin = createAdminClient();
		// biome-ignore lint/suspicious/noExplicitAny: stt_config pending generated-types refresh
		const { data: updated, error } = await (admin as any)
			.from("workspaces")
			.update({ stt_config: config })
			.eq("id", workspaceId)
			.select("id")
			.single();

		if (error || !updated) {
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
		return NextResponse.json(
			{ error: "stt_config_save_failed" },
			{ status: 500 },
		);
	}
};
