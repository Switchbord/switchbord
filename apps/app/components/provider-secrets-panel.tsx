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
import { FieldInfoTooltip } from "@repo/design-system/components/ui/field-info-tooltip";
import { SecretInput } from "@repo/design-system/components/ui/secret-input";
import { useClipboard } from "@repo/design-system/hooks/use-clipboard";
import type { SettingsOverview, WorkspaceSecretKind } from "@repo/domain";
import {
	CheckCircle2Icon,
	CheckIcon,
	CopyIcon,
	KeyRoundIcon,
	ShieldCheckIcon,
	TriangleAlertIcon,
} from "lucide-react";
import { useCallback, useMemo, useState, useTransition } from "react";
import { MetaAdsCredentialsPanel } from "@/components/meta-ads-credentials-panel";

type CredentialSaveState = {
	readonly saving: boolean;
	readonly saved: boolean;
	readonly error: string | null;
};

const initialCredState: CredentialSaveState = {
	saving: false,
	saved: false,
	error: null,
};

type ValidationState = {
	readonly kind: "idle" | "saving" | "saved" | "error";
	readonly message?: string;
};

const secretDefinitions: ReadonlyArray<{
	readonly canGenerate: boolean;
	readonly helper: string;
	readonly id: WorkspaceSecretKind;
	readonly label: string;
	readonly placeholder: string;
	readonly tooltip: string;
}> = [
	{
		id: "meta-access-token",
		label: "Meta access token",
		helper:
			"Copy from Meta App Dashboard. Used by the worker to dispatch outbound messages through the Graph API.",
		placeholder: "EAAG...",
		canGenerate: false,
		tooltip:
			"Your Meta System User permanent access token. Generate in Meta Business Suite → System Users → Generate token. Requires whatsapp_business_messaging and whatsapp_business_management permissions.",
	},
	{
		id: "webhook-signing-secret",
		label: "Meta App Secret",
		helper:
			"Copy from Meta App Dashboard > Settings > Basic. Used to validate inbound webhook signatures.",
		placeholder: "Paste Meta App Secret",
		canGenerate: false,
		tooltip:
			"Your Meta App Secret, found in Meta App Dashboard → Settings → Basic. Used to verify that webhook requests genuinely come from Meta.",
	},
	{
		id: "meta-verify-token",
		label: "Webhook verify token",
		helper:
			"Create your own token (or generate one) and paste the same value in Meta's webhook verify token field.",
		placeholder: "Create or paste verify token",
		canGenerate: true,
		tooltip:
			"A token you create (or generate here) that must exactly match the Verify Token field when configuring your webhook URL in Meta App Dashboard.",
	},
	{
		id: "widget-identity-secret",
		label: "Widget identity signing secret",
		helper:
			"Shared with your website backend to sign logged-in visitor identity tokens for the website widget.",
		placeholder: "Generate or paste a high-entropy secret",
		canGenerate: true,
		tooltip:
			"Use this secret only on your server. The browser widget never receives it; it verifies HS256 identity tokens through Switchbord public APIs.",
	},
] as const;

const validationVariant = (status: string) => {
	switch (status) {
		case "valid":
			return "outline";
		case "invalid":
			return "destructive";
		default:
			return "outline";
	}
};

const validationClassName = (status: string) => {
	if (status === "valid")
		return "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800";
	return undefined;
};

const _sourceLabel = (source: string) => {
	switch (source) {
		case "vault":
			return "Workspace-managed";
		case "environment":
			return "Environment-managed";
		default:
			return "Missing";
	}
};

const friendlyErrorMessage = (errorCode: string) => {
	switch (errorCode) {
		case "workspace_secret_store_unavailable":
		case "supabase_db_url_missing":
			return "Secret storage unavailable — configure SUPABASE_DB_URL and retry.";
		case "unauthenticated":
			return "Session expired. Sign in again.";
		case "forbidden":
			return "You don't have permission to manage secrets for this workspace.";
		default:
			return `Unable to save (${errorCode}). Retry or check the Runtime status panel.`;
	}
};

