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
	FieldSet,
} from "@repo/design-system/components/ui/field";
import { SecretInput } from "@repo/design-system/components/ui/secret-input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@repo/design-system/components/ui/select";
import {
	ActivityIcon,
	CheckCircle2Icon,
	CircleIcon,
	KeyRoundIcon,
} from "lucide-react";
import { useCallback, useEffect, useState, useTransition } from "react";
import { AgentExecutionsPanel } from "./agent-executions-panel";

type LlmProviderId = "openai" | "anthropic" | "openrouter";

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

const initialSaveState: ProviderSaveState = {
	saving: false,
	saved: false,
	error: null,
};

const providerDefs: ReadonlyArray<{
	readonly id: LlmProviderId;
	readonly label: string;
	readonly secretKind: string;
	readonly placeholder: string;
	readonly colorClass: string;
	readonly description: string;
}> = [
	{
		id: "openai",
		label: "OpenAI",
		secretKind: "openai-api-key",
		placeholder: "sk-...",
		colorClass: "text-green-600",
		description: "GPT-4o, o1, o3-mini and more. Best for structured outputs.",
	},
	{
		id: "anthropic",
		label: "Anthropic",
		secretKind: "anthropic-api-key",
		placeholder: "sk-ant-...",
		colorClass: "text-orange-500",
		description: "Claude 3.5/4 — best for reasoning and long context.",
	},
	{
		id: "openrouter",
		label: "OpenRouter",
		secretKind: "openrouter-api-key",
		placeholder: "sk-or-...",
		colorClass: "text-purple-600",
		description: "Access 300+ models via a single API key. Pay per token.",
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
	});

	// Per-provider save states
	const [saveStates, setSaveStates] = useState<
		Record<LlmProviderId, ProviderSaveState>
	>({
		openai: initialSaveState,
		anthropic: initialSaveState,
		openrouter: initialSaveState,
	});

	// Model selections (global — not per-provider)
	const [workflowModel, setWorkflowModel] = useState(
		"anthropic/claude-sonnet-4-5",
	);
	const [conversationModel, setConversationModel] =
		useState("openai/gpt-4o-mini");
	const [modelSaving, setModelSaving] = useState(false);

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

	useEffect(() => {
		void loadProviders();
	}, [loadProviders]);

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
			<div className="grid gap-4 md:grid-cols-3">
				{loading
					? providerDefs.map((def) => (
							<Card className="border-border/70 animate-pulse" key={def.id}>
								<CardHeader className="pb-3">
									<div className="h-4 w-24 rounded bg-muted" />
									<div className="mt-1 h-3 w-40 rounded bg-muted" />
								</CardHeader>
								<CardContent>
									<div className="h-9 w-full rounded bg-muted" />
								</CardContent>
							</Card>
						))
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
												<CardTitle className="text-sm font-semibold">
													{def.label}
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
													<span className="flex items-center gap-1 text-emerald-600">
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

			{/* Agent execution history */}
			<AgentExecutionsPanel />
		</div>
	);
};
