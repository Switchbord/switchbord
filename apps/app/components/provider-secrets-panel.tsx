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
	FieldSet,
} from "@repo/design-system/components/ui/field";
import { SecretInput } from "@repo/design-system/components/ui/secret-input";
import type { SettingsOverview, WorkspaceSecretKind } from "@repo/domain";
import {
	CheckCircle2Icon,
	KeyRoundIcon,
	ShieldCheckIcon,
	TriangleAlertIcon,
} from "lucide-react";
import {
	type FormEvent,
	useCallback,
	useMemo,
	useState,
	useTransition,
} from "react";

type SaveState = {
	readonly kind: "idle" | "saving" | "saved" | "error";
	readonly message?: string;
};

const initialState: SaveState = { kind: "idle" };

const secretDefinitions: ReadonlyArray<{
	readonly canGenerate: boolean;
	readonly helper: string;
	readonly id: WorkspaceSecretKind;
	readonly label: string;
	readonly placeholder: string;
}> = [
	{
		id: "meta-access-token",
		label: "Meta access token",
		helper:
			"Used by the worker to dispatch outbound messages through the Graph API.",
		placeholder: "EAAG...",
		canGenerate: false,
	},
	{
		id: "webhook-signing-secret",
		label: "Meta App Secret",
		helper:
			"Copy from Meta App Dashboard > Settings > Basic. Used to validate x-hub-signature-256 for inbound webhook deliveries.",
		placeholder: "Paste Meta App Secret",
		canGenerate: false,
	},
	{
		id: "meta-verify-token",
		label: "Webhook verify token",
		helper:
			"Create your own token (or generate one here) and enter the same value in Meta's Verify token field during webhook setup.",
		placeholder: "Create or paste verify token",
		canGenerate: true,
	},
] as const;

const saveMessageClassName = (status: SaveState) =>
	status.kind === "error"
		? "text-sm text-destructive"
		: "text-sm text-muted-foreground";

const validationVariant = (status: string) => {
	switch (status) {
		case "valid":
			return "secondary";
		case "invalid":
			return "destructive";
		default:
			return "outline";
	}
};

const sourceLabel = (source: string) => {
	switch (source) {
		case "vault":
			return "Workspace-managed";
		case "environment":
			return "Environment-managed";
		default:
			return "Missing";
	}
};

const friendlyErrorMessage = (
	errorCode: string,
	context: "save" | "validate",
) => {
	switch (errorCode) {
		case "workspace_secret_store_unavailable":
			return "Workspace secret storage is unavailable right now (database URL missing). Ask an admin to configure SUPABASE_DB_URL, then retry.";
		case "supabase_db_url_missing":
			return "Workspace secret storage is unavailable right now. Ask an admin to configure SUPABASE_DB_URL, then retry.";
		case "secret_update_failed":
			return "Unable to save provider secrets right now. Review the Runtime status panel and try again.";
		case "secret_validation_failed":
			return "Validation failed. Review the Runtime status panel for the latest credential health and retry.";
		case "unauthenticated":
			return "Your session expired. Sign in again and retry.";
		case "forbidden":
			return "You do not have permission to manage provider secrets for this workspace.";
		default:
			return context === "save"
				? `Unable to save provider secrets (${errorCode}). Review the Runtime status panel and retry.`
				: `Validation failed (${errorCode}). Review the Runtime status panel and retry.`;
	}
};