export const ProviderSecretsPanel = ({
	// biome-ignore lint/correctness/noUnusedFunctionParameters: kept for API compatibility
	mode = "settings",
	onOverviewChange,
	overview,
}: {
	mode?: "settings" | "setup";
	onOverviewChange?: (overview: SettingsOverview) => void;
	overview: SettingsOverview;
}) => {
	const supabaseDbUrlCredential = useMemo(
		() =>
			overview.developer.credentials.find(
				(credential) => credential.id === "supabase-db-url",
			),
		[overview.developer.credentials],
	);

	const webhookEndpoint = overview.developer.endpoints.find(
		(endpoint) => endpoint.id === "meta-webhook",
	);

	// Per-credential form values
	const [formValues, setFormValues] = useState<
		Record<WorkspaceSecretKind, string>
	>({
		"meta-access-token": "",
		"meta-verify-token": "",
		"webhook-signing-secret": "",
		"openai-api-key": "",
		"anthropic-api-key": "",
		"openrouter-api-key": "",
		"elevenlabs-api-key": "",
		"groq-api-key": "",
		"gb-agent-tool-surface-token": "",
		"wildix-wms-token": "",
		"widget-identity-secret": "",
		"meta-ads-token": "",
		"meta-phone-pin": "",
		// WABA token slots (Wave 3) are internal — not operator-editable, kept
		// out of `secretDefinitions` so they never render as rows, but present
		// here to satisfy the exhaustive Record<WorkspaceSecretKind> type.
		"meta-access-token-2": "",
		"meta-access-token-3": "",
		"meta-access-token-4": "",
		"meta-access-token-5": "",
		"meta-access-token-6": "",
		"meta-access-token-7": "",
		"meta-access-token-8": "",
	});

	// Per-credential save state
	const [credStates, setCredStates] = useState<
		Record<WorkspaceSecretKind, CredentialSaveState>
	>({
		"meta-access-token": initialCredState,
		"meta-verify-token": initialCredState,
		"webhook-signing-secret": initialCredState,
		"openai-api-key": initialCredState,
		"anthropic-api-key": initialCredState,
		"openrouter-api-key": initialCredState,
		"elevenlabs-api-key": initialCredState,
		"groq-api-key": initialCredState,
		"gb-agent-tool-surface-token": initialCredState,
		"wildix-wms-token": initialCredState,
		"widget-identity-secret": initialCredState,
		"meta-ads-token": initialCredState,
		"meta-phone-pin": initialCredState,
		"meta-access-token-2": initialCredState,
		"meta-access-token-3": initialCredState,
		"meta-access-token-4": initialCredState,
		"meta-access-token-5": initialCredState,
		"meta-access-token-6": initialCredState,
		"meta-access-token-7": initialCredState,
		"meta-access-token-8": initialCredState,
	});

	const [validationState, setValidationState] = useState<ValidationState>({
		kind: "idle",
	});
	const [, startTransition] = useTransition();

	const { copy: copyToClipboard, copied } = useClipboard();

	const getCredentialStatus = useCallback(
		(kind: WorkspaceSecretKind) => {
			const existing = overview.developer.credentials.find(
				(c) => c.id === kind && c.managedBy === "workspace",
			);
			return existing ?? null;
		},
		[overview.developer.credentials],
	);

	const handleGenerate = useCallback((kind: WorkspaceSecretKind) => {
		void fetch("/api/settings/secrets/generate", { method: "POST" })
			.then(async (response) => {
				const body = (await response.json()) as { token?: string };
				if (!response.ok || !body.token) {
					throw new Error("token_generation_failed");
				}
				setFormValues((current) => ({
					...current,
					[kind]: body.token as string,
				}));
			})
			.catch(() => {
				setCredStates((current) => ({
					...current,
					[kind]: {
						saving: false,
						saved: false,
						error: "Failed to generate token. Try again.",
					},
				}));
			});
	}, []);

	const handleSaveOne = (kind: WorkspaceSecretKind) => {
		const value = formValues[kind].trim();
		if (!value) {
			setCredStates((current) => ({
				...current,
				[kind]: {
					saving: false,
					saved: false,
					error: "Enter a value before saving.",
				},
			}));
			return;
		}

		setCredStates((current) => ({
			...current,
			[kind]: { saving: true, saved: false, error: null },
		}));

		startTransition(() => {
			void fetch("/api/settings/secrets", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ secrets: [{ kind, value }] }),
			})
				.then(async (response) => {
					const body = (await response.json()) as {
						error?: string;
						overview?: SettingsOverview;
					};
					if (!response.ok || !body.overview) {
						throw new Error(body.error ?? "secret_update_failed");
					}
					onOverviewChange?.(body.overview);
					setFormValues((current) => ({
						...current,
						[kind]: "",
						"meta-access-token": "",
						"meta-verify-token": "",
						"webhook-signing-secret": "",
						"openai-api-key": "",
						"anthropic-api-key": "",
						"openrouter-api-key": "",
					}));
					setCredStates((current) => ({
						...current,
						[kind]: { saving: false, saved: true, error: null },
					}));
				})
				.catch((error) => {
					const errorCode =
						error instanceof Error ? error.message : "secret_update_failed";
					setCredStates((current) => ({
						...current,
						[kind]: {
							saving: false,
							saved: false,
							error: friendlyErrorMessage(errorCode),
						},
					}));
				});
		});
	};

	const handleValidate = () => {
		setValidationState({ kind: "saving", message: "Validating…" });
		startTransition(() => {
			void fetch("/api/settings/secrets/validate", { method: "POST" })
				.then(async (response) => {
					const body = (await response.json()) as {
						error?: string;
						overview?: SettingsOverview;
					};
					if (!response.ok || !body.overview) {
						throw new Error(body.error ?? "secret_validation_failed");
					}
					onOverviewChange?.(body.overview);
					setValidationState({
						kind: "saved",
						message:
							"Validation complete — see credential badges below for updated status.",
					});
				})
				.catch((error) => {
					const errorCode =
						error instanceof Error ? error.message : "secret_validation_failed";
					setValidationState({
						kind: "error",
						message: `Validation failed (${errorCode}). Review Runtime status and retry.`,
					});
				});
		});
	};

	return (
		<div className="grid gap-4 xl:grid-cols-[minmax(0,1.15fr)_minmax(320px,0.85fr)]">
			{/* Left: per-credential cards */}
			<div className="flex flex-col gap-4">
				{supabaseDbUrlCredential?.configured === false ? (
					<div className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
						Workspace secret storage is unavailable: SUPABASE_DB_URL is not
						configured. Saving secrets will fail until it is set.
					</div>
				) : null}

				{secretDefinitions.map((secret) => {
					const existing = getCredentialStatus(secret.id);
					const state = credStates[secret.id];
					const isConfigured = existing?.configured === true;
					const sessionSaved = state.saved;

					return (
						<Card className="border-border/70" key={secret.id}>
							<CardHeader className="pb-3">
								<div className="flex items-center justify-between gap-3">
									<CardTitle className="text-sm font-semibold flex items-center gap-1.5">
										{secret.label}
										<FieldInfoTooltip>{secret.tooltip}</FieldInfoTooltip>
									</CardTitle>
									<div className="flex items-center gap-2">
										{isConfigured || sessionSaved ? (
											<Badge
												className="gap-1 bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800"
												variant="outline"
											>
												<CheckCircle2Icon className="size-3" />
												Saved
											</Badge>
										) : (
											<Badge
												variant="outline"
												className="text-muted-foreground"
											>
												Not set
											</Badge>
										)}
										{existing?.source === "environment" ? (
											<Badge variant="outline" className="text-xs">
												Env var
											</Badge>
										) : null}
									</div>
								</div>
								<CardDescription className="text-xs">
									{secret.helper}
								</CardDescription>
							</CardHeader>
							<CardContent className="pt-0">
								<FieldSet>
									<FieldGroup>
										<Field>
											<FieldLabel className="sr-only" htmlFor={secret.id}>
												{secret.label}
											</FieldLabel>
											<SecretInput
												autoComplete="off"
												id={secret.id}
												onChange={(value) =>
													setFormValues((current) => ({
														...current,
														[secret.id]: value,
													}))
												}
												onGenerate={
													secret.canGenerate
														? () => handleGenerate(secret.id)
														: undefined
												}
												placeholder={secret.placeholder}
												showGenerate={secret.canGenerate}
												value={formValues[secret.id]}
											/>
										</Field>
									</FieldGroup>
								</FieldSet>
								<div className="mt-3 flex items-center justify-between gap-3">
									<p className="text-xs text-muted-foreground">
										{state.error ? (
											<span className="text-destructive">{state.error}</span>
										) : state.saved ? (
											<span className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
												<CheckCircle2Icon className="size-3" />
												Saved successfully
											</span>
										) : null}
									</p>
									<Button
										disabled={state.saving || !formValues[secret.id].trim()}
										onClick={() => handleSaveOne(secret.id)}
										size="sm"
										type="button"
										variant="secondary"
									>
										<KeyRoundIcon className="size-3" />
										{state.saving ? "Saving…" : "Save"}
									</Button>
								</div>
							</CardContent>
						</Card>
					);
				})}

				{/* Validate button */}
				<div className="flex items-center justify-between gap-3 rounded-lg border border-border/70 px-4 py-3">
					<div className="space-y-0.5">
						<p className="text-sm font-medium">Validate configuration</p>
						<p className="text-xs text-muted-foreground">
							Test your credentials against the Meta Graph API.
						</p>
					</div>
					<div className="flex flex-col items-end gap-1">
						<Button
							disabled={validationState.kind === "saving"}
							onClick={handleValidate}
							size="sm"
							type="button"
							variant="outline"
						>
							<ShieldCheckIcon className="size-3" />
							{validationState.kind === "saving" ? "Validating…" : "Validate"}
						</Button>
						{validationState.message ? (
							<p
								className={`text-xs ${validationState.kind === "error" ? "text-destructive" : "text-emerald-600 dark:text-emerald-400"}`}
							>
								{validationState.message}
							</p>
						) : null}
					</div>
				</div>

				{/* BORD-849: Meta Ads / Marketing API credential */}
				<MetaAdsCredentialsPanel />
			</div>

			{/* Right: runtime status + webhook */}
			<div className="flex flex-col gap-4">
				<Card className="border-border/70">
					<CardHeader>
						<CardTitle className="text-base">Credential status</CardTitle>
						<CardDescription>
							Saved values are masked. Validation status refreshes when you
							click Validate.
						</CardDescription>
					</CardHeader>
					<CardContent className="space-y-3">
						{secretDefinitions.map((secret) => {
							const existing = overview.developer.credentials.find(
								(c) => c.id === secret.id,
							);
							const sessionSaved = credStates[secret.id].saved;
							const isConfigured =
								existing?.configured === true || sessionSaved;

							return (
								<div
									className={`rounded-lg border p-3 transition-colors ${
										isConfigured
											? "border-emerald-200 bg-emerald-50/50 dark:border-emerald-800 dark:bg-emerald-950/20"
											: "border-border/70"
									}`}
									key={secret.id}
								>
									<div className="flex flex-wrap items-start justify-between gap-2">
										<div className="space-y-0.5">
											<p className="text-sm font-medium">{secret.label}</p>
											{existing?.maskedValue ? (
												<p className="font-mono text-xs text-muted-foreground">
													{existing.maskedValue}
												</p>
											) : (
												<p className="text-xs text-muted-foreground">
													No value stored
												</p>
											)}
										</div>
										<div className="flex flex-wrap gap-1.5">
											{isConfigured ? (
												<Badge
													className="gap-1 bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400"
													variant="outline"
												>
													<CheckCircle2Icon className="size-3" />
													Saved
												</Badge>
											) : (
												<Badge
													className="text-muted-foreground"
													variant="outline"
												>
													Not set
												</Badge>
											)}
											{existing?.validationStatus &&
											existing.validationStatus !== "unknown" ? (
												<Badge
													variant={validationVariant(existing.validationStatus)}
													className={validationClassName(
														existing.validationStatus,
													)}
												>
													{existing.validationStatus === "valid"
														? "Verified"
														: existing.validationStatus}
												</Badge>
											) : null}
										</div>
									</div>
									{existing?.lastValidatedAt ? (
										<p className="mt-1.5 text-xs text-muted-foreground">
											Validated {existing.lastValidatedAt}
											{existing.lastErrorCode ? (
												<span className="ml-2 text-destructive">
													Error: {existing.lastErrorCode}
												</span>
											) : null}
											{existing.errorMessage ? (
												<span className="ml-2 text-destructive">
													{existing.errorMessage}
												</span>
											) : null}
										</p>
									) : null}
									{existing?.validationDetails?.verified_name && (
										<p className="mt-1 text-xs text-emerald-600 dark:text-emerald-400">
											Verified as &ldquo;
											{existing.validationDetails.verified_name}
											&rdquo;
											{existing.validationDetails.display_phone_number &&
												` (${existing.validationDetails.display_phone_number})`}
										</p>
									)}
								</div>
							);
						})}
					</CardContent>
				</Card>

				<Card className="border-border/70">
					<CardHeader>
						<CardTitle className="text-base">Webhook endpoint</CardTitle>
						<CardDescription>
							Configure this URL in Meta App Dashboard under Webhooks.
						</CardDescription>
					</CardHeader>
					<CardContent className="space-y-3 text-sm text-muted-foreground">
						<div className="flex items-center gap-2">
							<div className="flex-1 rounded-lg border border-dashed border-border/70 bg-muted/30 px-3 py-2 font-mono text-xs break-all">
								{webhookEndpoint?.url ?? "Webhook endpoint unavailable"}
							</div>
							{webhookEndpoint?.url ? (
								<Button
									size="sm"
									variant="outline"
									onClick={() => copyToClipboard(webhookEndpoint.url)}
								>
									{copied ? (
										<CheckIcon className="size-3 text-emerald-600 dark:text-emerald-400" />
									) : (
										<CopyIcon className="size-3" />
									)}
								</Button>
							) : null}
						</div>
						<div className="flex items-start gap-2 rounded-lg border border-border/70 px-3 py-2">
							<CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
							<div>
								<p className="font-medium text-foreground">Recommended flow</p>
								<p>
									Save your Meta App Secret and access token first. Generate or
									paste a verify token, then copy the same value into
									Meta&apos;s webhook verify token field.
								</p>
							</div>
						</div>
						<div className="flex items-start gap-2 rounded-lg border border-border/70 px-3 py-2">
							<TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-amber-600" />
							<div>
								<p className="font-medium text-foreground">Note</p>
								<p>
									Environment variable fallbacks still work, but
									workspace-managed Vault entries take precedence once saved.
								</p>
							</div>
						</div>
					</CardContent>
				</Card>
			</div>
		</div>
	);
};
