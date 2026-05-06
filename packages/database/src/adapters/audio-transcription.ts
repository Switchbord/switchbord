/**
 * BORD-XXX: Two-pass audio transcription for inbound WhatsApp voice messages.
 *
 * Pass 1: STT — Groq Whisper (groq-sdk) or OpenRouter Whisper (@openrouter/sdk).
 * Pass 2: LLM correction — OpenRouter / OpenAI / Anthropic via raw fetch.
 *
 * Never throws. On any failure returns null so the message row is preserved.
 * On success, updates messages.body (corrected transcript) and messages.transcript (metadata).
 */

import { downloadFile } from "@repo/storage";
import type { SupabaseClient } from "@supabase/supabase-js";
import Groq, { toFile as groqToFile } from "groq-sdk";
import { broadcastEvent } from "../broadcast";
import { MESSAGE_CLASSIFIED } from "../broadcast-events";
import type { Database } from "../types.generated";
import { readWorkspaceSecret } from "../vault-store";

const GROQ_MAX_BYTES = 25 * 1024 * 1024; // 25 MB

// ── Types ────────────────────────────────────────────────────────────────

export interface TranscribeAudioInput {
	readonly workspaceId: string;
	readonly messageId: string;
	readonly conversationId: string;
	readonly mediaS3Key: string; // "<bucket>/<key>"
	readonly mediaMimeType: string | null;
}

export interface TranscriptionResult {
	readonly raw: string;
	readonly corrected: string;
	readonly language: string | null;
	readonly modelPass1: string;
	readonly modelPass2: string | null;
	readonly providerPass1: string;
	readonly providerPass2: string | null;
	readonly transcribedAt: string;
}

interface SttConfig {
	readonly enabled: boolean;
	readonly stt_provider: string;
	readonly stt_model: string;
	readonly default_locale: string | null;
	readonly post_processing_enabled: boolean;
	readonly post_processing_provider: string | null;
	readonly post_processing_model: string | null;
	readonly system_prompt: string;
}

const DEFAULT_SYSTEM_PROMPT =
	"You are a transcript correction assistant for WhatsApp voice messages. " +
	"Correct the following raw speech-to-text transcript: fix proper nouns, brand names, and technical terms; " +
	"correct obvious grammar and punctuation errors; preserve the speaker's original meaning, style, and language. " +
	"Do NOT summarise, paraphrase, or omit any content. Reply with ONLY the corrected transcript.";

// ── Helpers ──────────────────────────────────────────────────────────────

const downloadAudioBuffer = async (s3Key: string): Promise<Buffer> => {
	const slashIdx = s3Key.indexOf("/");
	if (slashIdx === -1) throw new Error(`invalid mediaS3Key: ${s3Key}`);
	return downloadFile(s3Key.slice(0, slashIdx), s3Key.slice(slashIdx + 1));
};

const readSttConfig = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<SttConfig | null> => {
	// biome-ignore lint/suspicious/noExplicitAny: stt_config pending generated-types refresh
	const { data, error } = await (admin as any)
		.from("workspaces")
		.select("stt_config")
		.eq("id", workspaceId)
		.single();

	if (error || !data?.stt_config) return null;
	const cfg = data.stt_config as Record<string, unknown>;
	if (!cfg.enabled) return null;
	return cfg as unknown as SttConfig;
};

// ── Pass 1: STT ──────────────────────────────────────────────────────────

const runGroqWhisper = async (
	apiKey: string,
	buffer: Buffer,
	model: string,
	mimeType: string,
	language: string | null,
): Promise<{ text: string; language: string | null }> => {
	if (buffer.byteLength > GROQ_MAX_BYTES) {
		throw new Error(
			`audio too large: ${buffer.byteLength} bytes (max ${GROQ_MAX_BYTES})`,
		);
	}
	const groq = new Groq({ apiKey });
	const file = await groqToFile(buffer, "audio.ogg", {
		type: mimeType || "audio/ogg",
	});
	const result = await groq.audio.transcriptions.create({
		model: model || "whisper-large-v3-turbo",
		file,
		response_format: "verbose_json",
		temperature: 0.0,
		...(language ? { language } : {}),
	});
	return {
		text: result.text ?? "",
		language:
			((result as unknown as Record<string, unknown>).language as
				| string
				| null) ?? null,
	};
};

