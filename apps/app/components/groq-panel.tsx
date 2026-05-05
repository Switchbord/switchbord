"use client";

import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import {
	Field,
	FieldGroup,
	FieldLabel,
} from "@repo/design-system/components/ui/field";
import { FieldInfoTooltip } from "@repo/design-system/components/ui/field-info-tooltip";
import { Label } from "@repo/design-system/components/ui/label";
import { SecretInput } from "@repo/design-system/components/ui/secret-input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@repo/design-system/components/ui/select";
import { Separator } from "@repo/design-system/components/ui/separator";
import { Switch } from "@repo/design-system/components/ui/switch";
import { Textarea } from "@repo/design-system/components/ui/textarea";
import {
	CheckCircle2Icon,
	KeyRoundIcon,
	MicIcon,
	RotateCcwIcon,
	Trash2Icon,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";

// ── Constants ────────────────────────────────────────────────────────────

const DEFAULT_STT_SYSTEM_PROMPT =
	"You are a transcript correction assistant for WhatsApp voice messages. " +
	"Correct the following raw speech-to-text transcript: fix proper nouns, brand names, and technical terms; " +
	"correct obvious grammar and punctuation errors; preserve the speaker's original meaning, style, and language. " +
	"Do NOT summarise, paraphrase, or omit any content. Reply with ONLY the corrected transcript.";

// STT providers and their available models
const STT_PROVIDERS: ReadonlyArray<{
	readonly id: string;
	readonly label: string;
	readonly models: ReadonlyArray<{
		readonly id: string;
		readonly label: string;
	}>;
}> = [
	{
		id: "groq",
		label: "Groq (Whisper)",
		models: [
			{
				id: "whisper-large-v3-turbo",
				label: "Whisper Large v3 Turbo (fastest)",
			},
			{ id: "whisper-large-v3", label: "Whisper Large v3 (most accurate)" },
		],
	},
	{
		id: "openrouter",
		label: "OpenRouter (Whisper)",
		models: [
			{
				id: "openai/whisper-large-v3-turbo",
				label: "Whisper Large v3 Turbo via OpenRouter",
			},
			{
				id: "openai/whisper-large-v3",
				label: "Whisper Large v3 via OpenRouter",
			},
		],
	},
];

// Post-processing LLM providers and their available models
const POST_PROCESSING_PROVIDERS: ReadonlyArray<{
	readonly id: string;
	readonly label: string;
	readonly models: ReadonlyArray<{
		readonly id: string;
		readonly label: string;
	}>;
}> = [
	{
		id: "openai",
		label: "OpenAI",
		models: [
			{ id: "gpt-4o-mini", label: "GPT-4o Mini (fast, cheap)" },
			{ id: "gpt-4o", label: "GPT-4o (accurate)" },
		],
	},
	{
		id: "anthropic",
		label: "Anthropic",
		models: [
			{
				id: "claude-3-5-haiku-20241022",
				label: "Claude Haiku 3.5 (fast, cheap)",
			},
			{
				id: "claude-sonnet-4-5-20251001",
				label: "Claude Sonnet 4.5 (accurate)",
			},
		],
	},
	{
		id: "openrouter",
		label: "OpenRouter",
		models: [
			{
				id: "~google/gemini-flash-latest",
				label: "Gemini Flash (latest, recommended)",
			},
			{ id: "openai/gpt-4o-mini", label: "GPT-4o Mini via OpenRouter" },
			{
				id: "anthropic/claude-haiku-3-5",
				label: "Claude Haiku 3.5 via OpenRouter",
			},
			{
				id: "meta-llama/llama-3.3-70b-instruct",
				label: "Llama 3.3 70B (open-source)",
			},
		],
	},
];

// ISO 639-1 language list (common WhatsApp languages)
const LOCALE_OPTIONS: ReadonlyArray<{
	readonly code: string;
	readonly label: string;
}> = [
	{ code: "", label: "Auto-detect" },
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

// ── Types ────────────────────────────────────────────────────────────────

type CredState = {
	readonly configured: boolean;
	readonly maskedKey: string | null;
};

type SttConfig = {
	enabled: boolean;
	stt_provider: string;
	stt_model: string;
	default_locale: string | null;
	post_processing_enabled: boolean;
	post_processing_provider: string | null;
	post_processing_model: string | null;
	system_prompt: string;
};

type SaveState = {
	readonly saving: boolean;
	readonly saved: boolean;
	readonly error: string | null;
};

const initSave: SaveState = { saving: false, saved: false, error: null };

const DEFAULT_CONFIG: SttConfig = {
	enabled: false,
	stt_provider: "groq",
	stt_model: "whisper-large-v3-turbo",
	default_locale: null,
	post_processing_enabled: false,
	post_processing_provider: "openrouter",
	post_processing_model: "~google/gemini-flash-latest",
	system_prompt: DEFAULT_STT_SYSTEM_PROMPT,
};

// ── Helpers ──────────────────────────────────────────────────────────────

const modelsForProvider = (
	providerId: string | null,
	list: typeof POST_PROCESSING_PROVIDERS,
) => list.find((p) => p.id === providerId)?.models ?? [];

// ── Component ────────────────────────────────────────────────────────────

export const GroqPanel = () => {
	// Credential section
	const [cred, setCred] = useState<CredState>({
		configured: false,
		maskedKey: null,
	});
	const [apiKey, setApiKey] = useState("");
	const [credSave, setCredSave] = useState<SaveState>(initSave);

	// STT config section
	const [config, setConfig] = useState<SttConfig>(DEFAULT_CONFIG);
	const [sttSave, setSttSave] = useState<SaveState>(initSave);
	const [loading, setLoading] = useState(true);

	// System prompt edit buffer (separate from config so Save is explicit)
	const [promptDraft, setPromptDraft] = useState(DEFAULT_STT_SYSTEM_PROMPT);
	const [promptDirty, setPromptDirty] = useState(false);

	// Batch re-transcription state
	const [batchConfirm, setBatchConfirm] = useState(false);
	const [batchState, setBatchState] = useState<{
		loading: boolean;
		submitting: boolean;
		count: number | null;
		queued: number | null;
		error: string | null;
	}>({
		loading: false,
		submitting: false,
		count: null,
		queued: null,
		error: null,
	});

	const load = useCallback(async () => {
		try {
			const [credRes, sttRes] = await Promise.all([
				fetch("/api/settings/groq"),
				fetch("/api/settings/stt"),
			]);
			if (credRes.ok) {
				const body = (await credRes.json()) as CredState;
				setCred(body);
			}
			if (sttRes.ok) {
				const body = (await sttRes.json()) as { config: SttConfig };
				if (body.config) {
					setConfig(body.config);
					setPromptDraft(
						body.config.system_prompt ?? DEFAULT_STT_SYSTEM_PROMPT,
					);
				}
			}
		} catch {
			/* ignore — show defaults */
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		void load();
	}, [load]);

	// ── Credential save ────────────────────────────────────────────────────
	const handleConnectGroq = async () => {
		if (!apiKey.trim()) {
			setCredSave({
				saving: false,
				saved: false,
				error: "Enter an API key first.",
			});
			return;
		}
		setCredSave({ saving: true, saved: false, error: null });
		try {
			const res = await fetch("/api/settings/groq", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ apiKey: apiKey.trim() }),
			});
			const body = (await res.json()) as CredState & { error?: string };
			if (!res.ok) {
				setCredSave({
					saving: false,
					saved: false,
					error: body.error ?? "Save failed.",
				});
			} else {
				setCred({ configured: true, maskedKey: body.maskedKey });
				setApiKey("");
				setCredSave({ saving: false, saved: true, error: null });
			}
		} catch {
			setCredSave({
				saving: false,
				saved: false,
				error: "Network error — retry.",
			});
		}
	};

	// ── STT config save ────────────────────────────────────────────────────
	const handleSaveStt = async (overridePrompt?: string) => {
		setSttSave({ saving: true, saved: false, error: null });
		const payload: SttConfig = {
			...config,
			system_prompt: overridePrompt ?? promptDraft,
		};
		try {
			const res = await fetch("/api/settings/stt", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(payload),
			});
			const body = (await res.json()) as { success?: boolean; error?: string };
			if (!res.ok || !body.success) {
				setSttSave({
					saving: false,
					saved: false,
					error: body.error ?? "Save failed.",
				});
			} else {
				setConfig(payload);
				setPromptDraft(payload.system_prompt);
				setPromptDirty(false);
				setSttSave({ saving: false, saved: true, error: null });
			}
		} catch {
			setSttSave({
				saving: false,
				saved: false,
				error: "Network error — retry.",
			});
		}
	};

	const handleToggleEnabled = (val: boolean) => {
		const next = { ...config, enabled: val };
		setConfig(next);
		// Auto-save the enabled toggle immediately with error feedback
		void (async () => {
			setSttSave({ saving: true, saved: false, error: null });
			try {
				const res = await fetch("/api/settings/stt", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ ...next, system_prompt: promptDraft }),
				});
				if (!res.ok) {
					const body = (await res.json().catch(() => ({}))) as {
						error?: string;
					};
					// Rollback optimistic update
					setConfig(config);
					setSttSave({
						saving: false,
						saved: false,
						error: body.error ?? "Failed to save",
					});
				} else {
					setSttSave({ saving: false, saved: true, error: null });
				}
			} catch {
				// Rollback optimistic update
				setConfig(config);
				setSttSave({
					saving: false,
					saved: false,
					error: "Network error — retry",
				});
			}
		})();
	};

	const handleTogglePostProcessing = (val: boolean) => {
		setConfig((c) => ({
			...c,
			post_processing_enabled: val,
			// Reset model when disabling
			post_processing_provider: val
				? (c.post_processing_provider ?? "openrouter")
				: null,
			post_processing_model: val
				? (c.post_processing_model ?? "~google/gemini-flash-latest")
				: null,
		}));
	};

	const handleProviderChange = (provider: string) => {
		const models = modelsForProvider(provider, [...POST_PROCESSING_PROVIDERS]);
		setConfig((c) => ({
			...c,
			post_processing_provider: provider,
			post_processing_model: models[0]?.id ?? null,
		}));
	};

	const handleSttProviderChange = (provider: string) => {
		const prov = STT_PROVIDERS.find((p) => p.id === provider);
		setConfig((c) => ({
			...c,
			stt_provider: provider,
			stt_model: prov?.models[0]?.id ?? c.stt_model,
		}));
	};

	const handleBatchEstimate = async () => {
		setBatchState((s) => ({ ...s, loading: true, error: null }));
		try {
			const res = await fetch("/api/settings/stt/batch-retranscribe");
			const body = (await res.json()) as { count?: number; error?: string };
			if (!res.ok) {
				setBatchState((s) => ({
					...s,
					loading: false,
					error: body.error ?? "Failed to estimate",
				}));
				return;
			}
			setBatchState((s) => ({ ...s, loading: false, count: body.count ?? 0 }));
			setBatchConfirm(true);
		} catch {
			setBatchState((s) => ({
				...s,
				loading: false,
				error: "Network error — retry",
			}));
		}
	};

	const handleBatchConfirmSubmit = async () => {
		setBatchState((s) => ({ ...s, submitting: true, error: null }));
		try {
			const res = await fetch("/api/settings/stt/batch-retranscribe", {
				method: "POST",
			});
			const body = (await res.json()) as { queued?: number; error?: string };
			if (!res.ok) {
				setBatchState((s) => ({
					...s,
					submitting: false,
					error: body.error ?? "Failed to queue",
				}));
				return;
			}
			setBatchState((s) => ({
				...s,
				submitting: false,
				queued: body.queued ?? 0,
			}));
		} catch {
			setBatchState((s) => ({
				...s,
				submitting: false,
				error: "Network error — retry",
			}));
		}
	};

	if (loading) {
		return <div className="flex flex-col gap-6 animate-pulse" />;
	}

	const sttModels =
		STT_PROVIDERS.find((p) => p.id === config.stt_provider)?.models ?? [];
	const ppModels = modelsForProvider(config.post_processing_provider, [
		...POST_PROCESSING_PROVIDERS,
	]);

	return (
		<div className="flex flex-col gap-6">
			{/* ── Header ── */}
			<section className="space-y-1">
				<h2 className="text-xl font-semibold tracking-tight">Groq</h2>
				<p className="text-sm text-muted-foreground">
					Ultra-fast Whisper transcription and LLM inference. API keys are
					stored encrypted in Supabase Vault.
				</p>
			</section>

			{/* ── Card 1: API Credential ── */}
			<Card className="border-border/70">
				<CardHeader className="pb-3">
					<div className="flex items-center justify-between gap-3">
						<div className="flex items-center gap-2">
							<span className="size-2.5 rounded-full bg-rose-500 dark:bg-rose-400" />
							<CardTitle className="text-sm font-semibold flex items-center gap-1.5">
								API key
								<FieldInfoTooltip>
									Your Groq API key from console.groq.com/keys. Used for Whisper
									audio transcription of inbound WhatsApp voice messages.
								</FieldInfoTooltip>
							</CardTitle>
						</div>
						{cred.configured ? (
							<Badge
								className="gap-1 bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800"
								variant="outline"
							>
								<CheckCircle2Icon className="size-3" />
								Connected
							</Badge>
						) : (
							<Badge className="text-muted-foreground" variant="outline">
								Not connected
							</Badge>
						)}
					</div>
					<CardDescription className="text-xs">
						Required for Speech-to-Text transcription of inbound audio messages.
					</CardDescription>
				</CardHeader>
				<CardContent className="pt-0">
					{cred.configured && cred.maskedKey ? (
						<p className="mb-3 font-mono text-xs text-muted-foreground">
							{cred.maskedKey}
						</p>
					) : null}
					<FieldGroup>
						<Field>
							<FieldLabel className="sr-only" htmlFor="groq-api-key">
								Groq API key
							</FieldLabel>
							<SecretInput
								autoComplete="off"
								id="groq-api-key"
								onChange={setApiKey}
								placeholder="gsk_..."
								showGenerate={false}
								value={apiKey}
							/>
						</Field>
					</FieldGroup>
					<div className="mt-3 flex items-center justify-between gap-3">
						<p className="text-xs text-muted-foreground">
							{credSave.error ? (
								<span className="text-destructive">{credSave.error}</span>
							) : credSave.saved ? (
								<span className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
									<CheckCircle2Icon className="size-3" />
									Saved successfully
								</span>
							) : null}
						</p>
						<Button
							disabled={credSave.saving || !apiKey.trim()}
							onClick={() => void handleConnectGroq()}
							size="sm"
							type="button"
							variant="secondary"
						>
							<KeyRoundIcon className="size-3" />
							{credSave.saving
								? "Saving…"
								: cred.configured
									? "Update key"
									: "Connect"}
						</Button>
					</div>
				</CardContent>
			</Card>

			{/* ── Card 2: STT Configuration ── */}
			<Card className="border-border/70">
				<CardHeader className="pb-3">
					<div className="flex items-center gap-2">
						<MicIcon className="size-4 text-rose-500 dark:text-rose-400" />
						<CardTitle className="text-base">Speech-to-Text</CardTitle>
					</div>
					<CardDescription>
						Automatically transcribe inbound WhatsApp voice messages. A Groq API
						key is required. Transcripts replace the{" "}
						<code className="text-xs">[audio message]</code> placeholder in the
						inbox.
					</CardDescription>
				</CardHeader>
				<CardContent className="space-y-5">
					{/* Enable toggle */}
					<div className="flex items-center justify-between">
						<div className="space-y-0.5">
							<Label className="text-sm font-medium">
								Enable transcription
							</Label>
							<p className="text-xs text-muted-foreground">
								Transcribe audio messages as they arrive.
								{!cred.configured && (
									<span className="ml-1 text-amber-600 dark:text-amber-400">
										Requires a connected Groq API key above.
									</span>
								)}
							</p>
						</div>
						<Switch
							checked={config.enabled}
							disabled={!cred.configured}
							onCheckedChange={handleToggleEnabled}
						/>
					</div>

					{config.enabled && (
						<>
							<Separator />

							{/* STT provider + model */}
							<div className="grid gap-4 sm:grid-cols-2">
								<Field>
									<FieldLabel htmlFor="stt-provider" className="text-xs">
										Transcription provider
									</FieldLabel>
									<Select
										value={config.stt_provider}
										onValueChange={handleSttProviderChange}
									>
										<SelectTrigger id="stt-provider" className="w-full">
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											{STT_PROVIDERS.map((p) => (
												<SelectItem key={p.id} value={p.id}>
													{p.label}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
								</Field>

								<Field>
									<FieldLabel htmlFor="stt-model" className="text-xs">
										Transcription model
									</FieldLabel>
									<Select
										value={config.stt_model}
										onValueChange={(v) =>
											setConfig((c) => ({ ...c, stt_model: v }))
										}
									>
										<SelectTrigger id="stt-model" className="w-full">
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											{sttModels.map((m) => (
												<SelectItem key={m.id} value={m.id}>
													{m.label}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
								</Field>
							</div>

							{/* Default locale */}
							<Field>
								<FieldLabel
									htmlFor="stt-locale"
									className="text-xs flex items-center gap-1"
								>
									Default language
									<FieldInfoTooltip>
										Setting a language hint significantly improves transcription
										accuracy — Whisper skips the auto-detection step and goes
										straight to decoding. Choose the primary language your
										customers use. Leave as Auto-detect for multilingual
										workspaces.
									</FieldInfoTooltip>
								</FieldLabel>
								<Select
									value={config.default_locale ?? ""}
									onValueChange={(v) =>
										setConfig((c) => ({
											...c,
											default_locale: v === "" ? null : v,
										}))
									}
								>
									<SelectTrigger id="stt-locale" className="w-full sm:w-64">
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										{LOCALE_OPTIONS.map((l) => (
											<SelectItem key={l.code} value={l.code}>
												{l.label}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							</Field>

							<Separator />

							{/* Post-processing toggle */}
							<div className="flex items-center justify-between">
								<div className="space-y-0.5">
									<Label className="text-sm font-medium">
										Post-processing (LLM correction)
									</Label>
									<p className="text-xs text-muted-foreground">
										Run a second pass through an LLM to correct proper nouns,
										grammar, and domain-specific terms. Requires a configured
										LLM provider.
									</p>
								</div>
								<Switch
									checked={config.post_processing_enabled}
									onCheckedChange={handleTogglePostProcessing}
								/>
							</div>

							{config.post_processing_enabled && (
								<div className="grid gap-4 sm:grid-cols-2">
									<Field>
										<FieldLabel htmlFor="pp-provider" className="text-xs">
											Inference provider
										</FieldLabel>
										<Select
											value={config.post_processing_provider ?? "openai"}
											onValueChange={handleProviderChange}
										>
											<SelectTrigger id="pp-provider" className="w-full">
												<SelectValue />
											</SelectTrigger>
											<SelectContent>
												{POST_PROCESSING_PROVIDERS.map((p) => (
													<SelectItem key={p.id} value={p.id}>
														{p.label}
													</SelectItem>
												))}
											</SelectContent>
										</Select>
									</Field>

									<Field>
										<FieldLabel
											htmlFor="pp-model"
											className="text-xs flex items-center gap-1"
										>
											Inference model
											<FieldInfoTooltip>
												Models prefixed with ~ are OpenRouter family tags — they
												always resolve to the newest model in that family so
												your transcription quality improves automatically as new
												models release.
											</FieldInfoTooltip>
										</FieldLabel>
										<Select
											value={
												config.post_processing_model ?? ppModels[0]?.id ?? ""
											}
											onValueChange={(v) =>
												setConfig((c) => ({ ...c, post_processing_model: v }))
											}
										>
											<SelectTrigger id="pp-model" className="w-full">
												<SelectValue />
											</SelectTrigger>
											<SelectContent>
												{ppModels.map((m) => (
													<SelectItem key={m.id} value={m.id}>
														{m.label}
													</SelectItem>
												))}
											</SelectContent>
										</Select>
									</Field>
								</div>
							)}

							{/* System prompt — shown only when post-processing is on */}
							{config.post_processing_enabled && (
								<>
									<Separator />
									<Field>
										<FieldLabel
											htmlFor="stt-system-prompt"
											className="text-xs flex items-center gap-1"
										>
											Correction system prompt
											<FieldInfoTooltip>
												This prompt guides the LLM correction pass. Append
												domain-specific proper nouns, product names, and
												technical terms to improve accuracy — for example:{" "}
												<em>
													&ldquo;Proper nouns in this context include:
													Switchbord, WhatsApp Business, Meta.&rdquo;
												</em>
											</FieldInfoTooltip>
										</FieldLabel>
										<Textarea
											id="stt-system-prompt"
											className="min-h-[120px] font-mono text-xs resize-y"
											placeholder={DEFAULT_STT_SYSTEM_PROMPT}
											value={promptDraft}
											onChange={(e) => {
												setPromptDraft(e.target.value);
												setPromptDirty(e.target.value !== config.system_prompt);
											}}
										/>
										<div className="flex items-center justify-between gap-2 pt-1">
											<div className="flex gap-2">
												<Button
													size="sm"
													type="button"
													variant="outline"
													onClick={() => {
														setPromptDraft(DEFAULT_STT_SYSTEM_PROMPT);
														setPromptDirty(
															DEFAULT_STT_SYSTEM_PROMPT !==
																config.system_prompt,
														);
													}}
												>
													<RotateCcwIcon className="size-3" />
													Default
												</Button>
												<Button
													size="sm"
													type="button"
													variant="outline"
													onClick={() => {
														setPromptDraft("");
														setPromptDirty("" !== config.system_prompt);
													}}
												>
													<Trash2Icon className="size-3" />
													Clear
												</Button>
											</div>
											<Button
												size="sm"
												type="button"
												variant="secondary"
												disabled={sttSave.saving || !promptDirty}
												onClick={() => void handleSaveStt(promptDraft)}
											>
												{sttSave.saving ? "Saving…" : "Save prompt"}
											</Button>
										</div>
									</Field>
								</>
							)}

							<Separator />

							{/* Main save button for non-prompt settings */}
							<div className="flex items-center justify-between gap-3">
								<p className="text-xs text-muted-foreground">
									{sttSave.error ? (
										<span className="text-destructive">{sttSave.error}</span>
									) : sttSave.saved ? (
										<span className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
											<CheckCircle2Icon className="size-3" />
											Settings saved
										</span>
									) : null}
								</p>
								<Button
									disabled={sttSave.saving}
									onClick={() => void handleSaveStt()}
									size="sm"
									type="button"
									variant="secondary"
								>
									{sttSave.saving ? "Saving…" : "Save settings"}
								</Button>
							</div>

							<Separator />
							<div className="space-y-3">
								<div className="space-y-0.5">
									<Label className="text-sm font-medium flex items-center gap-1.5">
										Re-transcribe existing messages
										<FieldInfoTooltip>
											Queues transcription jobs for all audio messages in this
											workspace that have not yet been transcribed. Uses your
											current STT settings. Each message costs approximately
											$0.001–$0.003.
										</FieldInfoTooltip>
									</Label>
									<p className="text-xs text-muted-foreground">
										Useful after first enabling transcription or changing STT
										settings.
									</p>
								</div>
								{!batchConfirm ? (
									<Button
										size="sm"
										type="button"
										variant="outline"
										disabled={batchState.loading || !cred.configured}
										onClick={() => void handleBatchEstimate()}
									>
										<RotateCcwIcon className="size-3" />
										{batchState.loading
											? "Estimating…"
											: "Re-transcribe audio messages"}
									</Button>
								) : (
									<div className="rounded-lg border border-amber-200 bg-amber-50 p-3 space-y-2 dark:border-amber-800 dark:bg-amber-950/30">
										<p className="text-sm font-medium text-amber-900 dark:text-amber-200">
											Confirm batch re-transcription
										</p>
										<p className="text-xs text-amber-800 dark:text-amber-300">
											{batchState.count} audio message
											{batchState.count !== 1 ? "s" : ""} found without
											transcripts. Estimated cost:{" "}
											<strong>
												${((batchState.count ?? 0) * 0.002).toFixed(3)}
											</strong>{" "}
											at ~$0.002/message. This runs in the background and may
											take several minutes.
										</p>
										<div className="flex gap-2">
											<Button
												size="sm"
												type="button"
												variant="secondary"
												disabled={batchState.submitting}
												onClick={() => void handleBatchConfirmSubmit()}
											>
												{batchState.submitting
													? "Queuing…"
													: `Transcribe ${batchState.count} message${batchState.count !== 1 ? "s" : ""}`}
											</Button>
											<Button
												size="sm"
												type="button"
												variant="ghost"
												onClick={() => setBatchConfirm(false)}
											>
												Cancel
											</Button>
										</div>
										{batchState.queued !== null && (
											<p className="text-xs text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
												<CheckCircle2Icon className="size-3" />
												{batchState.queued} jobs queued. Transcription running
												in the background.
											</p>
										)}
										{batchState.error && (
											<p className="text-xs text-destructive">
												{batchState.error}
											</p>
										)}
									</div>
								)}
							</div>
						</>
					)}
				</CardContent>
			</Card>
		</div>
	);
};
