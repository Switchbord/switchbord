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
import { keys } from "../../keys";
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

type SttProviderId = "groq" | "openai" | "openrouter";
type Stage2ProviderId = "openrouter" | "openai" | "anthropic" | "groq";
type ThinkingLevel = "auto" | "off" | "fast" | "balanced" | "deep";

interface SttConfig {
	readonly enabled: boolean;
	readonly stt_provider: SttProviderId;
	readonly stt_model: string;
	readonly default_locale: string | null;
	readonly post_processing_enabled: boolean;
	readonly post_processing_provider: Stage2ProviderId | null;
	readonly post_processing_model: string | null;
	readonly post_processing_reasoning: ThinkingLevel;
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
	return normalizeSttConfig(data.stt_config);
};

const isSttProviderId = (value: unknown): value is SttProviderId =>
	value === "groq" || value === "openai" || value === "openrouter";

const isStage2ProviderId = (value: unknown): value is Stage2ProviderId =>
	value === "openrouter" ||
	value === "openai" ||
	value === "anthropic" ||
	value === "groq";

const isThinkingLevel = (value: unknown): value is ThinkingLevel =>
	value === "auto" ||
	value === "off" ||
	value === "fast" ||
	value === "balanced" ||
	value === "deep";

const normalizeSttConfig = (input: unknown): SttConfig | null => {
	const record =
		input && typeof input === "object" && !Array.isArray(input)
			? (input as Record<string, unknown>)
			: null;
	if (!record || record.enabled !== true) return null;

	const provider = isSttProviderId(record.stt_provider)
		? record.stt_provider
		: "openrouter";
	const model =
		typeof record.stt_model === "string" && record.stt_model.trim()
			? record.stt_model
			: provider === "groq"
				? "whisper-large-v3-turbo"
				: provider === "openai"
					? "whisper-1"
					: "openai/whisper-1";
	const stage2Provider = isStage2ProviderId(record.post_processing_provider)
		? record.post_processing_provider
		: "openrouter";

	return {
		enabled: true,
		stt_provider: provider,
		stt_model: model,
		default_locale:
			typeof record.default_locale === "string" && record.default_locale.trim()
				? record.default_locale
				: null,
		post_processing_enabled: record.post_processing_enabled === true,
		post_processing_provider: stage2Provider,
		post_processing_model:
			typeof record.post_processing_model === "string" &&
			record.post_processing_model.trim()
				? record.post_processing_model
				: "~google/gemini-flash-latest",
		post_processing_reasoning: isThinkingLevel(record.post_processing_reasoning)
			? record.post_processing_reasoning
			: "auto",
		system_prompt:
			typeof record.system_prompt === "string" && record.system_prompt.trim()
				? record.system_prompt
				: DEFAULT_SYSTEM_PROMPT,
	};
};

const fallbackForSttProvider = (provider: SttProviderId) => {
	const env = keys();
	if (provider === "groq") return env.GROQ_API_KEY;
	if (provider === "openai") return env.OPENAI_API_KEY;
	return env.OPENROUTER_API_KEY;
};

const fallbackForStage2Provider = (provider: Stage2ProviderId) => {
	const env = keys();
	if (provider === "groq") return env.GROQ_API_KEY;
	if (provider === "openai") return env.OPENAI_API_KEY;
	if (provider === "anthropic") return env.ANTHROPIC_API_KEY;
	return env.OPENROUTER_API_KEY;
};

const secretKindForSttProvider = (provider: SttProviderId) => {
	if (provider === "groq") return "groq-api-key" as const;
	if (provider === "openai") return "openai-api-key" as const;
	return "openrouter-api-key" as const;
};

const secretKindForStage2Provider = (provider: Stage2ProviderId) => {
	if (provider === "groq") return "groq-api-key" as const;
	if (provider === "openai") return "openai-api-key" as const;
	if (provider === "anthropic") return "anthropic-api-key" as const;
	return "openrouter-api-key" as const;
};

const readProviderSecret = async (
	workspaceId: string,
	kind:
		| "groq-api-key"
		| "openai-api-key"
		| "openrouter-api-key"
		| "anthropic-api-key",
	fallbackValue?: string,
) =>
	readWorkspaceSecret({
		workspaceId,
		kind,
		fallbackValue,
	}).catch(() => null);