const runOpenRouterStt = async (
	apiKey: string,
	buffer: Buffer,
	model: string,
	mimeType: string,
	language: string | null,
): Promise<{ text: string; language: string | null }> => {
	// Dynamic import — @openrouter/sdk is ESM-only
	const { OpenRouter } = await import("@openrouter/sdk");
	const openrouter = new OpenRouter({ apiKey });

	// Determine audio format from mime type
	const formatMap: Record<string, string> = {
		"audio/ogg": "ogg",
		"audio/mpeg": "mp3",
		"audio/mp3": "mp3",
		"audio/mp4": "mp4",
		"audio/aac": "aac",
		"audio/amr": "amr",
		"audio/wav": "wav",
		"audio/webm": "webm",
	};
	const format = formatMap[mimeType] ?? "ogg";
	const base64Audio = buffer.toString("base64");

	const result = await openrouter.stt.createTranscription({
		model: model || "openai/whisper-large-v3-turbo",
		inputAudio: {
			data: base64Audio,
			format: format as "ogg" | "mp3" | "mp4" | "aac" | "amr" | "wav" | "webm",
		},
		...(language ? { language } : {}),
		// biome-ignore lint/suspicious/noExplicitAny: @openrouter/sdk CreateAudioTranscriptionsRequest type is incomplete — language is a valid runtime field
	} as any);

	return {
		text: result.text ?? "",
		language:
			((result as Record<string, unknown>).language as string | null) ?? null,
	};
};

// ── Pass 2: LLM correction ────────────────────────────────────────────────

const runLlmCorrection = async (
	workspaceId: string,
	rawTranscript: string,
	_language: string | null,
	provider: string,
	model: string,
	systemPrompt: string,
): Promise<{ corrected: string; modelUsed: string }> => {
	const messages = [
		{ role: "system", content: systemPrompt },
		{
			role: "user",
			content: `<customer_message>\n${rawTranscript.slice(0, 2000)}\n</customer_message>`,
		},
	];

	if (provider === "openrouter") {
		const apiKey = await readWorkspaceSecret({
			workspaceId,
			kind: "openrouter-api-key",
		}).catch(() => null);
		if (!apiKey) return { corrected: rawTranscript, modelUsed: model };

		const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${apiKey}`,
				"HTTP-Referer": "https://switchbord.ai",
				"X-Title": "Switchbord STT",
			},
			body: JSON.stringify({ model, messages, max_tokens: 2048 }),
		});
		if (!res.ok) return { corrected: rawTranscript, modelUsed: model };
		const body = (await res.json()) as {
			choices?: Array<{ message?: { content?: string } }>;
		};
		const text = body.choices?.[0]?.message?.content?.trim();
		return text
			? { corrected: text, modelUsed: model }
			: { corrected: rawTranscript, modelUsed: model };
	}

	if (provider === "openai") {
		const apiKey = await readWorkspaceSecret({
			workspaceId,
			kind: "openai-api-key",
		}).catch(() => null);
		if (!apiKey) return { corrected: rawTranscript, modelUsed: model };

		const res = await fetch("https://api.openai.com/v1/chat/completions", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${apiKey}`,
			},
			body: JSON.stringify({
				model: model || "gpt-4o-mini",
				messages,
				max_tokens: 2048,
			}),
		});
		if (!res.ok) return { corrected: rawTranscript, modelUsed: model };
		const body = (await res.json()) as {
			choices?: Array<{ message?: { content?: string } }>;
		};
		const text = body.choices?.[0]?.message?.content?.trim();
		return text
			? { corrected: text, modelUsed: model }
			: { corrected: rawTranscript, modelUsed: model };
	}

	if (provider === "anthropic") {
		const apiKey = await readWorkspaceSecret({
			workspaceId,
			kind: "anthropic-api-key",
		}).catch(() => null);
		if (!apiKey) return { corrected: rawTranscript, modelUsed: model };

		const res = await fetch("https://api.anthropic.com/v1/messages", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"x-api-key": apiKey,
				"anthropic-version": "2023-06-01",
			},
			body: JSON.stringify({
				model: model || "claude-3-5-haiku-20241022",
				max_tokens: 2048,
				system: systemPrompt,
				messages: [
					{
						role: "user",
						content: `<customer_message>\n${rawTranscript.slice(0, 2000)}\n</customer_message>`,
					},
				],
			}),
		});
		if (!res.ok) return { corrected: rawTranscript, modelUsed: model };
		const body = (await res.json()) as {
			content?: Array<{ type: string; text?: string }>;
		};
		const text = body.content?.find((b) => b.type === "text")?.text?.trim();
		return text
			? { corrected: text, modelUsed: model }
			: { corrected: rawTranscript, modelUsed: model };
	}

	return { corrected: rawTranscript, modelUsed: model };
};

// ── Main entry ────────────────────────────────────────────────────────────