export const ProviderSecretsPanel = ({
	mode = "settings",
	onOverviewChange,
	overview,
}: {
	mode?: "settings" | "setup";
	onOverviewChange?: (overview: SettingsOverview) => void;
	overview: SettingsOverview;
}) => {
	const workspaceCredentials = useMemo(
		() =>
			overview.developer.credentials.filter(
				(credential) => credential.managedBy === "workspace",
			),
		[overview.developer.credentials],
	);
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
	const [formValues, setFormValues] = useState<
		Record<WorkspaceSecretKind, string>
	>({
		"meta-access-token": "",
		"meta-verify-token": "",
		"webhook-signing-secret": "",
	});
	const [saveState, setSaveState] = useState<SaveState>(initialState);
	const [validationState, setValidationState] =
		useState<SaveState>(initialState);
	const [, startTransition] = useTransition();

	const applyOverview = (nextOverview: SettingsOverview) => {
		onOverviewChange?.(nextOverview);
	};

	const handleGenerate = useCallback((kind: WorkspaceSecretKind) => {
		void fetch("/api/settings/secrets/generate", {
			method: "POST",
		})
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
				setSaveState({
					kind: "error",
					message: "Failed to generate token. Try again.",
				});
			});
	}, []);

	const handleSave = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();

		const secrets = Object.entries(formValues)
			.map(([kind, value]) => ({
				kind: kind as WorkspaceSecretKind,
				value: value.trim(),
			}))
			.filter((secret) => secret.value.length > 0);

		if (secrets.length === 0) {
			setSaveState({
				kind: "error",
				message: "Add at least one secret value before saving.",
			});
			return;
		}

		setSaveState({ kind: "saving", message: "Saving secrets…" });

		startTransition(() => {
			void fetch("/api/settings/secrets", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ secrets }),
			})
				.then(async (response) => {
					const body = (await response.json()) as {
						error?: string;
						overview?: SettingsOverview;
					};

					if (!response.ok || !body.overview) {
						throw new Error(body.error ?? "secret_update_failed");
					}

					applyOverview(body.overview);
					setFormValues({
						"meta-access-token": "",
						"meta-verify-token": "",
						"webhook-signing-secret": "",
					});
					setSaveState({
						kind: "saved",
						message: "Workspace-managed secrets stored successfully.",
					});
				})
				.catch((error) => {
					const errorCode =
						error instanceof Error ? error.message : "secret_update_failed";
					setSaveState({
						kind: "error",
						message: friendlyErrorMessage(errorCode, "save"),
					});
				});
		});
	};

	const handleValidate = () => {
		setValidationState({
			kind: "saving",
			message: "Validating provider configuration…",
		});

		startTransition(() => {
			void fetch("/api/settings/secrets/validate", {
				method: "POST",
			})
				.then(async (response) => {
					const body = (await response.json()) as {
						error?: string;
						overview?: SettingsOverview;
					};

					if (!response.ok || !body.overview) {
						throw new Error(body.error ?? "secret_validation_failed");
					}

					applyOverview(body.overview);
					setValidationState({
						kind: "saved",
						message:
							"Validation completed. Review the Runtime status panel for updated credential badges.",
					});
				})
				.catch((error) => {
					const errorCode =
						error instanceof Error ? error.message : "secret_validation_failed";
					setValidationState({
						kind: "error",
						message: friendlyErrorMessage(errorCode, "validate"),
					});
				});
		});
	};

	return (
		<div className="grid gap-4 xl:grid-cols-[minmax(0,1.15fr)_minmax(320px,0.85fr)]">
			<Card className="border-border/70">
				<CardHeader>
					<div className="space-y-1">
						<CardTitle>
							{mode === "setup"
								? "Connect WhatsApp credentials"
								: "Provider secrets"}
						</CardTitle>
						<CardDescription>
							Secrets are written server-side, stored in Vault, and only return
							to the UI as masked status and validation metadata.
						</CardDescription>
					</div>
				</CardHeader>
				<CardContent className="space-y-5">
					<form className="space-y-5" onSubmit={handleSave}>
						<FieldSet>
							<FieldGroup>
								{secretDefinitions.map((secret) => (
									<Field key={secret.id}>
										<FieldLabel htmlFor={secret.id}>{secret.label}</FieldLabel>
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
										<FieldDescription>{secret.helper}</FieldDescription>
									</Field>
								))}
							</FieldGroup>
						</FieldSet>
						<div className="flex flex-wrap items-center justify-between gap-3">
							<p className={saveMessageClassName(saveState)}>
								{saveState.message}
							</p>
							<div className="flex items-center gap-2">
								<Button type="submit">
									<KeyRoundIcon data-icon="inline-start" />
									Save provider secrets
								</Button>
								<Button
									onClick={handleValidate}
									type="button"
									variant="outline"
								>
									<ShieldCheckIcon data-icon="inline-start" />
									Validate configuration
								</Button>
							</div>
						</div>
					</form>
					<p className={saveMessageClassName(validationState)}>
						{validationState.message}
					</p>
				</CardContent>
			</Card>

			<div className="flex flex-col gap-4">
				<Card className="border-border/70">
					<CardHeader>
						<CardTitle className="text-base">Runtime status</CardTitle>
						<CardDescription>
							The UI never hydrates plaintext secrets. Use this surface to
							inspect source, masking, and validation health only.
						</CardDescription>
					</CardHeader>
					<CardContent className="space-y-3">
						{supabaseDbUrlCredential?.configured === false ? (
							<div className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
								Workspace secret storage is unavailable: SUPABASE_DB_URL is not
								configured for this app runtime. Saving workspace-managed
								provider secrets will fail until it is set.
							</div>
						) : null}
						{workspaceCredentials.length === 0 ? (
							<div className="rounded-lg border border-dashed border-border/70 bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
								No workspace-managed credential statuses are available yet. Save
								provider secrets, then review updates in this Runtime status
								panel.
							</div>
						) : null}
						{workspaceCredentials.map((credential) => (
							<div
								className="rounded-lg border border-border/70 p-3"
								key={credential.id}
							>
								<div className="flex flex-wrap items-start justify-between gap-3">
									<div className="space-y-1">
										<p className="text-sm font-medium">{credential.label}</p>
										<p className="text-xs text-muted-foreground">
											{credential.description}
										</p>
									</div>
									<div className="flex flex-wrap gap-2">
										<Badge
											variant={credential.configured ? "secondary" : "outline"}
										>
											{credential.configured ? "Configured" : "Missing"}
										</Badge>
										<Badge variant="outline">
											{sourceLabel(credential.source)}
										</Badge>
										<Badge
											variant={validationVariant(credential.validationStatus)}
										>
											{credential.validationStatus}
										</Badge>
									</div>
								</div>
								<div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
									<span>
										{credential.maskedValue ?? "No stored value visible."}
									</span>
									{credential.lastValidatedAt ? (
										<span>Validated {credential.lastValidatedAt}</span>
									) : null}
									{credential.lastErrorCode ? (
										<span className="text-destructive">
											Error: {credential.lastErrorCode}
										</span>
									) : null}
								</div>
							</div>
						))}
					</CardContent>
				</Card>

				<Card className="border-border/70">
					<CardHeader>
						<CardTitle className="text-base">Webhook target</CardTitle>
						<CardDescription>
							Configure this endpoint in Meta when you connect the channel.
						</CardDescription>
					</CardHeader>
					<CardContent className="space-y-3 text-sm text-muted-foreground">
						<div className="rounded-lg border border-dashed border-border/70 bg-muted/30 px-3 py-2 font-mono text-xs">
							{webhookEndpoint?.url ?? "Webhook endpoint unavailable"}
						</div>
						<div className="flex items-start gap-2 rounded-lg border border-border/70 px-3 py-2">
							<CheckCircle2Icon className="mt-0.5 size-4 text-emerald-600" />
							<div>
								<p className="font-medium text-foreground">Recommended flow</p>
								<p>
									Paste your Meta App Secret and access token, then generate or
									paste a verify token and enter that same verify token in
									Meta's webhook configuration.
								</p>
							</div>
						</div>
						<div className="flex items-start gap-2 rounded-lg border border-border/70 px-3 py-2">
							<TriangleAlertIcon className="mt-0.5 size-4 text-amber-600" />
							<div>
								<p className="font-medium text-foreground">Operational note</p>
								<p>
									Environment values still work as bootstrap fallbacks, but
									workspace-managed Vault entries take precedence once present.
								</p>
							</div>
						</div>
					</CardContent>
				</Card>
			</div>
		</div>
	);
};
