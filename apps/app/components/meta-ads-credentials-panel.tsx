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
import { Input } from "@repo/design-system/components/ui/input";
import { SecretInput } from "@repo/design-system/components/ui/secret-input";
import { Switch } from "@repo/design-system/components/ui/switch";
import { CheckCircle2Icon, MegaphoneIcon, ShieldCheckIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";

const AD_ACCOUNT_PATTERN = /^act_[0-9]+$/;

type AdsCredentialResponse = {
	readonly ok?: boolean;
	readonly error?: string;
	readonly maskedHint?: string | null;
	readonly tokenSource?: "meta-ads-token" | "meta-access-token" | "none";
	readonly adAccountId?: string;
	readonly validationStatus?: "valid" | "invalid" | "unknown";
	readonly errorCode?: string;
};

type PanelState = {
	readonly status:
		| "idle"
		| "saving"
		| "valid"
		| "invalid"
		| "unknown"
		| "error";
	readonly message?: string;
};

/**
 * BORD-849: Meta Ads / Marketing API credential section.
 *
 * Write-only token input (shows a masked hint after save), an ad-account id
 * input validated against ^act_<digits>$, a "Reuse WhatsApp token" toggle, and
 * a Save & validate button. The token is never echoed back from the server;
 * only a masked hint + validation status are surfaced.
 */
export const MetaAdsCredentialsPanel = ({
	initialAdAccountId,
	initialMaskedHint,
	initialValidationStatus,
	initialReuseWhatsappToken,
}: {
	initialAdAccountId?: string | null;
	initialMaskedHint?: string | null;
	initialValidationStatus?: "valid" | "invalid" | "unknown" | null;
	/** The saved ad account validates with the WhatsApp token. */
	initialReuseWhatsappToken?: boolean;
}) => {
	const t = useTranslations("settings.metaAds");

	const [adsToken, setAdsToken] = useState("");
	const [reuseWhatsappToken, setReuseWhatsappToken] = useState(
		initialReuseWhatsappToken === true,
	);
	const [adAccountId, setAdAccountId] = useState(initialAdAccountId ?? "");
	const [maskedHint, setMaskedHint] = useState<string | null>(
		initialMaskedHint ?? null,
	);
	const [validationStatus, setValidationStatus] = useState<
		"valid" | "invalid" | "unknown" | null
	>(initialValidationStatus ?? null);
	const [state, setState] = useState<PanelState>({ status: "idle" });
	const [, startTransition] = useTransition();

	const adAccountValid =
		adAccountId.trim().length === 0 ||
		AD_ACCOUNT_PATTERN.test(adAccountId.trim());
	const canSubmit =
		AD_ACCOUNT_PATTERN.test(adAccountId.trim()) &&
		(reuseWhatsappToken || adsToken.trim().length > 0 || Boolean(maskedHint));

	const statusLabel = (() => {
		switch (validationStatus) {
			case "valid":
				return t("statusValid");
			case "invalid":
				return t("statusInvalid");
			default:
				return t("statusUnknown");
		}
	})();

	const handleSubmit = () => {
		if (!AD_ACCOUNT_PATTERN.test(adAccountId.trim())) {
			setState({ status: "error", message: t("adAccountInvalid") });
			return;
		}
		setState({ status: "saving", message: t("validating") });
		startTransition(() => {
			void fetch("/api/settings/meta/ads-credentials", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					metaAdAccountId: adAccountId.trim(),
					adsToken:
						!reuseWhatsappToken && adsToken.trim().length > 0
							? adsToken.trim()
							: undefined,
					reuseWhatsappToken: reuseWhatsappToken || undefined,
				}),
			})
				.then(async (response) => {
					const body = (await response.json()) as AdsCredentialResponse;
					if (!response.ok) {
						const code = body.error ?? "ads_credential_update_failed";
						if (code === "workspace_secret_store_unavailable") {
							throw new Error("__store_unavailable__");
						}
						throw new Error(code);
					}
					// Never store the token; clear the write-only input.
					setAdsToken("");
					if (typeof body.maskedHint === "string") {
						setMaskedHint(body.maskedHint);
					}
					setValidationStatus(body.validationStatus ?? "unknown");
					if (body.validationStatus === "valid") {
						setState({ status: "valid", message: t("validationOk") });
					} else if (body.validationStatus === "invalid") {
						setState({
							status: "invalid",
							message: t("validationFailed", {
								code: body.errorCode ?? "meta_ads_validation_failed",
							}),
						});
					} else {
						setState({ status: "unknown", message: t("missingToken") });
					}
				})
				.catch((error) => {
					const code =
						error instanceof Error
							? error.message
							: "ads_credential_update_failed";
					if (code === "__store_unavailable__") {
						setState({ status: "error", message: t("storeUnavailable") });
						return;
					}
					setState({ status: "error", message: t("errorGeneric", { code }) });
				});
		});
	};

	return (
		<Card className="border-border/70">
			<CardHeader className="pb-3">
				<div className="flex items-center justify-between gap-3">
					<CardTitle className="text-sm font-semibold flex items-center gap-1.5">
						<MegaphoneIcon className="size-4" />
						{t("title")}
					</CardTitle>
					<div className="flex items-center gap-2">
						{maskedHint ? (
							<Badge
								className="gap-1 bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800"
								variant="outline"
							>
								<CheckCircle2Icon className="size-3" />
								{t("saved")}
							</Badge>
						) : (
							<Badge variant="outline" className="text-muted-foreground">
								{t("notSet")}
							</Badge>
						)}
						{validationStatus && validationStatus !== "unknown" ? (
							<Badge
								variant={
									validationStatus === "valid" ? "outline" : "destructive"
								}
								className={
									validationStatus === "valid"
										? "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800"
										: undefined
								}
							>
								{statusLabel}
							</Badge>
						) : null}
					</div>
				</div>
				<CardDescription className="text-xs">
					{t("description")}
				</CardDescription>
			</CardHeader>
			<CardContent className="pt-0">
				<FieldSet>
					<FieldGroup className="gap-4">
						{/* Reuse WhatsApp token toggle */}
						<div className="flex items-start justify-between gap-3 rounded-lg border border-border/70 px-3 py-2">
							<div className="space-y-0.5">
								<p className="text-sm font-medium">{t("reuseLabel")}</p>
								<p className="text-xs text-muted-foreground">
									{t("reuseHelper")}
								</p>
							</div>
							<Switch
								aria-label={t("reuseLabel")}
								checked={reuseWhatsappToken}
								onCheckedChange={(checked) => {
									setReuseWhatsappToken(checked);
									if (checked) {
										setAdsToken("");
									}
								}}
							/>
						</div>

						{/* Ads token (write-only) */}
						{reuseWhatsappToken ? null : (
							<Field>
								<FieldLabel htmlFor="meta-ads-token" className="text-xs">
									{t("tokenLabel")}
									<FieldInfoTooltip>{t("tokenTooltip")}</FieldInfoTooltip>
								</FieldLabel>
								<SecretInput
									autoComplete="off"
									id="meta-ads-token"
									onChange={setAdsToken}
									placeholder={t("tokenPlaceholder")}
									value={adsToken}
								/>
								<p className="text-xs text-muted-foreground">
									{t("tokenHelper")}
								</p>
								{maskedHint ? (
									<p className="font-mono text-xs text-muted-foreground">
										{t("savedHintLabel")}: {maskedHint}
									</p>
								) : null}
							</Field>
						)}

						{/* Ad account id */}
						<Field>
							<FieldLabel htmlFor="meta-ad-account-id" className="text-xs">
								{t("adAccountLabel")}
							</FieldLabel>
							<Input
								aria-invalid={!adAccountValid}
								autoComplete="off"
								id="meta-ad-account-id"
								onChange={(event) => setAdAccountId(event.target.value)}
								placeholder={t("adAccountPlaceholder")}
								value={adAccountId}
							/>
							<p className="text-xs text-muted-foreground">
								{t("adAccountHelper")}
							</p>
							{!adAccountValid ? (
								<p className="text-xs text-destructive">
									{t("adAccountInvalid")}
								</p>
							) : null}
						</Field>
					</FieldGroup>
				</FieldSet>

				<div className="mt-3 flex items-center justify-between gap-3">
					<p className="text-xs">
						{state.message ? (
							<span
								role={
									state.status === "error" || state.status === "invalid"
										? "alert"
										: "status"
								}
								className={
									state.status === "error" || state.status === "invalid"
										? "text-destructive"
										: state.status === "valid"
											? "text-emerald-600 dark:text-emerald-400"
											: "text-muted-foreground"
								}
							>
								{state.message}
							</span>
						) : null}
					</p>
					<Button
						disabled={state.status === "saving" || !canSubmit}
						onClick={handleSubmit}
						size="sm"
						type="button"
						variant="secondary"
					>
						<ShieldCheckIcon className="size-3" />
						{state.status === "saving" ? t("validating") : t("validateButton")}
					</Button>
				</div>
			</CardContent>
		</Card>
	);
};