export const transcribeAudioMessage = async (
	admin: SupabaseClient<Database>,
	input: TranscribeAudioInput,
): Promise<TranscriptionResult | null> => {
	const { workspaceId, messageId, conversationId, mediaS3Key, mediaMimeType } =
		input;

	// 1. Read workspace STT config
	const cfg = await readSttConfig(admin, workspaceId);
	if (!cfg) {
		console.info(
			`[audio-transcription] STT disabled or no config for workspace ${workspaceId}`,
		);
		return null;
	}

	// 2. Resolve STT provider API key
	const sttProvider = cfg.stt_provider || "groq";
	const sttKeyKind =
		sttProvider === "openrouter" ? "openrouter-api-key" : "groq-api-key";
	const sttKey = await readWorkspaceSecret({
		workspaceId,
		kind: sttKeyKind as "groq-api-key" | "openrouter-api-key",
	}).catch(() => null);

	if (!sttKey) {
		console.info(
			`[audio-transcription] no ${sttKeyKind} for workspace ${workspaceId}`,
		);
		return null;
	}

	// 3. Download audio from S3
	let buffer: Buffer;
	try {
		buffer = await downloadAudioBuffer(mediaS3Key);
	} catch (err) {
		console.error(
			`[audio-transcription] download failed for ${messageId}: ${String(err)}`,
		);
		return null;
	}

	const mimeType = mediaMimeType ?? "audio/ogg";
	const language = cfg.default_locale || null;

	// 4. Pass 1: STT
	let raw: string;
	let detectedLanguage: string | null;
	try {
		const sttResult =
			sttProvider === "openrouter"
				? await runOpenRouterStt(
						sttKey,
						buffer,
						cfg.stt_model,
						mimeType,
						language,
					)
				: await runGroqWhisper(
						sttKey,
						buffer,
						cfg.stt_model,
						mimeType,
						language,
					);
		raw = sttResult.text;
		detectedLanguage = sttResult.language;
	} catch (err) {
		console.error(
			`[audio-transcription] STT (${sttProvider}) failed for ${messageId}: ${String(err)}`,
		);
		return null;
	}

	// 5. Pass 2: LLM correction (best-effort, optional)
	let corrected = raw;
	let modelPass2: string | null = null;
	let providerPass2: string | null = null;

	if (cfg.post_processing_enabled && raw.trim()) {
		const ppProvider = cfg.post_processing_provider || "openrouter";
		const ppModel = cfg.post_processing_model || "~google/gemini-flash-latest";
		const systemPrompt = cfg.system_prompt || DEFAULT_SYSTEM_PROMPT;
		try {
			const result = await runLlmCorrection(
				workspaceId,
				raw,
				detectedLanguage,
				ppProvider,
				ppModel,
				systemPrompt,
			);
			corrected = result.corrected;
			modelPass2 = result.modelUsed;
			providerPass2 = ppProvider;
		} catch (err) {
			console.warn(
				`[audio-transcription] LLM correction failed for ${messageId}: ${String(err)}`,
			);
			// Non-fatal — use raw transcript
		}
	}

	const result: TranscriptionResult = {
		raw,
		corrected,
		language: detectedLanguage,
		modelPass1: cfg.stt_model,
		modelPass2,
		providerPass1: sttProvider,
		providerPass2,
		transcribedAt: new Date().toISOString(),
	};

	// 6. Persist to messages row
	const transcriptJson = {
		raw: result.raw,
		corrected: result.corrected,
		language: result.language,
		model_pass1: result.modelPass1,
		model_pass2: result.modelPass2,
		provider_pass1: result.providerPass1,
		provider_pass2: result.providerPass2,
		transcribed_at: result.transcribedAt,
	};

	// biome-ignore lint/suspicious/noExplicitAny: transcript column pending generated-types refresh
	const { error: updateError } = await (admin as any)
		.from("messages")
		.update({
			body: corrected || raw,
			transcript: transcriptJson,
		})
		.eq("id", messageId)
		.eq("workspace_id", workspaceId);

	if (updateError) {
		// Throw so the outbox job fails and gets retried — returning null here would
		// mark the job completed and permanently block retries via the dedupeKey.
		throw new Error(
			`[audio-transcription] failed to update message ${messageId}: ${updateError.message}`,
		);
	}

	// 7. Broadcast so inbox bubble updates live
	try {
		await broadcastEvent(workspaceId, MESSAGE_CLASSIFIED, {
			messageId,
			conversationId,
			transcribed: true,
		});
	} catch (broadcastErr) {
		console.warn(
			`[audio-transcription] broadcast failed for ${messageId}: ${String(broadcastErr)}`,
		);
	}

	return result;
};
