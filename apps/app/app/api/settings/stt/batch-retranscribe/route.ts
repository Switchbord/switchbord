/**
 * Batch re-transcription endpoint.
 *
 * GET  → { count: N } — number of untranscribed audio messages in workspace
 * POST → { queued: N } — queues audio.transcribe jobs for each
 *
 * Safety: caps at 2000 messages per request. Idempotent — uses dedupeKey so
 * re-running the same batch won't double-process.
 */
import { createAdminClient, queueOutboxJob } from "@repo/database";
import { NextResponse } from "next/server";
import { requireAiProviderConfigAccess } from "@/lib/settings-auth";

const MAX_BATCH = 2000;

type AudioMessage = {
	id: string;
	conversation_id: string;
	media_s3_key: string | null;
	media_mime_type: string | null;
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
		return NextResponse.json(
			{ error: "batch_estimate_failed" },
			{ status: 500 },
		);
	}
};

export const POST = async () => {
	try {
		const { workspaceId } = await requireAiProviderConfigAccess();
		const messages = await fetchUntranscribedAudio(workspaceId);

		let queued = 0;
		for (const msg of messages) {
			if (!msg.media_s3_key) continue;
			try {
				await queueOutboxJob({
					workspaceId,
					jobType: "audio.transcribe",
					priority: 150, // intentionally lower urgency than message dispatch (ORDER BY priority ASC)
					dedupeKey: `audio.transcribe:${msg.id}`,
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
		return NextResponse.json(
			{ error: "batch_transcribe_failed" },
			{ status: 500 },
		);
	}
};
