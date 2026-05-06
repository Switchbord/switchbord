export const DEFAULT_STT_SYSTEM_PROMPT =
	"You are a transcript correction assistant for WhatsApp voice messages. " +
	"Correct the following raw speech-to-text transcript: fix proper nouns, brand names, and technical terms; " +
	"correct obvious grammar and punctuation errors; preserve the speaker's original meaning, style, and language. " +
	"Do NOT summarise, paraphrase, or omit any content. Reply with ONLY the corrected transcript.";

export const THINKING_LEVELS = [
	"auto",
	"off",
	"fast",
	"balanced",
	"deep",
] as const;

export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

export const THINKING_LEVEL_LABELS: Record<ThinkingLevel, string> = {
	auto: "Auto",
	off: "Off",
	fast: "Fast",
	balanced: "Balanced",
	deep: "Deep",
};

export type SttProviderId = "groq" | "openai" | "openrouter";

export type Stage2ProviderId = "openrouter" | "openai" | "anthropic" | "groq";

export type SttConfig = {
	enabled: boolean;
	stt_provider: SttProviderId;
	stt_model: string;
	default_locale: string | null;
	post_processing_enabled: boolean;
	post_processing_provider: Stage2ProviderId | null;
	post_processing_model: string | null;
	post_processing_reasoning: ThinkingLevel;
	system_prompt: string;
};

export const STT_PROVIDER_OPTIONS: ReadonlyArray<{
	readonly id: SttProviderId;
	readonly label: string;
	readonly description: string;
	readonly models: ReadonlyArray<{
		readonly id: string;
		readonly label: string;
	}>;
}> = [
	{
		id: "openrouter",
		label: "OpenRouter",
		description:
			"Use OpenRouter's audio-capable model router with one workspace key.",
		models: [
			{
				id: "openai/whisper-1",
				label: "OpenAI Whisper via OpenRouter",
			},
			{
				id: "mistralai/voxtral-small-24b-2507",
				label: "Mistral Voxtral Small 24B",
			},
			{
				id: "google/gemini-2.5-flash",
				label: "Gemini 2.5 Flash audio",
			},
			{
				id: "~google/gemini-flash-latest",
				label: "Gemini Flash latest audio",
			},
		],
	},
	{
		id: "openai",
		label: "OpenAI",
		description: "First-party OpenAI speech-to-text models.",
		models: [
			{ id: "whisper-1", label: "Whisper 1" },
			{ id: "gpt-4o-mini-transcribe", label: "GPT-4o Mini Transcribe" },
			{ id: "gpt-4o-transcribe", label: "GPT-4o Transcribe" },
		],
	},
	{
		id: "groq",
		label: "Groq",
		description: "Fast Groq-hosted Whisper for WhatsApp voice notes.",
		models: [
			{
				id: "whisper-large-v3-turbo",
				label: "Whisper Large v3 Turbo",
			},
			{ id: "whisper-large-v3", label: "Whisper Large v3" },
		],
	},
];

export const STAGE2_PROVIDER_OPTIONS: ReadonlyArray<{
	readonly id: Stage2ProviderId;
	readonly label: string;
	readonly models: ReadonlyArray<{
		readonly id: string;
		readonly label: string;
		readonly reasoning?: boolean;
	}>;
}> = [
	{
		id: "openrouter",
		label: "OpenRouter",
		models: [
			{
				id: "~google/gemini-flash-latest",
				label: "Gemini Flash latest",
			},
			{ id: "openai/gpt-4o-mini", label: "GPT-4o Mini" },
			{
				id: "anthropic/claude-sonnet-4-5",
				label: "Claude Sonnet 4.5",
				reasoning: true,
			},
			{
				id: "anthropic/claude-haiku-3-5",
				label: "Claude Haiku 3.5",
			},
		],
	},
	{
		id: "openai",
		label: "OpenAI",
		models: [
			{ id: "gpt-4o-mini", label: "GPT-4o Mini" },
			{ id: "gpt-4o", label: "GPT-4o" },
			{ id: "o4-mini", label: "o4-mini", reasoning: true },
		],
	},
	{
		id: "anthropic",
		label: "Anthropic",
		models: [
			{ id: "claude-3-5-haiku-20241022", label: "Claude Haiku 3.5" },
			{
				id: "claude-sonnet-4-5-20251001",
				label: "Claude Sonnet 4.5",
				reasoning: true,
			},
		],
	},
	{
		id: "groq",
		label: "Groq",
		models: [
			{ id: "llama-3.3-70b-versatile", label: "Llama 3.3 70B Versatile" },
			{ id: "openai/gpt-oss-120b", label: "GPT-OSS 120B" },
		],
	},
];

