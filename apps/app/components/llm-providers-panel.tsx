"use client";

import { SkeletonSettingsCard } from "@repo/design-system/components/skeleton-primitives";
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
	FieldSet,
} from "@repo/design-system/components/ui/field";
import { FieldInfoTooltip } from "@repo/design-system/components/ui/field-info-tooltip";
import { Input } from "@repo/design-system/components/ui/input";
import { Label } from "@repo/design-system/components/ui/label";
import {
	RadioGroup,
	RadioGroupItem,
} from "@repo/design-system/components/ui/radio-group";
import { SecretInput } from "@repo/design-system/components/ui/secret-input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@repo/design-system/components/ui/select";
import { Switch } from "@repo/design-system/components/ui/switch";
import {
	ActivityIcon,
	CheckCircle2Icon,
	CircleIcon,
	KeyRoundIcon,
	ServerIcon,
	ShieldIcon,
	WifiIcon,
} from "lucide-react";
import { useCallback, useEffect, useState, useTransition } from "react";
import { SttSettingsPanel } from "./stt-settings-panel";

type LlmProviderId = "openai" | "anthropic" | "openrouter" | "groq";

type LlmProviderStatus = {
	readonly id: LlmProviderId;
	readonly label: string;
	readonly configured: boolean;
	readonly maskedKey?: string;
	readonly validationStatus: "unknown" | "valid" | "invalid";
};

type LlmProviderConfig = {
	readonly provider: string;
	readonly is_enabled: boolean;
	readonly workflow_model: string | null;
	readonly conversation_model: string | null;
	readonly total_tokens_used: number;
	readonly total_requests: number;
	readonly estimated_spend_usd: number;
	readonly last_used_at: string | null;
};

type ProviderSaveState = {
	readonly saving: boolean;
	readonly saved: boolean;
	readonly error: string | null;
};

type SelfHostedSaveState = {
	saving: boolean;
	saved: boolean;
	error: string | null;
	testResult: string | null;
	testing: boolean;
};

const initialSaveState: ProviderSaveState = {
	saving: false,
	saved: false,
	error: null,
};

const initialSelfHostedState: SelfHostedSaveState = {
	saving: false,
	saved: false,
	error: null,
	testResult: null,
	testing: false,
};

const providerDefs: ReadonlyArray<{
	readonly id: LlmProviderId;
	readonly label: string;
	readonly secretKind: string;
	readonly placeholder: string;
	readonly colorClass: string;
	readonly description: string;
	readonly tooltip: string;
}> = [
	{
		id: "openai",
		label: "OpenAI",
		secretKind: "openai-api-key",
		placeholder: "sk-...",
		colorClass: "text-green-600 dark:text-green-400",
		description: "GPT-4o, o1, o3-mini and more. Best for structured outputs.",
		tooltip:
			"Your OpenAI API key from platform.openai.com/api-keys. Used for GPT-4o and other OpenAI models in Margaret.",
	},
	{
		id: "anthropic",
		label: "Anthropic",
		secretKind: "anthropic-api-key",
		placeholder: "sk-ant-...",
		colorClass: "text-orange-500 dark:text-orange-400",
		description: "Claude 3.5/4 — best for reasoning and long context.",
		tooltip:
			"Your Anthropic API key from console.anthropic.com. Used for Claude models in Margaret.",
	},
	{
		id: "openrouter",
		label: "OpenRouter",
		secretKind: "openrouter-api-key",
		placeholder: "sk-or-...",
		colorClass: "text-purple-600 dark:text-purple-400",
		description: "Access 300+ models via a single API key. Pay per token.",
		tooltip:
			"Your OpenRouter API key from openrouter.ai/keys. Provides access to 200+ models through a single key.",
	},
	{
		id: "groq",
		label: "Groq",
		secretKind: "groq-api-key",
		placeholder: "gsk_...",
		colorClass: "text-rose-600 dark:text-rose-400",
		description: "Fast Whisper STT and low-latency correction models.",
		tooltip:
			"Your Groq API key from console.groq.com/keys. Used for Groq-hosted Whisper transcription and optional correction models.",
	},
];

