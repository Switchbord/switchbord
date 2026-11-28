"use client";

import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import type {
	CredentialValidationDetails,
	SettingsOverview,
	WorkspaceSecretKind,
} from "@repo/domain";
import {
	CheckCircle2Icon,
	ChevronRightIcon,
	Loader2Icon,
	RefreshCwIcon,
	TriangleAlertIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useState } from "react";
import { ConfigField } from "./config-field";
import { PhoneDiscoveryPairing } from "./phone-discovery-pairing";
import {
	CredentialCheckPanel,
	type CredentialCheckResult,
} from "./settings-channel-credential-check";
import {
	CHANNEL_SECTION_IDS,
	SettingsChannelSectionCard,
} from "./settings-channel-section-card";
import { useSettingsOverview } from "./settings-context";

type ChannelTranslator = ReturnType<typeof useTranslations<"settings.channel">>;

const SECRET_DEFINITIONS: ReadonlyArray<{
	readonly id: WorkspaceSecretKind;
	readonly labelKey:
		| "secrets.metaAccessToken.label"
		| "secrets.metaVerifyToken.label"
		| "secrets.webhookSigningSecret.label";
	readonly descriptionKey:
		| "secrets.metaAccessToken.description"
		| "secrets.metaVerifyToken.description"
		| "secrets.webhookSigningSecret.description";
	readonly placeholderKey:
		| "metaAccessToken"
		| "metaVerifyToken"
		| "webhookSigningSecret";
	readonly canGenerate: boolean;
}> = [
	{
		id: "meta-access-token",
		labelKey: "secrets.metaAccessToken.label",
		descriptionKey: "secrets.metaAccessToken.description",
		placeholderKey: "metaAccessToken",
		canGenerate: false,
	},
	{
		id: "meta-verify-token",
		labelKey: "secrets.metaVerifyToken.label",
		descriptionKey: "secrets.metaVerifyToken.description",
		placeholderKey: "metaVerifyToken",
		canGenerate: true,
	},
	{
		id: "webhook-signing-secret",
		labelKey: "secrets.webhookSigningSecret.label",
		descriptionKey: "secrets.webhookSigningSecret.description",
		placeholderKey: "webhookSigningSecret",
		canGenerate: false,
	},
] as const;

// ── Collapsible validation details ─────────────────────────────────────────