export const LOCALE_OPTIONS: ReadonlyArray<{
	readonly code: string;
	readonly label: string;
}> = [
	{ code: "auto", label: "Auto-detect" },
	{ code: "it", label: "Italian (it)" },
	{ code: "en", label: "English (en)" },
	{ code: "es", label: "Spanish (es)" },
	{ code: "pt", label: "Portuguese (pt)" },
	{ code: "fr", label: "French (fr)" },
	{ code: "de", label: "German (de)" },
	{ code: "ar", label: "Arabic (ar)" },
	{ code: "hi", label: "Hindi (hi)" },
	{ code: "id", label: "Indonesian (id)" },
	{ code: "ja", label: "Japanese (ja)" },
	{ code: "ko", label: "Korean (ko)" },
	{ code: "nl", label: "Dutch (nl)" },
	{ code: "pl", label: "Polish (pl)" },
	{ code: "ru", label: "Russian (ru)" },
	{ code: "tr", label: "Turkish (tr)" },
	{ code: "uk", label: "Ukrainian (uk)" },
	{ code: "zh", label: "Chinese (zh)" },
];

export const DEFAULT_STT_CONFIG: SttConfig = {
	enabled: false,
	stt_provider: "openrouter",
	stt_model: "openai/whisper-1",
	default_locale: null,
	post_processing_enabled: false,
	post_processing_provider: "openrouter",
	post_processing_model: "~google/gemini-flash-latest",
	post_processing_reasoning: "auto",
	system_prompt: DEFAULT_STT_SYSTEM_PROMPT,
};

export const modelsForSttProvider = (provider: SttProviderId) =>
	STT_PROVIDER_OPTIONS.find((candidate) => candidate.id === provider)?.models ??
	[];

export const modelsForStage2Provider = (provider: Stage2ProviderId | null) =>
	STAGE2_PROVIDER_OPTIONS.find((candidate) => candidate.id === provider)
		?.models ?? [];

const isSttProviderId = (value: string): value is SttProviderId =>
	STT_PROVIDER_OPTIONS.some((candidate) => candidate.id === value);

const isStage2ProviderId = (value: string): value is Stage2ProviderId =>
	STAGE2_PROVIDER_OPTIONS.some((candidate) => candidate.id === value);

const isThinkingLevel = (value: string): value is ThinkingLevel =>
	THINKING_LEVELS.some((candidate) => candidate === value);

export const normalizeSttConfig = (input: unknown): SttConfig => {
	const record =
		input && typeof input === "object" && !Array.isArray(input)
			? (input as Record<string, unknown>)
			: {};

	const requestedSttProvider =
		typeof record.stt_provider === "string" &&
		isSttProviderId(record.stt_provider)
			? record.stt_provider
			: DEFAULT_STT_CONFIG.stt_provider;
	const sttModels = modelsForSttProvider(requestedSttProvider);
	const requestedSttModel =
		typeof record.stt_model === "string" &&
		sttModels.some((model) => model.id === record.stt_model)
			? record.stt_model
			: (sttModels[0]?.id ?? DEFAULT_STT_CONFIG.stt_model);

	const requestedStage2Provider =
		typeof record.post_processing_provider === "string" &&
		isStage2ProviderId(record.post_processing_provider)
			? record.post_processing_provider
			: DEFAULT_STT_CONFIG.post_processing_provider;
	const stage2Models = modelsForStage2Provider(requestedStage2Provider);
	const requestedStage2Model =
		typeof record.post_processing_model === "string" &&
		stage2Models.some((model) => model.id === record.post_processing_model)
			? record.post_processing_model
			: (stage2Models[0]?.id ?? DEFAULT_STT_CONFIG.post_processing_model);

	const locale =
		typeof record.default_locale === "string" &&
		LOCALE_OPTIONS.some((option) => option.code === record.default_locale)
			? record.default_locale
			: null;
	const reasoning =
		typeof record.post_processing_reasoning === "string" &&
		isThinkingLevel(record.post_processing_reasoning)
			? record.post_processing_reasoning
			: DEFAULT_STT_CONFIG.post_processing_reasoning;
	const systemPrompt =
		typeof record.system_prompt === "string" && record.system_prompt.trim()
			? record.system_prompt.slice(0, 4096)
			: DEFAULT_STT_SYSTEM_PROMPT;

	return {
		enabled: typeof record.enabled === "boolean" ? record.enabled : false,
		stt_provider: requestedSttProvider,
		stt_model: requestedSttModel,
		default_locale: locale === "auto" ? null : locale,
		post_processing_enabled:
			typeof record.post_processing_enabled === "boolean"
				? record.post_processing_enabled
				: false,
		post_processing_provider: requestedStage2Provider,
		post_processing_model: requestedStage2Model,
		post_processing_reasoning: reasoning,
		system_prompt: systemPrompt,
	};
};