const modelOptions: ReadonlyArray<{
	readonly value: string;
	readonly label: string;
	readonly tier: "premium" | "standard" | "fast";
}> = [
	{
		value: "anthropic/claude-opus-4-5",
		label: "Claude Opus 4.5 (Anthropic)",
		tier: "premium",
	},
	{
		value: "anthropic/claude-sonnet-4-5",
		label: "Claude Sonnet 4.5 (Anthropic)",
		tier: "standard",
	},
	{
		value: "anthropic/claude-haiku-3-5",
		label: "Claude Haiku 3.5 (Anthropic)",
		tier: "fast",
	},
	{
		value: "openai/gpt-4o",
		label: "GPT-4o (OpenAI)",
		tier: "standard",
	},
	{
		value: "openai/gpt-4o-mini",
		label: "GPT-4o Mini (OpenAI)",
		tier: "fast",
	},
	{
		value: "openai/o1",
		label: "o1 (OpenAI)",
		tier: "premium",
	},
	{
		value: "openrouter/auto",
		label: "Auto (OpenRouter best)",
		tier: "standard",
	},
];

const tierBadge = (tier: string) => {
	switch (tier) {
		case "premium":
			return "bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-950/30 dark:text-purple-400 dark:border-purple-800";
		case "fast":
			return "bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/30 dark:text-blue-400 dark:border-blue-800";
		default:
			return "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800";
	}
};

const friendlyError = (code: string) => {
	switch (code) {
		case "workspace_secret_store_unavailable":
		case "supabase_db_url_missing":
			return "Secret storage unavailable — configure SUPABASE_DB_URL and retry.";
		case "unauthenticated":
			return "Session expired. Sign in again.";
		case "forbidden":
			return "You don't have permission to manage secrets for this workspace.";
		default:
			return `Unable to save (${code}). Retry or check runtime status.`;
	}
};

const totalUsageStats = (configs: readonly LlmProviderConfig[]) => ({
	requests: configs.reduce((sum, c) => sum + (c.total_requests ?? 0), 0),
	tokens: configs.reduce((sum, c) => sum + (c.total_tokens_used ?? 0), 0),
	spend: configs.reduce(
		(sum, c) => sum + Number(c.estimated_spend_usd ?? 0),
		0,
	),
});

