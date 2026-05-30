/**
 * Batch re-transcription endpoint.
 *
 * GET  → { count: N } — number of untranscribed audio messages in workspace
 * POST → { queued: N } — queues audio.transcribe jobs for each
 *
 * Safety: caps at 2000 messages per request. Idempotent — uses dedupeKey so
 * re-running the same batch won't double-process.
 */
import { createHash } from "node:crypto";
import { createAdminClient, queueOutboxJob } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { requireAiProviderConfigAccess } from "@/lib/settings-auth";
import {
	DEFAULT_STT_CONFIG,
	normalizeSttConfig,
	type SttConfig,
} from "@/lib/stt-settings";

const MAX_BATCH = 2000;

type AudioMessage = {
	id: string;
	conversation_id: string;
	media_s3_key: string | null;
	media_mime_type: string | null;
};

const loadSttConfig = async (workspaceId: string) => {
	const admin = createAdminClient();
	// biome-ignore lint/suspicious/noExplicitAny: stt_config pending generated-types refresh
	const { data } = await (admin as any)
		.from("workspaces")
		.select("stt_config")
		.eq("id", workspaceId)
		.single();
	return normalizeSttConfig(data?.stt_config ?? DEFAULT_STT_CONFIG);
};

const configFingerprint = (config: SttConfig) => {
	const stage2 = config.post_processing_enabled
		? `${config.post_processing_provider ?? "none"}:${config.post_processing_model ?? "none"}:${config.post_processing_reasoning}:${createHash("sha256").update(config.system_prompt).digest("hex").slice(0, 16)}`
		: "stage2-off";
	return [
		"v2",
		config.stt_provider,
		config.stt_model,
		config.default_locale ?? "auto",
		stage2,
	].join(":");
};

const fetchUntranscribedAudio = async (
	workspaceId: string,
): Promise<AudioMessage[]> => {
	const admin = createAdminClient();
	// biome-ignore lint/suspicious/noExplicitAny: transcript + media_s3_key pending types
	const { data, error } = await (admin as any)
		.from("messages")
		.select("id, conversation_id, media_s3_key, media_mime_type")
		.eq("workspace_id", workspaceId)
		.eq("media_type", "audio")
		.is("transcript", null)
		.not("media_s3_key", "is", null)
		.order("created_at", { ascending: false })
		.limit(MAX_BATCH);

	if (error || !data) return [];
	return data as AudioMessage[];
};

export const GET = async () => {
	try {
		const { workspaceId } = await requireAiProviderConfigAccess();
		const messages = await fetchUntranscribedAudio(workspaceId);
		return NextResponse.json({ count: messages.length });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated")
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		if (error instanceof Error && error.message === "forbidden")
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		captureException(error);
		return NextResponse.json(
			{ error: "batch_estimate_failed" },
			{ status: 500 },
		);
	}
};

export const POST = async () => {
	try {
		const { workspaceId } = await requireAiProviderConfigAccess();
		const [messages, sttConfig] = await Promise.all([
			fetchUntranscribedAudio(workspaceId),
			loadSttConfig(workspaceId),
		]);

		if (!sttConfig.enabled) {
			return NextResponse.json({ error: "stt_disabled" }, { status: 409 });
		}

		let queued = 0;
		const fingerprint = configFingerprint(sttConfig);
		for (const msg of messages) {
			if (!msg.media_s3_key) continue;
			try {
				await queueOutboxJob({
					workspaceId,
					jobType: "audio.transcribe",
					priority: 150, // background tier: lower urgency than operator dispatch (ORDER BY priority ASC)
					dedupeKey: `audio.transcribe:${msg.id}:${fingerprint}`,
					payload: {
						messageId: msg.id,
						conversationId: msg.conversation_id,
						mediaS3Key: msg.media_s3_key,
						mediaMimeType: msg.media_mime_type ?? null,
					} as { [key: string]: string | null },
				});
				queued++;
			} catch {
				// Continue — don't fail the batch on a single queue error
			}
		}

		return NextResponse.json({ queued });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated")
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		if (error instanceof Error && error.message === "forbidden")
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		captureException(error);
		return NextResponse.json(
			{ error: "batch_transcribe_failed" },
			{ status: 500 },
		);
	}
};