const reasoningInstruction = (level: ThinkingLevel) => {
	switch (level) {
		case "off":
			return "Do not spend extra reasoning effort; make only obvious corrections.";
		case "fast":
			return "Use light reasoning and prioritize speed.";
		case "balanced":
			return "Use balanced reasoning for ambiguous wording and domain terms.";
		case "deep":
			return "Use deeper reasoning for ambiguous proper nouns, grammar, and terminology while preserving meaning.";
		default:
			return "Use the provider's default reasoning behavior.";
	}
};

const openRouterReasoningPayload = (level: ThinkingLevel) => {
	switch (level) {
		case "off":
			return { effort: "none" };
		case "fast":
			return { effort: "low" };
		case "balanced":
			return { effort: "medium" };
		case "deep":
			return { effort: "high" };
		default:
			return undefined;
	}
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

const runOpenAiStt = async (
	apiKey: string,
	buffer: Buffer,
	model: string,
	mimeType: string,
	language: string | null,
): Promise<{ text: string; language: string | null }> => {
	const form = new FormData();
	form.append("model", model || "whisper-1");
	form.append("response_format", "verbose_json");
	form.append("temperature", "0");
	if (language) form.append("language", language);
	const fileBytes = new ArrayBuffer(buffer.byteLength);
	new Uint8Array(fileBytes).set(buffer);
	form.append(
		"file",
		new Blob([fileBytes], { type: mimeType || "audio/ogg" }),
		"audio.ogg",
	);

	const res = await fetch("https://api.openai.com/v1/audio/transcriptions", {
		method: "POST",
		headers: { Authorization: `Bearer ${apiKey}` },
		body: form,
	});
	if (!res.ok) throw new Error(`OpenAI STT returned ${res.status}`);
	const body = (await res.json()) as { text?: string; language?: string };
	return { text: body.text ?? "", language: body.language ?? null };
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
	provider: Stage2ProviderId,
	model: string,
	systemPrompt: string,
	reasoning: ThinkingLevel,
): Promise<{ corrected: string; modelUsed: string }> => {
	const prompt = `${systemPrompt}\n\nReasoning guidance: ${reasoningInstruction(reasoning)}`;
	const messages = [
		{ role: "system", content: prompt },
		{
			role: "user",
			content: `<customer_message>\n${rawTranscript.slice(0, 2000)}\n</customer_message>`,
		},
	];

	if (provider === "openrouter") {
		const apiKey = await readProviderSecret(
			workspaceId,
			"openrouter-api-key",
			fallbackForStage2Provider(provider),
		);
		if (!apiKey) return { corrected: rawTranscript, modelUsed: model };

		const reasoningPayload = openRouterReasoningPayload(reasoning);
		const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${apiKey}`,
				"HTTP-Referer": "https://switchbord.ai",
				"X-Title": "Switchbord STT",
			},
			body: JSON.stringify({
				model,
				messages,
				max_tokens: 2048,
				...(reasoningPayload ? { reasoning: reasoningPayload } : {}),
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

	if (provider === "openai" || provider === "groq") {
		const apiKey = await readProviderSecret(
			workspaceId,
			secretKindForStage2Provider(provider),
			fallbackForStage2Provider(provider),
		);
		if (!apiKey) return { corrected: rawTranscript, modelUsed: model };
		const endpoint =
			provider === "groq"
				? "https://api.groq.com/openai/v1/chat/completions"
				: "https://api.openai.com/v1/chat/completions";

		const res = await fetch(endpoint, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${apiKey}`,
			},
			body: JSON.stringify({
				model:
					model ||
					(provider === "groq" ? "llama-3.3-70b-versatile" : "gpt-4o-mini"),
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
		const apiKey = await readProviderSecret(
			workspaceId,
			"anthropic-api-key",
			fallbackForStage2Provider(provider),
		);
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
				system: prompt,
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
	const sttProvider = cfg.stt_provider || "openrouter";
	const sttKeyKind = secretKindForSttProvider(sttProvider);
	const sttKey = await readProviderSecret(
		workspaceId,
		sttKeyKind,
		fallbackForSttProvider(sttProvider),
	);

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
				: sttProvider === "openai"
					? await runOpenAiStt(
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
				ppProvider,
				ppModel,
				systemPrompt,
				cfg.post_processing_reasoning,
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