export const LlmProvidersPanel = () => {
	const [providers, setProviders] = useState<readonly LlmProviderStatus[]>([]);
	const [configs, setConfigs] = useState<readonly LlmProviderConfig[]>([]);
	const [loading, setLoading] = useState(true);

	// Per-provider key input values
	const [formValues, setFormValues] = useState<Record<LlmProviderId, string>>({
		openai: "",
		anthropic: "",
		openrouter: "",
		groq: "",
	});

	// Per-provider save states
	const [saveStates, setSaveStates] = useState<
		Record<LlmProviderId, ProviderSaveState>
	>({
		openai: initialSaveState,
		anthropic: initialSaveState,
		openrouter: initialSaveState,
		groq: initialSaveState,
	});

	// Model selections (global — not per-provider)
	const [workflowModel, setWorkflowModel] = useState(
		"anthropic/claude-sonnet-4-5",
	);
	const [conversationModel, setConversationModel] =
		useState("openai/gpt-4o-mini");
	const [modelSaving, setModelSaving] = useState(false);

	// Ollama state
	const [ollamaBaseUrl, setOllamaBaseUrl] = useState("http://localhost:11434");
	const [ollamaModel, setOllamaModel] = useState("llama3.2");
	const [ollamaState, setOllamaState] = useState<SelfHostedSaveState>(
		initialSelfHostedState,
	);
	const [ollamaModels, setOllamaModels] = useState<string[]>([]);

	// vLLM state
	const [vllmBaseUrl, setVllmBaseUrl] = useState("http://localhost:8000");
	const [vllmModel, setVllmModel] = useState("");
	const [vllmApiKey, setVllmApiKey] = useState("");
	const [vllmState, setVllmState] = useState<SelfHostedSaveState>(
		initialSelfHostedState,
	);
	const [vllmModels, setVllmModels] = useState<string[]>([]);

	// PII pseudonymization state
	const [piiEnabled, setPiiEnabled] = useState(true);
	const [piiLevel, setPiiLevel] = useState<"conservative" | "aggressive">(
		"conservative",
	);
	const [savingPii, setSavingPii] = useState(false);
	const [piiSaveResult, setPiiSaveResult] = useState<{
		success?: boolean;
		error?: string;
	} | null>(null);

	const [, startTransition] = useTransition();

	const loadProviders = useCallback(async () => {
		try {
			const response = await fetch("/api/settings/llm-providers");
			if (!response.ok) return;
			const body = (await response.json()) as {
				providers?: LlmProviderStatus[];
				configs?: LlmProviderConfig[];
			};
			if (body.providers) setProviders(body.providers);
			if (body.configs) {
				setConfigs(body.configs);
				// Restore model selections from saved config if present
				const anyConfig = body.configs[0];
				if (anyConfig?.workflow_model)
					setWorkflowModel(anyConfig.workflow_model);
				if (anyConfig?.conversation_model)
					setConversationModel(anyConfig.conversation_model);
			}
		} catch {
			// Network error — ignore, show empty state
		} finally {
			setLoading(false);
		}
	}, []);

	const loadPiiSettings = useCallback(async () => {
		try {
			const response = await fetch("/api/settings/ai-privacy");
			if (!response.ok) return;
			const body = (await response.json()) as {
				piiPseudonymizationEnabled?: boolean;
				piiLevel?: "conservative" | "aggressive";
			};
			if (typeof body.piiPseudonymizationEnabled === "boolean") {
				setPiiEnabled(body.piiPseudonymizationEnabled);
			}
			if (body.piiLevel) {
				setPiiLevel(body.piiLevel);
			}
		} catch {
			// Non-critical — keep defaults
		}
	}, []);

	useEffect(() => {
		void loadProviders();
		void loadPiiSettings();
	}, [loadProviders, loadPiiSettings]);

	const handleConnect = (id: LlmProviderId) => {
		const value = formValues[id].trim();
		if (!value) {
			setSaveStates((current) => ({
				...current,
				[id]: { saving: false, saved: false, error: "Enter an API key first." },
			}));
			return;
		}

		setSaveStates((current) => ({
			...current,
			[id]: { saving: true, saved: false, error: null },
		}));

		startTransition(() => {
			void fetch("/api/settings/llm-providers", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ provider: id, apiKey: value }),
			})
				.then(async (response) => {
					const body = (await response.json()) as {
						error?: string;
						provider?: LlmProviderStatus;
					};
					if (!response.ok || !body.provider) {
						throw new Error(body.error ?? "llm_provider_save_failed");
					}
					// Update the provider status in local state
					setProviders((current) =>
						current.map((p) => (p.id === id ? (body.provider ?? p) : p)),
					);
					setFormValues((current) => ({ ...current, [id]: "" }));
					setSaveStates((current) => ({
						...current,
						[id]: { saving: false, saved: true, error: null },
					}));
				})
				.catch((error) => {
					const errorCode =
						error instanceof Error ? error.message : "llm_provider_save_failed";
					setSaveStates((current) => ({
						...current,
						[id]: {
							saving: false,
							saved: false,
							error: friendlyError(errorCode),
						},
					}));
				});
		});
	};

	const handleSaveModels = () => {
		// POST model selections to the llm-providers endpoint (upsert config row)
		// For now, optimistically update UI and make a best-effort POST
		setModelSaving(true);
		void fetch("/api/settings/llm-providers/models", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ workflowModel, conversationModel }),
		}).finally(() => setModelSaving(false));
	};

	const handleTestOllama = async () => {
		setOllamaState((s) => ({
			...s,
			testing: true,
			testResult: null,
			error: null,
		}));
		try {
			const res = await fetch(`/api/settings/llm-providers/test-self-hosted`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ provider: "ollama", baseUrl: ollamaBaseUrl }),
			});
			const body = (await res.json()) as { models?: string[]; error?: string };
			if (!res.ok || body.error) {
				setOllamaState((s) => ({
					...s,
					testing: false,
					testResult: null,
					error: body.error ?? "Connection failed",
				}));
			} else {
				const models = body.models ?? [];
				setOllamaModels(models);
				setOllamaState((s) => ({
					...s,
					testing: false,
					testResult: `Connected — ${models.length} model(s) available`,
					error: null,
				}));
			}
		} catch {
			setOllamaState((s) => ({
				...s,
				testing: false,
				testResult: null,
				error: "Network error — check the Ollama URL",
			}));
		}
	};

	const handleSaveOllama = () => {
		setOllamaState((s) => ({ ...s, saving: true, error: null }));
		void fetch("/api/settings/llm-providers/self-hosted", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				provider: "ollama",
				baseUrl: ollamaBaseUrl,
				model: ollamaModel,
			}),
		})
			.then(async (res) => {
				const body = (await res.json()) as { error?: string };
				if (!res.ok) {
					setOllamaState((s) => ({
						...s,
						saving: false,
						error: body.error ?? "Save failed",
					}));
				} else {
					setOllamaState((s) => ({ ...s, saving: false, saved: true }));
				}
			})
			.catch(() =>
				setOllamaState((s) => ({
					...s,
					saving: false,
					error: "Network error",
				})),
			);
	};

	const handleTestVllm = async () => {
		setVllmState((s) => ({
			...s,
			testing: true,
			testResult: null,
			error: null,
		}));
		try {
			const res = await fetch(`/api/settings/llm-providers/test-self-hosted`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					provider: "vllm",
					baseUrl: vllmBaseUrl,
					apiKey: vllmApiKey || undefined,
				}),
			});
			const body = (await res.json()) as { models?: string[]; error?: string };
			if (!res.ok || body.error) {
				setVllmState((s) => ({
					...s,
					testing: false,
					testResult: null,
					error: body.error ?? "Connection failed",
				}));
			} else {
				const models = body.models ?? [];
				setVllmModels(models);
				setVllmState((s) => ({
					...s,
					testing: false,
					testResult: `Connected — ${models.length} model(s) available`,
					error: null,
				}));
			}
		} catch {
			setVllmState((s) => ({
				...s,
				testing: false,
				testResult: null,
				error: "Network error — check the vLLM URL",
			}));
		}
	};

	const handleSaveVllm = () => {
		if (!vllmModel.trim()) {
			setVllmState((s) => ({ ...s, error: "Enter a model name" }));
			return;
		}
		setVllmState((s) => ({ ...s, saving: true, error: null }));
		void fetch("/api/settings/llm-providers/self-hosted", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				provider: "vllm",
				baseUrl: vllmBaseUrl,
				model: vllmModel,
				apiKey: vllmApiKey || undefined,
			}),
		})
			.then(async (res) => {
				const body = (await res.json()) as { error?: string };
				if (!res.ok) {
					setVllmState((s) => ({
						...s,
						saving: false,
						error: body.error ?? "Save failed",
					}));
				} else {
					setVllmState((s) => ({ ...s, saving: false, saved: true }));
				}
			})
			.catch(() =>
				setVllmState((s) => ({ ...s, saving: false, error: "Network error" })),
			);
	};

	const savePiiSettings = async () => {
		setSavingPii(true);
		setPiiSaveResult(null);
		try {
			const res = await fetch("/api/settings/ai-privacy", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					piiPseudonymizationEnabled: piiEnabled,
					piiLevel,
				}),
			});
			const body = (await res.json()) as {
				success?: boolean;
				error?: string;
				message?: string;
			};
			if (!res.ok) {
				setPiiSaveResult({
					error: body.message ?? body.error ?? "Save failed",
				});
			} else {
				setPiiSaveResult({ success: true });
			}
		} catch {
			setPiiSaveResult({ error: "Network error — retry" });
		} finally {
			setSavingPii(false);
		}
	};

	const stats = totalUsageStats(configs);
	const hasUsage = stats.requests > 0;

	return (
		<div className="flex flex-col gap-6">
			{/* Header */}
			<section className="space-y-1">
				<h2 className="text-xl font-semibold tracking-tight">AI Providers</h2>
				<p className="text-sm text-muted-foreground">
					Connect your LLM provider API keys. Keys are stored encrypted in
					Supabase Vault and never exposed in plaintext.
				</p>
			</section>

			{/* Provider cards */}
			<div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
				{loading
					? providerDefs.map((def) => <SkeletonSettingsCard key={def.id} />)
					: providerDefs.map((def) => {
							const status = providers.find((p) => p.id === def.id);
							const state = saveStates[def.id];
							const isConnected = status?.configured === true || state.saved;

							return (
								<Card className="border-border/70" key={def.id}>
									<CardHeader className="pb-3">
										<div className="flex items-center justify-between gap-3">
											<div className="flex items-center gap-2">
												<CircleIcon
													className={`size-2.5 fill-current ${def.colorClass}`}
												/>
												<CardTitle className="text-sm font-semibold flex items-center gap-1.5">
													{def.label}
													<FieldInfoTooltip>{def.tooltip}</FieldInfoTooltip>
												</CardTitle>
											</div>
											{isConnected ? (
												<Badge
													className="gap-1 bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800"
													variant="outline"
												>
													<CheckCircle2Icon className="size-3" />
													Connected
												</Badge>
											) : (
												<Badge
													className="text-muted-foreground"
													variant="outline"
												>
													Not connected
												</Badge>
											)}
										</div>
										<CardDescription className="text-xs">
											{def.description}
										</CardDescription>
									</CardHeader>
									<CardContent className="pt-0">
										{isConnected && status?.maskedKey ? (
											<p className="mb-3 font-mono text-xs text-muted-foreground">
												{status.maskedKey}
											</p>
										) : null}
										<FieldSet>
											<FieldGroup>
												<Field>
													<FieldLabel className="sr-only" htmlFor={def.id}>
														{def.label} API key
													</FieldLabel>
													<SecretInput
														autoComplete="off"
														id={def.id}
														onChange={(value) =>
															setFormValues((current) => ({
																...current,
																[def.id]: value,
															}))
														}
														placeholder={def.placeholder}
														showGenerate={false}
														value={formValues[def.id]}
													/>
												</Field>
											</FieldGroup>
										</FieldSet>
										<div className="mt-3 flex items-center justify-between gap-3">
											<p className="text-xs text-muted-foreground">
												{state.error ? (
													<span className="text-destructive">
														{state.error}
													</span>
												) : state.saved ? (
													<span className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
														<CheckCircle2Icon className="size-3" />
														Saved successfully
													</span>
												) : null}
											</p>
											<Button
												disabled={state.saving || !formValues[def.id].trim()}
												onClick={() => handleConnect(def.id)}
												size="sm"
												type="button"
												variant="secondary"
											>
												<KeyRoundIcon className="size-3" />
												{state.saving ? "Saving…" : "Connect"}
											</Button>
										</div>
									</CardContent>
								</Card>
							);
						})}
			</div>

			<SttSettingsPanel />

			{/* Self-hosted providers: Ollama + vLLM */}
			<div className="grid gap-4 md:grid-cols-2">
				{/* Ollama */}
				<Card className="border-border/70">
					<CardHeader className="pb-3">
						<div className="flex items-center justify-between gap-3">
							<div className="flex items-center gap-2">
								<ServerIcon className="size-4 text-sky-600 dark:text-sky-400" />
								<CardTitle className="text-sm font-semibold">Ollama</CardTitle>
							</div>
							{ollamaState.saved ? (
								<Badge
									className="gap-1 bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800"
									variant="outline"
								>
									<CheckCircle2Icon className="size-3" />
									Saved
								</Badge>
							) : (
								<Badge className="text-muted-foreground" variant="outline">
									Self-hosted
								</Badge>
							)}
						</div>
						<CardDescription className="text-xs">
							Run open-source models locally. No API key required. Data never
							leaves your infrastructure.
						</CardDescription>
					</CardHeader>
					<CardContent className="pt-0 space-y-3">
						<div className="space-y-1.5">
							<Label htmlFor="ollama-base-url" className="text-xs">
								Base URL
							</Label>
							<Input
								id="ollama-base-url"
								placeholder="http://localhost:11434"
								value={ollamaBaseUrl}
								onChange={(e) => setOllamaBaseUrl(e.target.value)}
							/>
						</div>
						<div className="space-y-1.5">
							<Label htmlFor="ollama-model" className="text-xs">
								Model name
							</Label>
							<Input
								id="ollama-model"
								placeholder="llama3.2"
								value={ollamaModel}
								onChange={(e) => setOllamaModel(e.target.value)}
							/>
							{ollamaModels.length > 0 && (
								<p className="text-xs text-muted-foreground">
									Available: {ollamaModels.slice(0, 5).join(", ")}
									{ollamaModels.length > 5
										? ` +${ollamaModels.length - 5} more`
										: ""}
								</p>
							)}
						</div>
						{ollamaState.error && (
							<p className="text-xs text-destructive">{ollamaState.error}</p>
						)}
						{ollamaState.testResult && (
							<p className="text-xs text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
								<CheckCircle2Icon className="size-3" />
								{ollamaState.testResult}
							</p>
						)}
						<div className="flex gap-2 pt-1">
							<Button
								variant="outline"
								size="sm"
								type="button"
								disabled={ollamaState.testing || !ollamaBaseUrl.trim()}
								onClick={() => void handleTestOllama()}
							>
								<WifiIcon className="size-3" />
								{ollamaState.testing ? "Testing…" : "Test connection"}
							</Button>
							<Button
								variant="secondary"
								size="sm"
								type="button"
								disabled={ollamaState.saving || !ollamaBaseUrl.trim()}
								onClick={handleSaveOllama}
							>
								{ollamaState.saving ? "Saving…" : "Save"}
							</Button>
						</div>
					</CardContent>
				</Card>

				{/* vLLM */}
				<Card className="border-border/70">
					<CardHeader className="pb-3">
						<div className="flex items-center justify-between gap-3">
							<div className="flex items-center gap-2">
								<ServerIcon className="size-4 text-violet-600 dark:text-violet-400" />
								<CardTitle className="text-sm font-semibold">vLLM</CardTitle>
							</div>
							{vllmState.saved ? (
								<Badge
									className="gap-1 bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800"
									variant="outline"
								>
									<CheckCircle2Icon className="size-3" />
									Saved
								</Badge>
							) : (
								<Badge className="text-muted-foreground" variant="outline">
									Self-hosted
								</Badge>
							)}
						</div>
						<CardDescription className="text-xs">
							High-throughput LLM serving. OpenAI-compatible API. Deploy on your
							own GPU infrastructure.
						</CardDescription>
					</CardHeader>
					<CardContent className="pt-0 space-y-3">
						<div className="space-y-1.5">
							<Label htmlFor="vllm-base-url" className="text-xs">
								Endpoint URL
							</Label>
							<Input
								id="vllm-base-url"
								placeholder="http://localhost:8000"
								value={vllmBaseUrl}
								onChange={(e) => setVllmBaseUrl(e.target.value)}
							/>
						</div>
						<div className="space-y-1.5">
							<Label htmlFor="vllm-model" className="text-xs">
								Model name
							</Label>
							<Input
								id="vllm-model"
								placeholder="meta-llama/Llama-3.1-8B-Instruct"
								value={vllmModel}
								onChange={(e) => setVllmModel(e.target.value)}
							/>
							{vllmModels.length > 0 && (
								<p className="text-xs text-muted-foreground">
									Available: {vllmModels.slice(0, 5).join(", ")}
									{vllmModels.length > 5
										? ` +${vllmModels.length - 5} more`
										: ""}
								</p>
							)}
						</div>
						<div className="space-y-1.5">
							<Label htmlFor="vllm-api-key" className="text-xs">
								API key (optional)
							</Label>
							<SecretInput
								id="vllm-api-key"
								placeholder="Leave blank if not required"
								value={vllmApiKey}
								onChange={setVllmApiKey}
								showGenerate={false}
							/>
						</div>
						{vllmState.error && (
							<p className="text-xs text-destructive">{vllmState.error}</p>
						)}
						{vllmState.testResult && (
							<p className="text-xs text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
								<CheckCircle2Icon className="size-3" />
								{vllmState.testResult}
							</p>
						)}
						<div className="flex gap-2 pt-1">
							<Button
								variant="outline"
								size="sm"
								type="button"
								disabled={vllmState.testing || !vllmBaseUrl.trim()}
								onClick={() => void handleTestVllm()}
							>
								<WifiIcon className="size-3" />
								{vllmState.testing ? "Testing…" : "Test connection"}
							</Button>
							<Button
								variant="secondary"
								size="sm"
								type="button"
								disabled={
									vllmState.saving || !vllmBaseUrl.trim() || !vllmModel.trim()
								}
								onClick={handleSaveVllm}
							>
								{vllmState.saving ? "Saving…" : "Save"}
							</Button>
						</div>
					</CardContent>
				</Card>
			</div>

			{/* Model selection */}
			<Card className="border-border/70">
				<CardHeader>
					<CardTitle className="text-base">Model selection</CardTitle>
					<CardDescription>
						Choose which models to use for agent workflows and customer
						conversations.
					</CardDescription>
				</CardHeader>
				<CardContent>
					<div className="grid gap-4 sm:grid-cols-2">
						<Field>
							<FieldLabel htmlFor="workflow-model">
								Workflow &amp; agent model
							</FieldLabel>
							<Select value={workflowModel} onValueChange={setWorkflowModel}>
								<SelectTrigger className="w-full" id="workflow-model">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{modelOptions.map((opt) => (
										<SelectItem key={opt.value} value={opt.value}>
											<span className="flex items-center gap-2">
												{opt.label}
												<span
													className={`inline-flex items-center rounded border px-1.5 py-0 text-[10px] font-medium ${tierBadge(opt.tier)}`}
												>
													{opt.tier}
												</span>
											</span>
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</Field>
						<Field>
							<FieldLabel htmlFor="conversation-model">
								Customer conversation model
							</FieldLabel>
							<Select
								value={conversationModel}
								onValueChange={setConversationModel}
							>
								<SelectTrigger className="w-full" id="conversation-model">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{modelOptions.map((opt) => (
										<SelectItem key={opt.value} value={opt.value}>
											<span className="flex items-center gap-2">
												{opt.label}
												<span
													className={`inline-flex items-center rounded border px-1.5 py-0 text-[10px] font-medium ${tierBadge(opt.tier)}`}
												>
													{opt.tier}
												</span>
											</span>
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</Field>
					</div>
					<div className="mt-4 flex justify-end">
						<Button
							disabled={modelSaving}
							onClick={handleSaveModels}
							size="sm"
							type="button"
							variant="secondary"
						>
							{modelSaving ? "Saving…" : "Save model preferences"}
						</Button>
					</div>
				</CardContent>
			</Card>

			{/* Usage stats — only shown when there's data */}
			{hasUsage ? (
				<Card className="border-border/70">
					<CardHeader>
						<div className="flex items-center gap-2">
							<ActivityIcon className="size-4 text-muted-foreground" />
							<CardTitle className="text-base">Usage summary</CardTitle>
						</div>
						<CardDescription>
							Aggregated across all connected providers. Updated by the worker
							after each LLM call.
						</CardDescription>
					</CardHeader>
					<CardContent>
						<div className="grid grid-cols-3 gap-4">
							<div className="space-y-1 rounded-lg border border-border/70 p-4 text-center">
								<p className="text-2xl font-semibold tabular-nums">
									{stats.requests.toLocaleString()}
								</p>
								<p className="text-xs text-muted-foreground">Total requests</p>
							</div>
							<div className="space-y-1 rounded-lg border border-border/70 p-4 text-center">
								<p className="text-2xl font-semibold tabular-nums">
									{stats.tokens.toLocaleString()}
								</p>
								<p className="text-xs text-muted-foreground">Tokens used</p>
							</div>
							<div className="space-y-1 rounded-lg border border-border/70 p-4 text-center">
								<p className="text-2xl font-semibold tabular-nums">
									${stats.spend.toFixed(4)}
								</p>
								<p className="text-xs text-muted-foreground">
									Est. spend (USD)
								</p>
							</div>
						</div>
					</CardContent>
				</Card>
			) : null}

			{/* Privacy & Data Protection (BORD-176) */}
			<Card className="border-border/70">
				<CardHeader>
					<CardTitle className="flex items-center gap-2 text-base">
						<ShieldIcon className="size-4" />
						Privacy &amp; Data Protection
					</CardTitle>
					<CardDescription>
						GDPR Art.25: Control how customer data is handled when using AI
						features.
					</CardDescription>
				</CardHeader>
				<CardContent className="space-y-4">
					<div className="flex items-center justify-between">
						<div className="space-y-0.5">
							<Label className="text-sm font-medium">
								Pseudonymize customer data before AI processing
							</Label>
							<p className="text-xs text-muted-foreground">
								Replaces personal identifiers (phone numbers, names) with tokens
								before sending to LLM providers.
							</p>
						</div>
						<Switch checked={piiEnabled} onCheckedChange={setPiiEnabled} />
					</div>

					{piiEnabled && (
						<RadioGroup
							value={piiLevel}
							onValueChange={(v) =>
								setPiiLevel(v as "conservative" | "aggressive")
							}
							className="space-y-2"
						>
							<div className="flex items-center space-x-2">
								<RadioGroupItem value="conservative" id="pii-conservative" />
								<Label
									htmlFor="pii-conservative"
									className="font-normal cursor-pointer"
								>
									Conservative — phone numbers and emails only
								</Label>
							</div>
							<div className="flex items-center space-x-2">
								<RadioGroupItem value="aggressive" id="pii-aggressive" />
								<Label
									htmlFor="pii-aggressive"
									className="font-normal cursor-pointer"
								>
									Aggressive — all detected PII including names
								</Label>
							</div>
						</RadioGroup>
					)}

					{!piiEnabled && (
						<div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-300">
							<strong>Warning:</strong> Disabling pseudonymization means
							customer PII (phone numbers, names, message content) will be sent
							directly to your configured LLM providers. Only disable this if
							using a self-hosted provider (Ollama or vLLM) with no data leaving
							your infrastructure.
						</div>
					)}

					{piiSaveResult?.error && (
						<p className="text-sm text-destructive">{piiSaveResult.error}</p>
					)}
					{piiSaveResult?.success && (
						<p className="text-sm text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
							<CheckCircle2Icon className="size-3" />
							Privacy settings saved
						</p>
					)}

					<Button
						onClick={() => void savePiiSettings()}
						disabled={savingPii}
						size="sm"
						type="button"
						variant="secondary"
					>
						{savingPii ? "Saving…" : "Save privacy settings"}
					</Button>
				</CardContent>
			</Card>
		</div>
	);
};