const ValidationDetailPanel = ({
	errorCode,
	errorMessage,
	details,
	lastValidatedAt,
	isValid,
	t,
}: {
	readonly errorCode?: string;
	readonly errorMessage?: string;
	readonly details?: CredentialValidationDetails;
	readonly lastValidatedAt?: string;
	readonly isValid: boolean;
	readonly t: ChannelTranslator;
}) => {
	const [open, setOpen] = useState(false);
	const metaErrorHint = (code: string): string => {
		if (code === "meta_graph_190") {
			return t("validation.metaHints.graph190");
		}
		if (code === "meta_graph_100") {
			return t("validation.metaHints.graph100");
		}
		if (code === "meta_graph_10" || code === "meta_graph_4") {
			return t("validation.metaHints.permissions");
		}
		return t("validation.metaHints.default");
	};

	return (
		<div className="mt-1.5">
			<button
				type="button"
				onClick={() => setOpen((prev) => !prev)}
				aria-expanded={open}
				className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
			>
				<ChevronRightIcon
					className={`size-3 transition-transform ${open ? "rotate-90" : ""}`}
				/>
				{open ? t("validation.hideDetails") : t("validation.showDetails")}
			</button>
			{open && (
				<div className="mt-2 rounded-md border bg-muted/50 p-3 text-xs space-y-1.5 overflow-hidden">
					{isValid ? (
						<>
							{details?.verified_name && (
								<div className="flex gap-2 min-w-0">
									<span className="text-muted-foreground shrink-0">
										{t("validation.fields.verifiedName")}
									</span>
									<span className="font-medium break-words">
										{details.verified_name}
									</span>
								</div>
							)}
							{details?.display_phone_number && (
								<div className="flex gap-2 min-w-0">
									<span className="text-muted-foreground shrink-0">
										{t("validation.fields.phoneNumber")}
									</span>
									<span className="font-medium break-words">
										{details.display_phone_number}
									</span>
								</div>
							)}
						</>
					) : (
						<>
							{errorCode && (
								<div className="flex gap-2 min-w-0">
									<span className="text-muted-foreground shrink-0">
										{t("validation.fields.errorCode")}
									</span>
									<code className="font-mono text-destructive break-all">
										{errorCode}
									</code>
								</div>
							)}
							{errorMessage && (
								<div className="flex gap-2 min-w-0">
									<span className="text-muted-foreground shrink-0">
										{t("validation.fields.message")}
									</span>
									<span className="break-words">{errorMessage}</span>
								</div>
							)}
							{details?.phone_number_id && (
								<div className="flex gap-2 min-w-0">
									<span className="text-muted-foreground shrink-0">
										{t("validation.fields.whatsAppPhoneId")}
									</span>
									<code className="font-mono break-all">
										{details.phone_number_id}
									</code>
								</div>
							)}
							{errorCode?.startsWith("meta_graph_") && (
								<div className="flex gap-2 pt-1 min-w-0">
									<TriangleAlertIcon className="size-3.5 shrink-0 mt-0.5 text-amber-500" />
									<span className="text-amber-700 dark:text-amber-400 break-words">
										{metaErrorHint(errorCode)}
									</span>
								</div>
							)}
						</>
					)}
					{details?.endpoint && (
						<div className="flex gap-2 min-w-0">
							<span className="text-muted-foreground shrink-0">
								{t("validation.fields.endpoint")}
							</span>
							<code className="font-mono break-all text-muted-foreground">
								{details.endpoint}
							</code>
						</div>
					)}
					{details?.response_code != null && (
						<div className="flex gap-2 min-w-0">
							<span className="text-muted-foreground shrink-0">
								{t("validation.fields.httpStatus")}
							</span>
							<span>{details.response_code}</span>
						</div>
					)}
					{details?.error_type && (
						<div className="flex gap-2 min-w-0">
							<span className="text-muted-foreground shrink-0">
								{t("validation.fields.errorType")}
							</span>
							<span>{details.error_type}</span>
						</div>
					)}
					{lastValidatedAt && (
						<div className="flex gap-2 min-w-0">
							<span className="text-muted-foreground shrink-0">
								{t("validation.fields.lastChecked")}
							</span>
							<span>{lastValidatedAt}</span>
						</div>
					)}
				</div>
			)}
		</div>
	);
};

const postSecrets = async (
	url: string,
	init: RequestInit,
	fallbackError: string,
): Promise<SettingsOverview> => {
	const response = await fetch(url, init);
	const body = (await response.json()) as {
		error?: string;
		overview?: SettingsOverview;
	};
	if (!response.ok || !body.overview) {
		throw new Error(body.error ?? fallbackError);
	}
	return body.overview;
};

// ── Section ────────────────────────────────────────────────────────────────

/**
 * Step 1: the Meta access token, verify token and App Secret, a live check of
 * the token (works? which app? sees the WABA?) and the stored validation.
 */
