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
	FieldDescription,
	FieldGroup,
	FieldLabel,
} from "@repo/design-system/components/ui/field";
import { FieldInfoTooltip } from "@repo/design-system/components/ui/field-info-tooltip";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@repo/design-system/components/ui/select";
import { Separator } from "@repo/design-system/components/ui/separator";
import { Switch } from "@repo/design-system/components/ui/switch";
import {
	Tabs,
	TabsContent,
	TabsList,
	TabsTrigger,
} from "@repo/design-system/components/ui/tabs";
import { Textarea } from "@repo/design-system/components/ui/textarea";
import {
	CheckCircle2Icon,
	MicIcon,
	RotateCcwIcon,
	SparklesIcon,
	Trash2Icon,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import {
	DEFAULT_STT_CONFIG,
	DEFAULT_STT_SYSTEM_PROMPT,
	LOCALE_OPTIONS,
	modelsForStage2Provider,
	modelsForSttProvider,
	normalizeSttConfig,
	STAGE2_PROVIDER_OPTIONS,
	STT_PROVIDER_OPTIONS,
	type Stage2ProviderId,
	type SttConfig,
	type SttProviderId,
	THINKING_LEVEL_LABELS,
	THINKING_LEVELS,
	type ThinkingLevel,
} from "@/lib/stt-settings";

type SaveState = {
	readonly saving: boolean;
	readonly saved: boolean;
	readonly error: string | null;
};

type BatchState = {
	readonly loading: boolean;
	readonly submitting: boolean;
	readonly count: number | null;
	readonly queued: number | null;
	readonly error: string | null;
};

const initialSaveState: SaveState = {
	saving: false,
	saved: false,
	error: null,
};

const initialBatchState: BatchState = {
	loading: false,
	submitting: false,
	count: null,
	queued: null,
	error: null,
};

const parseError = async (res: Response, fallback: string) => {
	const body = (await res.json().catch(() => ({}))) as { error?: string };
	return body.error ?? fallback;
};

const ensureValidSttModel = (
	provider: SttProviderId,
	candidate: string,
): string => {
	const models = modelsForSttProvider(provider);
	return models.some((model) => model.id === candidate)
		? candidate
		: (models[0]?.id ?? DEFAULT_STT_CONFIG.stt_model);
};

const ensureValidStage2Model = (
	provider: Stage2ProviderId | null,
	candidate: string | null,
): string | null => {
	const models = modelsForStage2Provider(provider);
	return candidate && models.some((model) => model.id === candidate)
		? candidate
		: (models[0]?.id ?? null);
};

export const SttSettingsPanel = () => {
	const [config, setConfig] = useState<SttConfig>(DEFAULT_STT_CONFIG);
	const [loading, setLoading] = useState(true);
	const [saveState, setSaveState] = useState<SaveState>(initialSaveState);
	const [promptDraft, setPromptDraft] = useState(DEFAULT_STT_SYSTEM_PROMPT);
	const [promptDirty, setPromptDirty] = useState(false);
	const [batchConfirm, setBatchConfirm] = useState(false);
	const [batchState, setBatchState] = useState<BatchState>(initialBatchState);

	const load = useCallback(async () => {
		try {
			const res = await fetch("/api/settings/stt");
			if (!res.ok) return;
			const body = (await res.json()) as { config?: unknown };
			const next = normalizeSttConfig(body.config ?? DEFAULT_STT_CONFIG);
			setConfig(next);
			setPromptDraft(next.system_prompt);
			setPromptDirty(false);
		} catch {
			// Keep defaults; the save action will surface concrete errors.
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		void load();
	}, [load]);

	const saveConfig = useCallback(async (nextConfig: SttConfig) => {
		const normalized = normalizeSttConfig(nextConfig);
		setSaveState({ saving: true, saved: false, error: null });
		try {
			const res = await fetch("/api/settings/stt", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(normalized),
			});
			if (!res.ok) {
				throw new Error(await parseError(res, "stt_config_save_failed"));
			}
			setConfig(normalized);
			setPromptDraft(normalized.system_prompt);
			setPromptDirty(false);
			setSaveState({ saving: false, saved: true, error: null });
			return true;
		} catch (error) {
			setSaveState({
				saving: false,
				saved: false,
				error:
					error instanceof Error ? error.message : "stt_config_save_failed",
			});
			return false;
		}
	}, []);

	const updateConfig = (patch: Partial<SttConfig>) => {
		setConfig((current) => normalizeSttConfig({ ...current, ...patch }));
		setSaveState(initialSaveState);
	};

	const toggleEnabled = (enabled: boolean) => {
		const previous = config;
		const next = normalizeSttConfig({ ...config, enabled });
		setConfig(next);
		void saveConfig(next).then((ok) => {
			if (!ok) setConfig(previous);
		});
	};

	const handleSttProviderChange = (provider: SttProviderId) => {
		updateConfig({
			stt_provider: provider,
			stt_model: ensureValidSttModel(provider, config.stt_model),
		});
	};

	const handleStage2ProviderChange = (provider: Stage2ProviderId) => {
		updateConfig({
			post_processing_provider: provider,
			post_processing_model: ensureValidStage2Model(
				provider,
				config.post_processing_model,
			),
		});
	};

	const handleBatchEstimate = async () => {
		setBatchState((current) => ({ ...current, loading: true, error: null }));
		try {
			const res = await fetch("/api/settings/stt/batch-retranscribe");
			const body = (await res.json().catch(() => ({}))) as {
				count?: number;
				error?: string;
			};
			if (!res.ok) {
				setBatchState((current) => ({
					...current,
					loading: false,
					error: body.error ?? "batch_estimate_failed",
				}));
				return;
			}
			setBatchState((current) => ({
				...current,
				loading: false,
				count: body.count ?? 0,
				queued: null,
			}));
			setBatchConfirm(true);
		} catch {
			setBatchState((current) => ({
				...current,
				loading: false,
				error: "Network error — retry",
			}));
		}
	};

	const handleBatchConfirmSubmit = async () => {
		setBatchState((current) => ({ ...current, submitting: true, error: null }));
		try {
			const res = await fetch("/api/settings/stt/batch-retranscribe", {
				method: "POST",
			});
			const body = (await res.json().catch(() => ({}))) as {
				queued?: number;
				error?: string;
			};
			if (!res.ok) {
				setBatchState((current) => ({
					...current,
					submitting: false,
					error: body.error ?? "batch_transcribe_failed",
				}));
				return;
			}
			setBatchState((current) => ({
				...current,
				submitting: false,
				queued: body.queued ?? 0,
			}));
		} catch {
			setBatchState((current) => ({
				...current,
				submitting: false,
				error: "Network error — retry",
			}));
		}
	};

	if (loading) {
		return (
			<div className="min-h-48 animate-pulse rounded-xl border border-border/70" />
		);
	}

	const sttModels = modelsForSttProvider(config.stt_provider);
	const stage2Models = modelsForStage2Provider(config.post_processing_provider);
	const selectedStage2Model = stage2Models.find(
		(model) => model.id === config.post_processing_model,
	);

	return (
		<Card
			className="border-border/70"
			data-testid="stt-settings-card"
			id="speech-to-text"
		>
			<CardHeader>
				<div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
					<div className="space-y-1">
						<CardTitle className="flex items-center gap-2 text-base font-semibold tracking-tight">
							<MicIcon className="size-4 text-primary" />
							Speech-to-Text
						</CardTitle>
						<CardDescription>
							Transcribe WhatsApp audio messages, optionally run a second
							correction pass, and queue backfills for existing voice notes.
						</CardDescription>
					</div>
					<div className="flex items-center gap-3">
						{config.enabled ? (
							<Badge
								className="gap-1 border-emerald-500/20 bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300"
								variant="secondary"
							>
								<CheckCircle2Icon className="size-3" />
								Active
							</Badge>
						) : (
							<Badge className="text-muted-foreground" variant="outline">
								Inactive
							</Badge>
						)}
						<Switch
							aria-label="Activate transcription"
							checked={config.enabled}
							onCheckedChange={toggleEnabled}
						/>
					</div>
				</div>
			</CardHeader>
			<CardContent>
				<Tabs defaultValue="stage1" className="space-y-6">
					<TabsList className="grid w-full grid-cols-3">
						<TabsTrigger value="stage1">Transcription</TabsTrigger>
						<TabsTrigger value="stage2">Stage 2</TabsTrigger>
						<TabsTrigger value="backfill">Backfill</TabsTrigger>
					</TabsList>

					<TabsContent value="stage1" className="space-y-5">
						<FieldGroup>
							<div className="grid gap-4 sm:grid-cols-2">
								<Field>
									<FieldLabel htmlFor="stt-provider">Provider</FieldLabel>
									<Select
										value={config.stt_provider}
										onValueChange={(value) =>
											handleSttProviderChange(value as SttProviderId)
										}
									>
										<SelectTrigger id="stt-provider" className="w-full">
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											{STT_PROVIDER_OPTIONS.map((provider) => (
												<SelectItem key={provider.id} value={provider.id}>
													{provider.label}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
									<FieldDescription>
										{
											STT_PROVIDER_OPTIONS.find(
												(provider) => provider.id === config.stt_provider,
											)?.description
										}
									</FieldDescription>
								</Field>

								<Field>
									<FieldLabel htmlFor="stt-model">STT model</FieldLabel>
									<Select
										value={ensureValidSttModel(
											config.stt_provider,
											config.stt_model,
										)}
										onValueChange={(value) =>
											updateConfig({ stt_model: value })
										}
									>
										<SelectTrigger id="stt-model" className="w-full">
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											{sttModels.map((model) => (
												<SelectItem key={model.id} value={model.id}>
													{model.label}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
									<FieldDescription>
										Only speech-to-text/audio-capable models are shown.
									</FieldDescription>
								</Field>
							</div>

							<Field>
								<FieldLabel
									htmlFor="stt-language"
									className="flex items-center gap-1"
								>
									Language
									<FieldInfoTooltip>
										Set a language hint when most customer voice notes use one
										language. Leave Auto-detect for multilingual workspaces.
									</FieldInfoTooltip>
								</FieldLabel>
								<Select
									value={config.default_locale ?? "auto"}
									onValueChange={(value) =>
										updateConfig({
											default_locale: value === "auto" ? null : value,
										})
									}
								>
									<SelectTrigger id="stt-language" className="w-full sm:w-72">
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										{LOCALE_OPTIONS.map((locale) => (
											<SelectItem key={locale.code} value={locale.code}>
												{locale.label}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							</Field>
						</FieldGroup>
					</TabsContent>

					<TabsContent value="stage2" className="space-y-5">
						<div className="flex items-center justify-between gap-4 rounded-lg border border-border/70 p-4">
							<div className="space-y-0.5">
								<p className="flex items-center gap-2 text-sm font-medium">
									<SparklesIcon className="size-4 text-primary" />
									Stage 2 correction
								</p>
								<p className="text-xs text-muted-foreground">
									Run a second LLM pass for punctuation, proper nouns, and
									domain-specific terms.
								</p>
							</div>
							<Switch
								aria-label="Activate Stage 2 correction"
								checked={config.post_processing_enabled}
								onCheckedChange={(checked) =>
									updateConfig({ post_processing_enabled: checked })
								}
							/>
						</div>

						{config.post_processing_enabled ? (
							<>
								<div className="grid gap-4 sm:grid-cols-3">
									<Field>
										<FieldLabel htmlFor="stage2-provider">Provider</FieldLabel>
										<Select
											value={config.post_processing_provider ?? "openrouter"}
											onValueChange={(value) =>
												handleStage2ProviderChange(value as Stage2ProviderId)
											}
										>
											<SelectTrigger id="stage2-provider" className="w-full">
												<SelectValue />
											</SelectTrigger>
											<SelectContent>
												{STAGE2_PROVIDER_OPTIONS.map((provider) => (
													<SelectItem key={provider.id} value={provider.id}>
														{provider.label}
													</SelectItem>
												))}
											</SelectContent>
										</Select>
									</Field>

									<Field>
										<FieldLabel htmlFor="stage2-model">Model</FieldLabel>
										<Select
											value={
												ensureValidStage2Model(
													config.post_processing_provider,
													config.post_processing_model,
												) ?? undefined
											}
											onValueChange={(value) =>
												updateConfig({ post_processing_model: value })
											}
										>
											<SelectTrigger id="stage2-model" className="w-full">
												<SelectValue />
											</SelectTrigger>
											<SelectContent>
												{stage2Models.map((model) => (
													<SelectItem key={model.id} value={model.id}>
														{model.label}
													</SelectItem>
												))}
											</SelectContent>
										</Select>
									</Field>

									<Field>
										<FieldLabel htmlFor="stage2-reasoning">
											Reasoning
										</FieldLabel>
										<Select
											value={config.post_processing_reasoning}
											onValueChange={(value) =>
												updateConfig({
													post_processing_reasoning: value as ThinkingLevel,
												})
											}
										>
											<SelectTrigger id="stage2-reasoning" className="w-full">
												<SelectValue />
											</SelectTrigger>
											<SelectContent>
												{THINKING_LEVELS.map((level) => (
													<SelectItem key={level} value={level}>
														{THINKING_LEVEL_LABELS[level]}
													</SelectItem>
												))}
											</SelectContent>
										</Select>
										<FieldDescription>
											{selectedStage2Model?.reasoning
												? "Sent to reasoning-capable models where supported."
												: "Ignored by models that do not expose reasoning controls."}
										</FieldDescription>
									</Field>
								</div>

								<Field>
									<FieldLabel
										htmlFor="stage2-system-prompt"
										className="flex items-center gap-1"
									>
										System prompt
										<FieldInfoTooltip>
											Append workspace-specific proper nouns, product names, and
											spelling rules. The model must return only the corrected
											transcript.
										</FieldInfoTooltip>
									</FieldLabel>
									<Textarea
										id="stage2-system-prompt"
										className="min-h-36 resize-y font-mono text-xs"
										value={promptDraft}
										onChange={(event) => {
											setPromptDraft(event.target.value);
											setPromptDirty(
												event.target.value !== config.system_prompt,
											);
										}}
									/>
									<div className="flex flex-col gap-3 pt-2 sm:flex-row sm:items-center sm:justify-between">
										<div className="flex gap-2">
											<Button
												size="sm"
												type="button"
												variant="outline"
												onClick={() => {
													setPromptDraft(DEFAULT_STT_SYSTEM_PROMPT);
													setPromptDirty(
														DEFAULT_STT_SYSTEM_PROMPT !== config.system_prompt,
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
													setPromptDirty(config.system_prompt !== "");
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
											disabled={saveState.saving || !promptDirty}
											onClick={() =>
												void saveConfig({
													...config,
													system_prompt: promptDraft,
												})
											}
										>
											{saveState.saving ? "Saving…" : "Save prompt"}
										</Button>
									</div>
								</Field>
							</>
						) : null}
					</TabsContent>

					<TabsContent value="backfill" className="space-y-4">
						<div className="space-y-1">
							<p className="text-sm font-medium">Backfill transcriptions</p>
							<p className="text-sm text-muted-foreground">
								Queue background jobs for existing audio messages that do not
								yet have a transcript. Batch jobs use low urgency so they do not
								block operator sends.
							</p>
						</div>
						{!batchConfirm ? (
							<Button
								size="sm"
								type="button"
								variant="outline"
								disabled={batchState.loading}
								onClick={() => void handleBatchEstimate()}
							>
								<RotateCcwIcon className="size-3" />
								{batchState.loading
									? "Estimating…"
									: "Backfill existing audio messages"}
							</Button>
						) : (
							<div className="rounded-lg border border-border/70 p-4">
								<p className="text-sm font-medium">
									{batchState.count ?? 0} audio message
									{batchState.count === 1 ? "" : "s"} found
								</p>
								<p className="mt-1 text-xs text-muted-foreground">
									Estimated cost: $
									{((batchState.count ?? 0) * 0.002).toFixed(3)} at roughly
									$0.002/message.
								</p>
								<div className="mt-3 flex flex-wrap gap-2">
									<Button
										size="sm"
										type="button"
										variant="secondary"
										disabled={
											batchState.submitting || (batchState.count ?? 0) === 0
										}
										onClick={() => void handleBatchConfirmSubmit()}
									>
										{batchState.submitting ? "Queuing…" : "Queue backfill"}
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
							</div>
						)}
						{batchState.queued !== null ? (
							<p className="flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400">
								<CheckCircle2Icon className="size-3" />
								{batchState.queued} transcription jobs queued.
							</p>
						) : null}
						{batchState.error ? (
							<p className="text-xs text-destructive">{batchState.error}</p>
						) : null}
					</TabsContent>
				</Tabs>

				<Separator className="my-6" />
				<div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
					<p className="text-xs text-muted-foreground">
						{saveState.error ? (
							<span className="text-destructive">{saveState.error}</span>
						) : saveState.saved ? (
							<span className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
								<CheckCircle2Icon className="size-3" />
								Settings saved
							</span>
						) : (
							"Save after changing provider, model, language, or Stage 2 options."
						)}
					</p>
					<Button
						type="button"
						disabled={saveState.saving}
						onClick={() =>
							void saveConfig({
								...config,
								system_prompt: promptDraft,
							})
						}
					>
						{saveState.saving ? "Saving…" : "Save STT settings"}
					</Button>
				</div>
			</CardContent>
		</Card>
	);
};
