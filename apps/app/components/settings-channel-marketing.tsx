"use client";

import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@repo/design-system/components/ui/select";
import { Switch } from "@repo/design-system/components/ui/switch";
import type { SettingsOverview } from "@repo/domain";
import {
	ExternalLinkIcon,
	InfoIcon,
	Loader2Icon,
	RefreshCwIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import { formatDate } from "@/lib/format-date";
import { MetaAdsCredentialsPanel } from "./meta-ads-credentials-panel";
import {
	CHANNEL_SECTION_IDS,
	SettingsChannelSectionCard,
} from "./settings-channel-section-card";
import { useSettingsOverview } from "./settings-context";

/** Saved Meta Ads state, loaded on the server (no token, no Meta call). */
export type MetaAdsInitialState = {
	readonly adAccountId: string | null;
	readonly maskedHint: string | null;
	readonly tokenSource: "meta-ads-token" | "meta-access-token" | "none";
	readonly validationStatus: "valid" | "invalid" | "unknown" | null;
};

// ── Marketing Messages API ─────────────────────────────────────────────────

type MmStatusResult = {
	readonly onboardingStatus: string | null;
	readonly business: {
		readonly id: string;
		readonly name: string | null;
		readonly tosStatus: string | null;
	} | null;
	readonly appId: string | null;
	readonly mmApiEnabled: boolean;
	readonly activatedNow: boolean;
};

const MM_STATUS_ERROR_KEYS = new Set([
	"missing_waba_id",
	"missing_access_token",
	"meta_status_failed",
]);
type MarketingSendMode = "cloud_api" | "mm_api" | "mm_api_strict";

const MM_SEND_MODES: ReadonlyArray<{
	readonly value: MarketingSendMode;
	readonly labelKey:
		| "modes.cloud_api.label"
		| "modes.mm_api.label"
		| "modes.mm_api_strict.label";
	readonly subtitleKey:
		| "modes.cloud_api.subtitle"
		| "modes.mm_api.subtitle"
		| "modes.mm_api_strict.subtitle";
}> = [
	{
		value: "cloud_api",
		labelKey: "modes.cloud_api.label",
		subtitleKey: "modes.cloud_api.subtitle",
	},
	{
		value: "mm_api",
		labelKey: "modes.mm_api.label",
		subtitleKey: "modes.mm_api.subtitle",
	},
	{
		value: "mm_api_strict",
		labelKey: "modes.mm_api_strict.label",
		subtitleKey: "modes.mm_api_strict.subtitle",
	},
] as const;

const MM_SEND_MODE_KEY_BY_VALUE = Object.fromEntries(
	MM_SEND_MODES.map((mode) => [mode.value, mode]),
) as Record<MarketingSendMode, (typeof MM_SEND_MODES)[number]>;

const MmApiPanel = () => {
	const { overview, setOverview } = useSettingsOverview();
	const t = useTranslations("settings.channel.mmApi");
	const channel = overview.channel;
	const tosSigned = channel.mmApiTosSigned ?? false;
	const tosSignedAt = channel.mmApiTosSignedAt ?? null;
	const wabaId = channel.wabaId;

	const [sendMode, setSendMode] = useState<MarketingSendMode>(
		channel.marketingSendMode ?? "cloud_api",
	);
	const [activitySharing, setActivitySharing] = useState<boolean>(
		channel.mmApiMessageActivitySharing !== false,
	);
	const [mmStatus, setMmStatus] = useState<MmStatusResult | null>(null);
	const [statusLoading, setStatusLoading] = useState(false);
	const [statusError, setStatusError] = useState<string | null>(null);
	const [saveState, setSaveState] = useState<{
		kind: "idle" | "saving" | "saved" | "error";
		message?: string;
	}>({ kind: "idle" });

	// Live status from Meta. The route also enables MM API for this workspace's
	// channels when Meta reports ONBOARDED (reconcile; the ToS webhook can be
	// missed). Errors are shown, never swallowed.
	const refreshMmStatus = useCallback(async () => {
		setStatusLoading(true);
		setStatusError(null);
		try {
			const res = await fetch("/api/settings/mm-api/status", {
				method: "POST",
				cache: "no-store",
			});
			const body = (await res.json().catch(() => ({}))) as Partial<
				MmStatusResult & {
					error: string;
					meta: { code?: number; message?: string };
					overview: SettingsOverview;
				}
			>;
			if (!res.ok) {
				const code = body.error ?? `http_${res.status}`;
				setStatusError(
					MM_STATUS_ERROR_KEYS.has(code)
						? t(`errors.${code}` as "errors.missing_waba_id", {
								detail: body.meta?.message ?? String(body.meta?.code ?? ""),
							})
						: t("errors.generic", { errorCode: code }),
				);
				return;
			}
			setMmStatus({
				onboardingStatus: body.onboardingStatus ?? null,
				business: body.business ?? null,
				appId: body.appId ?? null,
				mmApiEnabled: Boolean(body.mmApiEnabled),
				activatedNow: Boolean(body.activatedNow),
			});
			if (body.overview) setOverview(body.overview);
		} catch (error) {
			setStatusError(
				t("errors.generic", {
					errorCode: error instanceof Error ? error.message : "unknown",
				}),
			);
		} finally {
			setStatusLoading(false);
		}
	}, [setOverview, t]);

	useEffect(() => {
		if (!wabaId || !/^\d+$/.test(wabaId)) return;
		void refreshMmStatus();
	}, [wabaId, refreshMmStatus]);

	const handleSave = useCallback(async () => {
		setSaveState({ kind: "saving", message: t("saving") });
		try {
			const res = await fetch("/api/settings/mm-api", {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					marketing_send_mode: sendMode,
					mm_api_message_activity_sharing: activitySharing,
				}),
			});
			const body = (await res.json()) as {
				error?: string;
				overview?: SettingsOverview;
			};
			if (!res.ok || !body.overview) {
				throw new Error(body.error ?? "save_failed");
			}
			setOverview(body.overview);
			setSaveState({ kind: "saved", message: t("saved") });
		} catch (error) {
			setSaveState({
				kind: "error",
				message: t("unableToSave", {
					errorCode: error instanceof Error ? error.message : "unknown",
				}),
			});
		}
	}, [sendMode, activitySharing, setOverview, t]);

	const mmApiActive = mmStatus?.mmApiEnabled ?? tosSigned;
	const mmApiRequiresOnboarding =
		(sendMode === "mm_api" || sendMode === "mm_api_strict") && !mmApiActive;
	const onboardingStatus = mmStatus?.onboardingStatus ?? null;
	const whatsappManagerUrl = mmStatus?.business?.id
		? `https://business.facebook.com/latest/whatsapp_manager/overview?business_id=${encodeURIComponent(mmStatus.business.id)}`
		: "https://business.facebook.com/latest/whatsapp_manager/overview";
	const appDashboardUrl = mmStatus?.appId
		? `https://developers.facebook.com/apps/${encodeURIComponent(mmStatus.appId)}/`
		: "https://developers.facebook.com/apps/";

	const statusBadge = (status: string | null) => {
		if (status === "ONBOARDED" || status === "TERM_OF_SERVICE_SIGNED") {
			return (
				<Badge
					variant="outline"
					className="bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800"
				>
					{status === "ONBOARDED"
						? t("statuses.onboarded")
						: t("businessStatuses.termsSigned")}
				</Badge>
			);
		}
		if (status === "ELIGIBLE") {
			return (
				<Badge
					variant="outline"
					className="bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/30 dark:text-amber-400 dark:border-amber-800"
				>
					{t("statuses.eligible")}
				</Badge>
			);
		}
		if (status === "PENDING_INTERNAL_SETUP" || status === "REQUEST_SENT") {
			return (
				<Badge variant="outline" className="text-muted-foreground">
					{status === "PENDING_INTERNAL_SETUP"
						? t("statuses.pendingInternalSetup")
						: t("businessStatuses.requestSent")}
				</Badge>
			);
		}
		if (status === "NOT_STARTED") {
			return (
				<Badge variant="outline" className="text-muted-foreground">
					{t("statuses.notStarted")}
				</Badge>
			);
		}
		if (status) {
			return (
				<Badge variant="outline" className="text-muted-foreground font-mono">
					{status}
				</Badge>
			);
		}
		return null;
	};

	return (
		<div className="space-y-6" data-testid="mm-api-panel">
			{/* Header */}
			<div className="space-y-1">
				<h3 className="text-sm font-semibold">{t("title")}</h3>
				<p className="text-sm text-muted-foreground">{t("description")}</p>
			</div>

			{/* Onboarding status (live from Meta) */}
			<div className="space-y-3">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<div className="space-y-1.5 text-sm">
						<div className="flex flex-wrap items-center gap-2">
							<span className="text-muted-foreground">
								{t("wabaStatusLabel")}
							</span>
							{statusLoading && !mmStatus ? (
								<Badge
									variant="outline"
									className="text-muted-foreground gap-1"
								>
									<Loader2Icon className="size-3 animate-spin" />
									{t("checking")}
								</Badge>
							) : (
								statusBadge(onboardingStatus)
							)}
						</div>
						{mmStatus?.business ? (
							<div className="flex flex-wrap items-center gap-2">
								<span className="text-muted-foreground">
									{t("businessStatusLabel")}
								</span>
								{statusBadge(mmStatus.business.tosStatus)}
							</div>
						) : null}
						<div className="flex flex-wrap items-center gap-2">
							<span className="text-muted-foreground">
								{t("switchbordStatusLabel")}
							</span>
							{mmApiActive ? (
								<Badge
									variant="outline"
									className="bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800"
								>
									{t("activeInSwitchbord")}
								</Badge>
							) : (
								<Badge variant="outline" className="text-muted-foreground">
									{t("inactiveInSwitchbord")}
								</Badge>
							)}
						</div>
					</div>
					<Button
						type="button"
						size="sm"
						variant="outline"
						disabled={statusLoading}
						onClick={() => void refreshMmStatus()}
						className="gap-1.5"
					>
						{statusLoading ? (
							<Loader2Icon className="size-3.5 animate-spin" />
						) : (
							<RefreshCwIcon className="size-3.5" />
						)}
						{statusLoading ? t("refreshing") : t("refresh")}
					</Button>
				</div>

				{statusError ? (
					<p className="text-xs text-destructive" role="alert">
						{statusError}
					</p>
				) : null}

				{mmStatus?.activatedNow ? (
					<p
						className="text-xs text-emerald-700 dark:text-emerald-400"
						role="status"
					>
						{t("activatedNow")}
					</p>
				) : null}

				{mmApiActive && tosSignedAt ? (
					<p className="text-xs text-muted-foreground">
						{t("tosSigned")}{" "}
						<span className="font-medium text-foreground">
							{formatDate(tosSignedAt)}
						</span>
					</p>
				) : null}

				{onboardingStatus === "PENDING_INTERNAL_SETUP" ? (
					<p className="text-xs text-muted-foreground">{t("pendingHint")}</p>
				) : null}

				{onboardingStatus && onboardingStatus !== "ONBOARDED" ? (
					<div className="rounded-lg border border-border/70 bg-muted/30 p-3 space-y-2 text-sm">
						<p className="font-medium">{t("howToTitle")}</p>
						<p className="text-xs text-muted-foreground">{t("howToDirect")}</p>
						<ol className="list-decimal pl-5 space-y-1.5 text-xs">
							<li>
								{t("stepWhatsAppManager")}{" "}
								<a
									href={whatsappManagerUrl}
									target="_blank"
									rel="noopener noreferrer"
									className="inline-flex items-center gap-1 text-primary hover:underline"
								>
									{t("openWhatsAppManager")}
									<ExternalLinkIcon className="size-3" />
								</a>
							</li>
							<li>
								{t("stepAppDashboard")}{" "}
								<a
									href={appDashboardUrl}
									target="_blank"
									rel="noopener noreferrer"
									className="inline-flex items-center gap-1 text-primary hover:underline"
								>
									{t("openAppDashboard")}
									<ExternalLinkIcon className="size-3" />
								</a>
							</li>
							<li>{t("stepRefresh")}</li>
						</ol>
					</div>
				) : null}
			</div>

			{/* Marketing send mode */}
			<div className="space-y-2">
				<label
					htmlFor="mm-send-mode"
					className="text-sm font-medium leading-none"
				>
					{t("marketingSendMode")}
				</label>
				<Select
					value={sendMode}
					onValueChange={(v) => setSendMode(v as MarketingSendMode)}
				>
					<SelectTrigger id="mm-send-mode" className="w-full md:w-96">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{MM_SEND_MODES.map((option) => (
							<SelectItem key={option.value} value={option.value}>
								<div className="flex flex-col items-start">
									<span className="font-medium">{t(option.labelKey)}</span>
									<span className="text-xs text-muted-foreground">
										{t(option.subtitleKey)}
									</span>
								</div>
							</SelectItem>
						))}
					</SelectContent>
				</Select>
				<p className="text-xs text-muted-foreground">
					{t(MM_SEND_MODE_KEY_BY_VALUE[sendMode].subtitleKey)}
				</p>

				{/* Warning if trying to use MM API without having signed ToS */}
				{mmApiRequiresOnboarding && (
					<div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
						<div className="flex items-start gap-2">
							<InfoIcon className="size-4 shrink-0 mt-0.5" />
							<div>
								<p className="font-medium">{t("notOnboardedTitle")}</p>
								<p className="text-xs mt-0.5">{t("notOnboardedDescription")}</p>
							</div>
						</div>
					</div>
				)}
			</div>

			{/* Message activity sharing toggle */}
			<div className="space-y-1.5">
				<div className="flex items-center justify-between gap-3">
					<div className="flex-1 min-w-0 space-y-0.5">
						<p className="text-sm font-medium leading-none">
							{t("activitySharing.title")}
						</p>
						<p className="text-xs text-muted-foreground">
							{t("activitySharing.description")}
						</p>
					</div>
					<Switch
						id="mm-activity-sharing"
						aria-label={t("activitySharing.title")}
						checked={activitySharing}
						onCheckedChange={setActivitySharing}
					/>
				</div>
			</div>

			{/* BORD-367: Marketing Message Limits info card */}
			<div className="rounded-lg border border-border/70 bg-muted/30 p-4 space-y-3">
				<div className="flex items-start gap-2">
					<InfoIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
					<div className="space-y-1">
						<p className="text-sm font-semibold leading-none">
							{t("limits.title")}
						</p>
						<p className="text-xs text-muted-foreground leading-relaxed">
							{t("limits.frequencyCap")}
						</p>
						<p className="text-xs text-muted-foreground leading-relaxed">
							{t.rich("limits.optOut", {
								code: (chunks) => (
									<span className="font-mono text-xs">{chunks}</span>
								),
							})}
						</p>
						<p className="text-xs text-muted-foreground leading-relaxed">
							{t("limits.readRate")}
						</p>
						<a
							href="https://developers.facebook.com/docs/whatsapp/marketing-messages/messaging-limits"
							target="_blank"
							rel="noopener noreferrer"
							className="inline-flex items-center gap-1 text-xs text-primary hover:underline mt-1"
						>
							{t("limits.docs")}
							<ExternalLinkIcon className="size-3" />
						</a>
					</div>
				</div>
			</div>

			{/* Save button */}
			<div className="flex flex-col sm:flex-row sm:items-center gap-3">
				<Button
					type="button"
					onClick={() => void handleSave()}
					disabled={saveState.kind === "saving"}
					size="sm"
					className="w-full sm:w-auto"
				>
					{saveState.kind === "saving" ? (
						<>
							<Loader2Icon className="size-3.5 animate-spin" />
							{t("saving")}
						</>
					) : (
						t("save")
					)}
				</Button>
				{saveState.message && saveState.kind !== "saving" ? (
					<span
						className={`text-xs ${
							saveState.kind === "error"
								? "text-destructive"
								: "text-emerald-600 dark:text-emerald-400"
						}`}
						role={saveState.kind === "error" ? "alert" : "status"}
					>
						{saveState.message}
					</span>
				) : null}
			</div>
		</div>
	);
};

// ── Section ────────────────────────────────────────────────────────────────

/** Step 5: Marketing Messages API (live Meta status) and Meta Ads. */
export const ChannelMarketingSection = ({
	step,
	metaAds,
}: {
	readonly step: number;
	readonly metaAds?: MetaAdsInitialState;
}) => {
	const t = useTranslations("settings.channel.sections.marketing");
	return (
		<SettingsChannelSectionCard
			id={CHANNEL_SECTION_IDS.marketing}
			step={step}
			title={t("title")}
			description={t("description")}
		>
			<MmApiPanel />
			<div className="border-t border-border/70 pt-6">
				{/* BORD-849/BORD-852: Meta Marketing API credentials, with the saved state. */}
				<MetaAdsCredentialsPanel
					initialAdAccountId={metaAds?.adAccountId}
					initialMaskedHint={metaAds?.maskedHint}
					initialValidationStatus={metaAds?.validationStatus}
					initialReuseWhatsappToken={
						metaAds?.tokenSource === "meta-access-token"
					}
				/>
			</div>
		</SettingsChannelSectionCard>
	);
};