export const ChannelCredentialsSection = ({
	step,
	credentialCheck,
	canRunCredentialCheck,
	onRunCredentialCheck,
	onAccessTokenSaved,
}: {
	readonly step: number;
	readonly credentialCheck: CredentialCheckResult;
	readonly canRunCredentialCheck: boolean;
	readonly onRunCredentialCheck: () => void;
	/** A new access token was stored (the live check should re-run). */
	readonly onAccessTokenSaved: () => void;
}) => {
	const { overview, setOverview } = useSettingsOverview();
	const t = useTranslations("settings.channel");
	const embeddedSignup = overview.onboarding.method === "embedded_signup";

	const applyOverview = useCallback(
		(nextOverview: SettingsOverview) => {
			setOverview((current) =>
				current.workspace.id === nextOverview.workspace.id
					? nextOverview
					: current,
			);
		},
		[setOverview],
	);

	// ── Secret writes ────────────────────────────────────────────────────

	const [pendingSecretWrites, setPendingSecretWrites] = useState(0);
	const [tokenEditorVersion, resetTokenEditor] = useState(0);
	const saveSecret = useCallback(
		async (kind: WorkspaceSecretKind, value: string) => {
			setPendingSecretWrites((n) => n + 1);
			try {
				const next = await postSecrets(
					"/api/settings/secrets",
					{
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({ secrets: [{ kind, value }] }),
					},
					"secret_update_failed",
				);
				applyOverview(next);
				if (kind === "meta-access-token") onAccessTokenSaved();
				return next;
			} finally {
				setPendingSecretWrites((n) => n - 1);
			}
		},
		[applyOverview, onAccessTokenSaved],
	);

	const generateVerifyToken = useCallback(async (): Promise<
		string | undefined
	> => {
		try {
			const response = await fetch("/api/settings/secrets/generate", {
				method: "POST",
			});
			const body = (await response.json()) as { token?: string };
			if (!response.ok || !body.token) {
				throw new Error("token_generation_failed");
			}
			// Auto-save the generated token
			await saveSecret("meta-verify-token", body.token);
			return body.token;
		} catch {
			return undefined;
		}
	}, [saveSecret]);

	// ── Stored validation ("Re-validate") ──────────────────────────────────

	const [validationState, setValidationState] = useState<{
		readonly kind: "idle" | "saving" | "saved" | "error";
		readonly message?: string;
	}>({ kind: "idle" });

	const handleValidate = useCallback(() => {
		setValidationState({ kind: "saving", message: t("validation.validating") });
		void postSecrets(
			"/api/settings/secrets/validate",
			{ method: "POST" },
			"secret_validation_failed",
		)
			.then((next) => {
				applyOverview(next);
				setValidationState({
					kind: "saved",
					message: t("validation.complete"),
				});
			})
			.catch((error) => {
				const errorCode =
					error instanceof Error ? error.message : "secret_validation_failed";
				setValidationState({
					kind: "error",
					// Tenant credentials are validated with the workspace's own
					// token only; say so when there is none.
					message:
						errorCode === "missing_access_token"
							? t("validation.missingAccessToken")
							: t("validation.failed", { errorCode }),
				});
			});
	}, [applyOverview, t]);

	const getCredential = useCallback(
		(kind: WorkspaceSecretKind) =>
			overview.developer.credentials.find(
				(c) => c.id === kind && c.managedBy === "workspace",
			),
		[overview.developer.credentials],
	);

	return (
		<SettingsChannelSectionCard
			id={CHANNEL_SECTION_IDS.credentials}
			step={step}
			title={t("providerCredentials.title")}
			description={t("sections.credentials.description")}
		>
			{embeddedSignup ? (
				<p className="rounded-lg border border-border/70 bg-muted/30 p-3 text-sm text-muted-foreground">
					{t("sections.credentials.embeddedSignup")}
				</p>
			) : (
				<div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
					<div className="flex items-start gap-2">
						<TriangleAlertIcon className="size-4 shrink-0 mt-0.5" />
						<div className="space-y-1">
							<p className="font-semibold">
								{t("providerCredentials.warningTitle")}
							</p>
							<p>
								{t.rich("providerCredentials.warningDescription", {
									strong: (chunks) => <strong>{chunks}</strong>,
								})}
							</p>
						</div>
					</div>
				</div>
			)}

			<div className="space-y-8">
				{SECRET_DEFINITIONS.map((secret) => {
					const existing = getCredential(secret.id);
					const isConfigured = existing?.configured === true;
					const maskedValue = existing?.maskedValue ?? undefined;
					const isValid = existing?.validationStatus === "valid";
					const isInvalid = existing?.validationStatus === "invalid";

					let successMsg: string | undefined;
					if (isValid && existing.lastValidatedAt) {
						if (existing.validationDetails?.verified_name) {
							successMsg = t("providerCredentials.savedVerified", {
								name: existing.validationDetails.verified_name,
							});
						} else {
							successMsg = t("providerCredentials.savedValidated", {
								date: existing.lastValidatedAt,
							});
						}
					}

					return (
						<div key={`${overview.workspace.id}:${secret.id}`}>
							<ConfigField
								key={
									secret.id === "meta-access-token"
										? tokenEditorVersion
										: secret.id
								}
								id={`secret-${secret.id}`}
								label={t(secret.labelKey)}
								description={t(secret.descriptionKey)}
								value="" // secrets are never pre-populated
								maskedValue={isConfigured ? maskedValue : undefined}
								isSecret
								isConfigured={isConfigured}
								placeholder={t(`secrets.placeholders.${secret.placeholderKey}`)}
								onSave={async (v) => {
									if (v.includes("••••") || v === maskedValue)
										throw new Error(t("pairing.maskedInput"));
									return saveSecret(secret.id, v);
								}}
								onGenerate={
									secret.canGenerate ? generateVerifyToken : undefined
								}
								canGenerate={secret.canGenerate}
								successMessage={successMsg}
							/>
							{(isInvalid || isValid) && existing && (
								<ValidationDetailPanel
									errorCode={existing.lastErrorCode}
									errorMessage={existing.errorMessage}
									details={existing.validationDetails}
									lastValidatedAt={existing.lastValidatedAt}
									isValid={isValid}
									t={t}
								/>
							)}
						</div>
					);
				})}
				<PhoneDiscoveryPairing
					key={overview.workspace.id}
					signerHint={getCredential("webhook-signing-secret")?.maskedValue}
					onTokenWrite={() => {
						resetTokenEditor((n) => n + 1);
						onAccessTokenSaved();
					}}
					disabled={
						pendingSecretWrites > 0 || validationState.kind === "saving"
					}
				/>
			</div>

			<CredentialCheckPanel
				result={credentialCheck}
				onRun={onRunCredentialCheck}
				canRun={canRunCredentialCheck}
			/>

			{/* Stored validation status of each credential + Re-validate */}
			<div className="space-y-3">
				<div className="flex flex-wrap items-center gap-x-4 gap-y-2">
					{overview.developer.credentials
						.filter((c) => SECRET_DEFINITIONS.some((s) => s.id === c.id))
						.map((cred) => (
							<div key={cred.id} className="flex items-center gap-1.5">
								<span className="text-xs text-muted-foreground">
									{t(
										SECRET_DEFINITIONS.find((s) => s.id === cred.id)
											?.labelKey ?? "secrets.metaAccessToken.label",
									)}
									:
								</span>
								{cred.configured ? (
									<Badge
										variant="outline"
										className="gap-1 bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800"
									>
										<CheckCircle2Icon className="size-3" />
										{t("badges.saved")}
									</Badge>
								) : (
									<Badge variant="outline" className="text-muted-foreground">
										{t("badges.notSet")}
									</Badge>
								)}
								{cred.validationStatus === "valid" ? (
									<Badge variant="secondary">{t("badges.verified")}</Badge>
								) : cred.validationStatus === "invalid" ? (
									<Badge variant="destructive">{t("badges.invalid")}</Badge>
								) : null}
								{cred.validationStatus !== "unknown" && cred.lastValidatedAt ? (
									<time className="text-xs text-muted-foreground">
										{cred.lastValidatedAt}
									</time>
								) : null}
							</div>
						))}
				</div>
				<div>
					<Button
						type="button"
						variant="outline"
						size="sm"
						onClick={handleValidate}
						disabled={validationState.kind === "saving"}
						className="w-full sm:w-auto"
					>
						{validationState.kind === "saving" ? (
							<Loader2Icon className="size-3.5 animate-spin" />
						) : (
							<RefreshCwIcon className="size-3.5" />
						)}
						{validationState.kind === "saving"
							? t("validation.validating")
							: t("validation.revalidate")}
					</Button>
					{validationState.message && validationState.kind !== "saving" ? (
						<p
							className={`mt-1.5 text-xs ${
								validationState.kind === "error"
									? "text-destructive"
									: "text-emerald-600 dark:text-emerald-400"
							}`}
							role={validationState.kind === "error" ? "alert" : "status"}
						>
							{validationState.message}
						</p>
					) : null}
				</div>
			</div>
		</SettingsChannelSectionCard>
	);
};
