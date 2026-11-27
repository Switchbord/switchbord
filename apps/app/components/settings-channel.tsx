"use client";

import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@repo/design-system/components/ui/dialog";
import { Input } from "@repo/design-system/components/ui/input";
import { Label } from "@repo/design-system/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@repo/design-system/components/ui/select";
import { Switch } from "@repo/design-system/components/ui/switch";
import type {
	ChannelSettingsSummary,
	CredentialValidationDetails,
	SettingsOverview,
	WorkspaceSecretKind,
} from "@repo/domain";
import {
	CheckCircle2Icon,
	ChevronRightIcon,
	CircleIcon,
	ExternalLinkIcon,
	InfoIcon,
	Loader2Icon,
	PlusIcon,
	RefreshCwIcon,
	TriangleAlertIcon,
} from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useTranslations } from "next-intl";
import {
	type FormEvent,
	useCallback,
	useEffect,
	useState,
	useTransition,
} from "react";
import {
	type ChannelRegistrationBadge,
	type ChannelRegistrationStatus,
	deriveRegistrationBadge,
	isRegistrableChannel,
} from "@/lib/channel-registration-view";
import { formatDate } from "@/lib/format-date";
import { ChannelRegistrationPanel } from "./channel-registration-panel";
import { ClickToChatGenerator } from "./click-to-chat-generator";
import { ConfigField } from "./config-field";
import { ConfigToggle } from "./config-toggle";
import { MetaAdsCredentialsPanel } from "./meta-ads-credentials-panel";
import { MetaIdField } from "./meta-id-field";
import { PhoneDiscoveryPairing } from "./phone-discovery-pairing";
import { QrCodeCard } from "./qr-code-card";
import { useSettingsOverview } from "./settings-context";
import { WebhookDeliveryPanel } from "./webhook-delivery-panel";

// ── Auto-reply types ────────────────────────────────────────────────────────

type AutoReplyMode = "off" | "draft" | "auto_send";
type SelectableAutoReplyMode = Exclude<AutoReplyMode, "auto_send">;

interface AiAgentSummary {
	readonly id: string;
	readonly name: string;
}

const AUTO_REPLY_MODES: ReadonlyArray<{
	readonly value: SelectableAutoReplyMode;
	readonly labelKey: "modes.off.label" | "modes.draft.label";
	readonly subtitleKey: "modes.off.subtitle" | "modes.draft.subtitle";
}> = [
	{
		value: "off",
		labelKey: "modes.off.label",
		subtitleKey: "modes.off.subtitle",
	},
	{
		value: "draft",
		labelKey: "modes.draft.label",
		subtitleKey: "modes.draft.subtitle",
	},
] as const;

const AUTO_REPLY_MODE_KEY_BY_VALUE = Object.fromEntries(
	AUTO_REPLY_MODES.map((mode) => [mode.value, mode]),
) as Record<SelectableAutoReplyMode, (typeof AUTO_REPLY_MODES)[number]>;

const NO_AGENT_VALUE = "__none__";

// ── Placeholder detection ──────────────────────────────────────────────────

const PLACEHOLDER_IDS = new Set([
	"12345",
	"123456123",
	"default-phone",
	"pnid-live-1",
	"waba-default",
	"waba-1",
	"waba-test-live",
	"0",
	"",
]);

const isPlaceholder = (value: string | undefined | null): boolean => {
	if (!value) return true;
	return PLACEHOLDER_IDS.has(value);
};

// ── Masking helpers ─────────────────────────────────────────────────────────

const maskId = (value: string): string => {
	if (!value || value.length < 9)
		return "\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022";
	const first4 = value.slice(0, 4);
	const last4 = value.slice(-4);
	return `${first4}\u2022\u2022\u2022\u2022${last4}`;
};

const _maskSecret = (value: string): string => {
	if (!value || value.length < 5)
		return "\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022";
	const first4 = value.slice(0, 4);
	return `${first4}\u2022\u2022\u2022\u2022`;
};

const _maskSecretWithLast4 = (last4: string | undefined): string => {
	if (!last4) return "\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022";
	return `\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022${last4}`;
};

// ── Secret field definitions ────────────────────────────────────────────────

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

// ── Quality rating display ─────────────────────────────────────────────────

const qualityStars = (rating: string | undefined): string => {
	if (!rating) return "";
	const normalized = rating.toLowerCase();
	let stars = 3;
	if (normalized.includes("green")) stars = 4;
	else if (normalized.includes("yellow")) stars = 2;
	else if (normalized.includes("red")) stars = 1;
	return `${"\u2605".repeat(stars)}${"\u2606".repeat(5 - stars)}`;
};

const qualityColor = (rating: string | undefined): string => {
	if (!rating) return "text-muted-foreground";
	const normalized = rating.toLowerCase();
	if (normalized.includes("green"))
		return "text-emerald-600 dark:text-emerald-400";
	if (normalized.includes("yellow"))
		return "text-amber-600 dark:text-amber-400";
	if (normalized.includes("red")) return "text-red-600 dark:text-red-400";
	return "text-muted-foreground";
};

const formatOptionalValue = (
	value: string | undefined | null,
	fallback: string,
): string => {
	if (!value || isPlaceholder(value)) return fallback;
	return value;
};

const syncChannelsIntoOverview = (
	overview: SettingsOverview,
	channels: readonly ChannelSettingsSummary[],
): SettingsOverview => {
	const nextDefault = channels.find((item) => item.isDefault) ?? channels[0];
	return {
		...overview,
		channel: nextDefault ?? overview.channel,
		channels,
	};
};

type ChannelInventoryRequestBody = {
	readonly channel?: ChannelSettingsSummary;
	readonly channels?: readonly ChannelSettingsSummary[];
	readonly error?: string;
};

const readChannelInventoryResponse = async (
	response: Response,
): Promise<ChannelInventoryRequestBody> => {
	const body = (await response
		.json()
		.catch(() => ({}))) as ChannelInventoryRequestBody;
	if (!response.ok) {
		throw new Error(body.error ?? "channel_inventory_request_failed");
	}
	return body;
};

const EMPTY_ADD_CHANNEL_FORM = {
	displayName: "",
	phoneNumberId: "",
	wabaId: "",
	phoneNumberE164: "",
	channelType: "production" as "test" | "production",
	isActive: true,
};

// ── Friendly error messages ────────────────────────────────────────────────

// ── Meta error code hints ──────────────────────────────────────────────────

type ChannelTranslator = ReturnType<typeof useTranslations<"settings.channel">>;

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

// ── Main component ─────────────────────────────────────────────────────────

export const SettingsChannelSection = () => {
	const { overview, setOverview } = useSettingsOverview();
	const t = useTranslations("settings.channel");
	const [, startTransition] = useTransition();
	// BORD-1133: Meta registration state per channel, reported by the inventory
	// rows' registration panels (absent = not read yet / not registrable).
	const [registrationBadges, setRegistrationBadges] = useState<
		Readonly<Record<string, ChannelRegistrationBadge>>
	>({});

	const handleRegistrationStatus = useCallback(
		(channelId: string, status: ChannelRegistrationStatus | null) => {
			const badge = deriveRegistrationBadge(status);
			setRegistrationBadges((current) =>
				current[channelId] === badge
					? current
					: { ...current, [channelId]: badge },
			);
		},
		[],
	);

	// ── Channel field state ───────────────────────────────────────────────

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

	// ── Channel field save handler ───────────────────────────────────────

	const saveChannelField = useCallback(
		(field: string, value: string | boolean) =>
			new Promise<SettingsOverview>((resolve, reject) => {
				startTransition(() => {
					void fetch("/api/settings/channel-field", {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({ field, value }),
					})
						.then(async (response) => {
							const body = (await response.json()) as {
								error?: string;
								overview?: SettingsOverview;
							};
							if (!response.ok || !body.overview) {
								throw new Error(body.error ?? "save_failed");
							}
							applyOverview(body.overview);
							resolve(body.overview);
						})
						.catch(reject);
				});
			}),
		[applyOverview, startTransition],
	);

	// ── Secret save handler ──────────────────────────────────────────────

	const [pendingSecretWrites, setPendingSecretWrites] = useState(0);
	const [tokenEditorVersion, resetTokenEditor] = useState(0);
	const saveSecret = useCallback(
		(kind: WorkspaceSecretKind, value: string) =>
			new Promise<SettingsOverview>((resolve, reject) => {
				setPendingSecretWrites((n) => n + 1);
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
							applyOverview(body.overview);
							resolve(body.overview);
						})
						.catch(reject)
						.finally(() => setPendingSecretWrites((n) => n - 1));
				});
			}),
		[applyOverview, startTransition],
	);

	// ── Generate verify token handler ────────────────────────────────────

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
			await saveSecret("meta-verify-token", body.token as string);
			return body.token as string;
		} catch {
			return undefined;
		}
	}, [saveSecret]);

	// ── Validate credentials handler ─────────────────────────────────────

	const [validationState, setValidationState] = useState<{
		kind: "idle" | "saving" | "saved" | "error";
		message?: string;
	}>({ kind: "idle" });

	const handleValidate = useCallback(() => {
		setValidationState({ kind: "saving", message: t("validation.validating") });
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
					applyOverview(body.overview);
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
		});
	}, [applyOverview, startTransition, t]);

	// ── Resolve credential statuses ──────────────────────────────────────

	const getCredential = useCallback(
		(kind: WorkspaceSecretKind) => {
			return overview.developer.credentials.find(
				(c) => c.id === kind && c.managedBy === "workspace",
			);
		},
		[overview.developer.credentials],
	);

	const webhookEndpoint = overview.developer.endpoints.find(
		(endpoint) => endpoint.id === "meta-webhook",
	);

	// ── Computed masking for channel fields ───────────────────────────────

	const channel = overview.channel;
	const channels =
		overview.channels && overview.channels.length > 0
			? overview.channels
			: [overview.channel];
	const phoneNumberIdIsReal = !isPlaceholder(channel.phoneNumberId);
	const wabaIdIsReal = !isPlaceholder(channel.wabaId);
	// BORD-1133: when Meta's status is known, "Connected" also requires the
	// number to be registered on the Cloud API (or managed via coexistence).
	const idsConfigured = phoneNumberIdIsReal && wabaIdIsReal;
	const defaultRegistrationBadge =
		registrationBadges[
			`${channel.id}:${channel.phoneNumberId}:${channel.wabaId}`
		];
	const awaitingRegistration =
		idsConfigured &&
		(defaultRegistrationBadge === "pending" ||
			defaultRegistrationBadge === "needs_verification");
	const showConnected = idsConfigured && !awaitingRegistration;

	// ── Render ───────────────────────────────────────────────────────────

	return (
		<div className="flex flex-col gap-8 w-full min-w-0 overflow-hidden">
			{/* Page header */}
			<div className="space-y-1">
				<h1 className="text-xl font-semibold tracking-tight">
					{t("header.title")}
				</h1>
				<p className="text-sm text-muted-foreground">
					{t("header.description")}
				</p>
			</div>

			{/* Getting started link */}
			<Link
				className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground transition-colors"
				href={"/settings/getting-started" as Route}
			>
				<span className="text-emerald-600 dark:text-emerald-400">↗</span>
				{t("header.gettingStarted")}
			</Link>

			<ChannelInventorySection
				channels={channels}
				setOverview={setOverview}
				onRegistrationStatus={handleRegistrationStatus}
			/>

			{/* ── Channel identity section ──────────────────────────────────────── */}
			<section className="rounded-lg border border-border/70 p-4 md:p-6 space-y-8">
				<h2 className="text-base font-semibold tracking-tight">
					{t("identity.title")}
				</h2>

				<ConfigField
					id="channel-display-name"
					label={t("identity.displayName.label")}
					description={t("identity.displayName.description")}
					value={channel.displayName}
					placeholder={t("identity.displayName.placeholder")}
					onSave={(v) => saveChannelField("displayName", v)}
				/>

				<MetaIdField
					id="channel-phone-number-id"
					kind="phoneNumberId"
					label={t("identity.phoneNumberId.label")}
					description={t("identity.phoneNumberId.description")}
					value={phoneNumberIdIsReal ? channel.phoneNumberId : ""}
					maskedValue={
						phoneNumberIdIsReal ? maskId(channel.phoneNumberId) : undefined
					}
					isConfigured={phoneNumberIdIsReal}
					placeholder={t("dialog.phoneNumberIdPlaceholder")}
					externalUrl="https://business.facebook.com/wa/manage/phone-numbers/"
					findSteps={[
						t("identity.phoneNumberId.findSteps.openBusiness"),
						t("identity.phoneNumberId.findSteps.openManager"),
						t("identity.phoneNumberId.findSteps.openPhoneNumbers"),
						t("identity.phoneNumberId.findSteps.copyId"),
					]}
					onSave={(v) => saveChannelField("phoneNumberId", v)}
				/>

				<MetaIdField
					id="channel-waba-id"
					kind="wabaId"
					label={t("identity.wabaId.label")}
					description={t("identity.wabaId.description")}
					value={wabaIdIsReal ? channel.wabaId : ""}
					maskedValue={wabaIdIsReal ? maskId(channel.wabaId) : undefined}
					isConfigured={wabaIdIsReal}
					placeholder={t("dialog.wabaIdPlaceholder")}
					externalUrl="https://business.facebook.com/settings/whatsapp-business-accounts/"
					findSteps={[
						t("identity.wabaId.findSteps.openSettings"),
						t("identity.wabaId.findSteps.expandAccounts"),
						t("identity.wabaId.findSteps.selectWaba"),
					]}
					onSave={(v) => saveChannelField("wabaId", v)}
				/>

				<ConfigField
					id="channel-phone-e164"
					label={t("identity.displayPhone.label")}
					description={t("identity.displayPhone.description")}
					value={
						!isPlaceholder(channel.phoneNumberE164)
							? channel.phoneNumberE164
							: ""
					}
					placeholder="+1 555 123 4567"
					onSave={(v) => saveChannelField("phoneNumberE164", v)}
				/>

				<ConfigToggle
					id="channel-active"
					label={t("identity.active.label")}
					description={t("identity.active.description")}
					checked={channel.isActive}
					onSave={async (v) => {
						await saveChannelField("isActive", v);
					}}
				/>
			</section>

			{/* ── Click-to-Chat QR code section ──────────────────────────────── */}
			{!isPlaceholder(channel.phoneNumberE164) && (
				<section className="rounded-lg border border-border/70 p-4 md:p-6 space-y-4">
					<div className="space-y-1">
						<h2 className="text-base font-semibold tracking-tight">
							{t("qr.title")}
						</h2>
						<p className="text-sm text-muted-foreground">
							{t("qr.description")}
						</p>
					</div>
					<QrCodeCard
						phoneNumber={channel.phoneNumberE164.replace(/[^0-9]/g, "")}
					/>
				</section>
			)}

			{/* ── Click-to-Chat link generator section ────────────────────────── */}
			{!isPlaceholder(channel.phoneNumberE164) && (
				<section className="rounded-lg border border-border/70 p-4 md:p-6 space-y-4">
					<div className="space-y-1">
						<h2 className="text-base font-semibold tracking-tight">
							{t("clickToChat.title")}
						</h2>
						<p className="text-sm text-muted-foreground">
							{t("clickToChat.description")}
						</p>
					</div>
					<ClickToChatGenerator
						phoneNumber={channel.phoneNumberE164.replace(/[^0-9]/g, "")}
					/>
				</section>
			)}

			{/* ── Auto-reply section ──────────────────────────────────────────── */}
			<AutoReplySection saveChannelField={saveChannelField} />

			{/* ── Marketing Messages API section ───────────────────────────────── */}
			<MmApiSection />

			{/* ── Provider credentials section ──────────────────────────────────── */}
			<section className="rounded-lg border border-border/70 p-4 md:p-6 space-y-6">
				<div className="space-y-3">
					<h2 className="text-base font-semibold tracking-tight">
						{t("providerCredentials.title")}
					</h2>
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
				</div>

				<div className="space-y-8">
					{/* BORD-849/BORD-852: expose Meta Marketing API credentials on the active WhatsApp settings page. */}
					<MetaAdsCredentialsPanel />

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
									placeholder={t(
										`secrets.placeholders.${secret.placeholderKey}`,
									)}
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
						onTokenWrite={() => resetTokenEditor((n) => n + 1)}
						disabled={
							pendingSecretWrites > 0 || validationState.kind === "saving"
						}
					/>
				</div>
			</section>

			{/* ── Connection status section ────────────────────────────────────── */}
			<section className="rounded-lg border border-border/70 p-4 md:p-6 space-y-4">
				<h2 className="text-base font-semibold tracking-tight">
					{t("connection.title")}
				</h2>

				<div className="space-y-3">
					{/* Connection indicator */}
					<div className="flex flex-wrap items-center gap-2 text-sm">
						<CircleIcon
							className={`size-2.5 fill-current ${
								showConnected
									? "text-emerald-500 dark:text-emerald-400"
									: awaitingRegistration
										? "text-amber-500 dark:text-amber-400"
										: "text-muted-foreground"
							}`}
						/>
						<span>
							{showConnected
								? t("connection.connected")
								: awaitingRegistration
									? t("connection.notRegistered")
									: t("connection.notConnected")}
						</span>
						{showConnected && (
							<Badge
								className="ml-1 bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800"
								variant="outline"
							>
								{t("connection.active")}
							</Badge>
						)}
					</div>

					{/* Webhook endpoint */}
					{webhookEndpoint?.url && (
						<div className="flex flex-wrap items-center gap-2 text-sm">
							<span className="text-muted-foreground">
								{t("connection.webhookEndpoint")}
							</span>
							<code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs break-all">
								{webhookEndpoint.url}
							</code>
						</div>
					)}

					{/* Meta-side delivery: WABA subscription + callback URL in effect */}
					{channel.id && /^\d+$/.test(channel.wabaId ?? "") ? (
						<WebhookDeliveryPanel channelId={channel.id} />
					) : null}

					{/* Quality rating */}
					{channel.qualityRating && (
						<div className="flex flex-wrap items-center gap-2 text-sm">
							<span className="text-muted-foreground">
								{t("connection.phoneNumberQuality")}
							</span>
							<span className={qualityColor(channel.qualityRating)}>
								{qualityStars(channel.qualityRating)} {channel.qualityRating}
							</span>
						</div>
					)}

					{/* Throughput tier */}
					{channel.throughputTier && (
						<div className="flex flex-wrap items-center gap-2 text-sm">
							<span className="text-muted-foreground">
								{t("connection.throughputTier")}
							</span>
							<Badge variant="outline">{channel.throughputTier}</Badge>
						</div>
					)}

					{/* Credential validation badges */}
					<div className="pt-2 space-y-2">
						<div className="flex flex-wrap items-center gap-2">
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
											<Badge
												variant="outline"
												className="text-muted-foreground"
											>
												{t("badges.notSet")}
											</Badge>
										)}
										{cred.validationStatus &&
											cred.validationStatus !== "unknown" && (
												<Badge
													variant={
														cred.validationStatus === "valid"
															? "secondary"
															: cred.validationStatus === "invalid"
																? "destructive"
																: "outline"
													}
												>
													{cred.validationStatus === "valid"
														? t("badges.verified")
														: cred.validationStatus}
												</Badge>
											)}
										{cred.validationStatus !== "unknown" &&
											cred.lastValidatedAt && (
												<span className="text-xs text-muted-foreground">
													{cred.lastValidatedAt}
												</span>
											)}
									</div>
								))}
						</div>
					</div>

					{/* Re-validate button */}
					<div className="pt-2">
						<button
							type="button"
							onClick={handleValidate}
							disabled={validationState.kind === "saving"}
							className="inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition-all border bg-background shadow-xs hover:bg-accent hover:text-accent-foreground dark:bg-input/30 dark:border-input dark:hover:bg-input/50 h-8 px-2.5 disabled:pointer-events-none disabled:opacity-50 w-full sm:w-auto"
						>
							{validationState.kind === "saving" ? (
								<Loader2Icon className="size-3.5 animate-spin" />
							) : (
								<RefreshCwIcon className="size-3.5" />
							)}
							{validationState.kind === "saving"
								? t("validation.validating")
								: t("validation.revalidate")}
						</button>
						{validationState.message && (
							<p
								className={`mt-1.5 text-xs ${
									validationState.kind === "error"
										? "text-destructive"
										: "text-emerald-600 dark:text-emerald-400"
								}`}
							>
								{validationState.message}
							</p>
						)}
					</div>
				</div>
			</section>

			{/* ── Onboarding checklist section ──────────────────────────────────── */}
			<section className="rounded-lg border border-border/70 p-4 md:p-6 space-y-6">
				<div className="flex flex-wrap items-center justify-between gap-3">
					<div className="space-y-1">
						<h2 className="text-base font-semibold tracking-tight">
							{t("onboarding.title")}
						</h2>
						<p className="text-sm text-muted-foreground">
							{t("onboarding.description")}
						</p>
					</div>
					<Badge
						className={
							overview.onboarding.complete
								? "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800"
								: "text-muted-foreground"
						}
						variant="outline"
					>
						{t("onboarding.progress", {
							completed: overview.onboarding.completedCount,
							total: overview.onboarding.totalCount,
						})}
					</Badge>
				</div>

				<div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
					{overview.onboarding.checklist.map((item) => (
						<div
							className="rounded-xl border border-border/70 p-4"
							key={item.id}
						>
							<div className="flex items-center justify-between gap-3">
								<div className="font-medium text-sm">{item.label}</div>
								<Badge
									className={
										item.complete
											? "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800"
											: "text-muted-foreground"
									}
									variant="outline"
								>
									{item.complete ? (
										<span className="flex items-center gap-1">
											<CheckCircle2Icon className="size-3" />
											{t("badges.done")}
										</span>
									) : (
										t("badges.pending")
									)}
								</Badge>
							</div>
							<p className="mt-2 text-sm text-muted-foreground">
								{item.description}
							</p>
						</div>
					))}
				</div>
			</section>
		</div>
	);
};

// ── Channel inventory section component ───────────────────────────────────

const ChannelInventorySection = ({
	channels,
	setOverview,
	onRegistrationStatus,
}: {
	readonly channels: readonly ChannelSettingsSummary[];
	readonly setOverview: (
		overview:
			| SettingsOverview
			| ((current: SettingsOverview) => SettingsOverview),
	) => void;
	readonly onRegistrationStatus?: (
		channelId: string,
		status: ChannelRegistrationStatus | null,
	) => void;
}) => {
	const t = useTranslations("settings.channel.inventory");
	const [dialogOpen, setDialogOpen] = useState(false);
	const [addForm, setAddForm] = useState(EMPTY_ADD_CHANNEL_FORM);
	const [inventoryState, setInventoryState] = useState<{
		kind: "idle" | "saving" | "saved" | "error";
		message?: string;
	}>({ kind: "idle" });
	const [busyChannelId, setBusyChannelId] = useState<string | null>(null);

	const applyChannels = useCallback(
		(nextChannels: readonly ChannelSettingsSummary[]) => {
			setOverview((current) => syncChannelsIntoOverview(current, nextChannels));
		},
		[setOverview],
	);

	const updateAddForm = useCallback(
		(field: keyof typeof EMPTY_ADD_CHANNEL_FORM, value: string | boolean) => {
			setAddForm((current) => ({ ...current, [field]: value }));
		},
		[],
	);

	const handleRefresh = useCallback(async () => {
		setInventoryState({ kind: "saving", message: t("status.refreshing") });
		try {
			const body = await readChannelInventoryResponse(
				await fetch("/api/settings/channels", { cache: "no-store" }),
			);
			applyChannels(body.channels ?? []);
			setInventoryState({
				kind: "saved",
				message: t("status.refreshed"),
			});
		} catch (error) {
			setInventoryState({
				kind: "error",
				message: t("status.refreshFailed", {
					error: error instanceof Error ? error.message : "unknown",
				}),
			});
		}
	}, [applyChannels]);

	const handleAddChannel = useCallback(
		async (event: FormEvent<HTMLFormElement>) => {
			event.preventDefault();
			setInventoryState({ kind: "saving", message: t("status.adding") });
			try {
				const body = await readChannelInventoryResponse(
					await fetch("/api/settings/channels", {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify(addForm),
					}),
				);
				applyChannels(body.channels ?? (body.channel ? [body.channel] : []));
				setAddForm(EMPTY_ADD_CHANNEL_FORM);
				setDialogOpen(false);
				setInventoryState({
					kind: "saved",
					message: t("status.added"),
				});
			} catch (error) {
				setInventoryState({
					kind: "error",
					message: t("status.addFailed", {
						error: error instanceof Error ? error.message : "unknown",
					}),
				});
			}
		},
		[addForm, applyChannels],
	);

	const handleSetDefault = useCallback(
		async (channelId: string) => {
			setBusyChannelId(channelId);
			setInventoryState({
				kind: "saving",
				message: t("status.updatingDefault"),
			});
			try {
				const body = await readChannelInventoryResponse(
					await fetch(`/api/settings/channels/${channelId}/default`, {
						method: "POST",
					}),
				);
				applyChannels(body.channels ?? []);
				setInventoryState({
					kind: "saved",
					message: t("status.defaultUpdated"),
				});
			} catch (error) {
				setInventoryState({
					kind: "error",
					message: t("status.defaultFailed", {
						error: error instanceof Error ? error.message : "unknown",
					}),
				});
			} finally {
				setBusyChannelId(null);
			}
		},
		[applyChannels],
	);

	const handleActivate = useCallback(
		async (channelId: string) => {
			setBusyChannelId(channelId);
			setInventoryState({
				kind: "saving",
				message: t("status.activating"),
			});
			try {
				const body = await readChannelInventoryResponse(
					await fetch(`/api/settings/channels/${channelId}`, {
						method: "PATCH",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({ isActive: true }),
					}),
				);
				applyChannels(body.channels ?? []);
				setInventoryState({
					kind: "saved",
					message: t("status.activated"),
				});
			} catch (error) {
				setInventoryState({
					kind: "error",
					message: t("status.activateFailed", {
						error: error instanceof Error ? error.message : "unknown",
					}),
				});
			} finally {
				setBusyChannelId(null);
			}
		},
		[applyChannels],
	);

	const handleDeactivate = useCallback(
		async (channelId: string) => {
			setBusyChannelId(channelId);
			setInventoryState({
				kind: "saving",
				message: t("status.deactivating"),
			});
			try {
				const body = await readChannelInventoryResponse(
					await fetch(`/api/settings/channels/${channelId}`, {
						method: "DELETE",
					}),
				);
				applyChannels(body.channels ?? []);
				setInventoryState({
					kind: "saved",
					message: t("status.deactivated"),
				});
			} catch (error) {
				setInventoryState({
					kind: "error",
					message: t("status.deactivateFailed", {
						error: error instanceof Error ? error.message : "unknown",
					}),
				});
			} finally {
				setBusyChannelId(null);
			}
		},
		[applyChannels],
	);

	const saving = inventoryState.kind === "saving";
	const activeCount = channels.filter((item) => item.isActive).length;

	return (
		<section className="rounded-lg border border-border/70 p-4 md:p-6 space-y-6">
			<div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
				<div className="space-y-1">
					<div className="flex flex-wrap items-center gap-2">
						<h2 className="text-base font-semibold tracking-tight">
							{t("title")}
						</h2>
						<Badge variant="outline" className="text-muted-foreground">
							{t("activeCount", {
								active: activeCount,
								total: channels.length,
							})}
						</Badge>
					</div>
					<p className="text-sm text-muted-foreground">{t("description")}</p>
				</div>
				<div className="flex flex-col gap-2 sm:flex-row">
					<Button
						type="button"
						variant="outline"
						size="sm"
						onClick={() => void handleRefresh()}
						disabled={saving}
						className="w-full sm:w-auto"
					>
						{saving ? (
							<Loader2Icon className="size-3.5 animate-spin" />
						) : (
							<RefreshCwIcon className="size-3.5" />
						)}
						{t("actions.refresh")}
					</Button>
					<Button
						type="button"
						size="sm"
						onClick={() => setDialogOpen(true)}
						disabled={saving}
						className="w-full sm:w-auto"
					>
						<PlusIcon className="size-3.5" />
						{t("actions.addPhoneNumber")}
					</Button>
				</div>
			</div>

			<div className="space-y-3">
				{channels.length === 0 ? (
					<div className="rounded-lg border border-dashed border-border/70 p-6 text-sm text-muted-foreground">
						{t("empty")}
					</div>
				) : (
					channels.map((item) => {
						const operationBusy = busyChannelId === item.id || saving;
						return (
							<div
								key={item.id}
								className="rounded-lg border border-border/70 p-4 space-y-4"
							>
								<div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
									<div className="min-w-0 space-y-2">
										<div className="flex flex-wrap items-center gap-2">
											<h3 className="text-sm font-semibold break-words">
												{item.displayName || t("unnamed")}
											</h3>
											{item.isDefault ? (
												<Badge
													variant="outline"
													className="bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800"
												>
													{t("badges.default")}
												</Badge>
											) : null}
											<Badge
												variant="outline"
												className={
													item.isActive
														? "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800"
														: "text-muted-foreground"
												}
											>
												{item.isActive
													? t("badges.active")
													: t("badges.inactive")}
											</Badge>
											<Badge
												variant="outline"
												className="text-muted-foreground"
											>
												{item.channelType === "test"
													? t("badges.test")
													: t("badges.production")}
											</Badge>
										</div>
										<div className="grid gap-3 text-xs sm:grid-cols-2 xl:grid-cols-3">
											<div className="space-y-1">
												<p className="text-muted-foreground">
													{t("fields.displayPhone")}
												</p>
												<p className="font-medium break-all">
													{formatOptionalValue(
														item.phoneNumberE164,
														t("notSet"),
													)}
												</p>
											</div>
											<div className="space-y-1">
												<p className="text-muted-foreground">
													{t("fields.phoneNumberId")}
												</p>
												<code className="font-mono break-all">
													{formatOptionalValue(item.phoneNumberId, t("notSet"))}
												</code>
											</div>
											<div className="space-y-1">
												<p className="text-muted-foreground">
													{t("fields.wabaId")}
												</p>
												<code className="font-mono break-all">
													{formatOptionalValue(item.wabaId, t("notSet"))}
												</code>
											</div>
											<div className="space-y-1">
												<p className="text-muted-foreground">
													{t("fields.quality")}
												</p>
												<p className={qualityColor(item.qualityRating)}>
													{item.qualityRating
														? `${qualityStars(item.qualityRating)} ${item.qualityRating}`
														: t("notReported")}
												</p>
											</div>
											<div className="space-y-1">
												<p className="text-muted-foreground">
													{t("fields.throughput")}
												</p>
												<p>{item.throughputTier ?? t("notReported")}</p>
											</div>
										</div>
									</div>

									<div className="flex flex-col gap-2 sm:flex-row lg:flex-col xl:flex-row">
										<Button
											type="button"
											variant="outline"
											size="sm"
											disabled={
												operationBusy || item.isDefault || !item.isActive
											}
											onClick={() => void handleSetDefault(item.id)}
											className="w-full sm:w-auto"
										>
											{busyChannelId === item.id &&
											inventoryState.message?.includes("default") ? (
												<Loader2Icon className="size-3.5 animate-spin" />
											) : null}
											{t("actions.setDefault")}
										</Button>
										<Button
											type="button"
											variant="outline"
											size="sm"
											disabled={operationBusy || item.isDefault}
											onClick={() =>
												item.isActive
													? void handleDeactivate(item.id)
													: void handleActivate(item.id)
											}
											className="w-full sm:w-auto"
										>
											{busyChannelId === item.id &&
											(inventoryState.message?.includes("Deactivating") ||
												inventoryState.message?.includes("Activating")) ? (
												<Loader2Icon className="size-3.5 animate-spin" />
											) : null}
											{item.isActive
												? t("actions.deactivate")
												: t("actions.activate")}
										</Button>
									</div>
								</div>
								{/* BORD-1133: Meta registration status + actions for Cloud API numbers */}
								{isRegistrableChannel(item) &&
								!isPlaceholder(item.phoneNumberId) ? (
									<div className="border-t border-border/70 pt-4">
										<ChannelRegistrationPanel
											key={`${item.id}:${item.phoneNumberId}:${item.wabaId}`}
											channelId={item.id}
											onStatusChange={(status) =>
												onRegistrationStatus?.(
													`${item.id}:${item.phoneNumberId}:${item.wabaId}`,
													status,
												)
											}
										/>
									</div>
								) : null}
							</div>
						);
					})
				)}
			</div>

			{inventoryState.message ? (
				<p
					className={`text-xs ${
						inventoryState.kind === "error"
							? "text-destructive"
							: inventoryState.kind === "saved"
								? "text-emerald-600 dark:text-emerald-400"
								: "text-muted-foreground"
					}`}
				>
					{inventoryState.message}
				</p>
			) : null}

			<Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
				<DialogContent className="sm:max-w-lg">
					<form onSubmit={handleAddChannel} className="space-y-5">
						<DialogHeader>
							<DialogTitle>{t("dialog.title")}</DialogTitle>
							<DialogDescription>{t("dialog.description")}</DialogDescription>
						</DialogHeader>

						<div className="grid gap-4">
							<div className="space-y-2">
								<Label htmlFor="add-channel-display-name">
									{t("dialog.displayName")}
								</Label>
								<Input
									id="add-channel-display-name"
									value={addForm.displayName}
									onChange={(event) =>
										updateAddForm("displayName", event.target.value)
									}
									placeholder={t("dialog.displayNamePlaceholder")}
									required
								/>
							</div>
							<div className="space-y-2">
								<Label htmlFor="add-channel-phone-e164">
									{t("dialog.displayPhone")}
								</Label>
								<Input
									id="add-channel-phone-e164"
									value={addForm.phoneNumberE164}
									onChange={(event) =>
										updateAddForm("phoneNumberE164", event.target.value)
									}
									placeholder="+15551234567"
									required
								/>
							</div>
							<div className="space-y-2">
								<Label htmlFor="add-channel-phone-id">
									{t("dialog.phoneNumberId")}
								</Label>
								<Input
									id="add-channel-phone-id"
									value={addForm.phoneNumberId}
									onChange={(event) =>
										updateAddForm("phoneNumberId", event.target.value)
									}
									placeholder={t("dialog.phoneNumberIdPlaceholder")}
									required
								/>
							</div>
							<div className="space-y-2">
								<Label htmlFor="add-channel-waba-id">
									{t("dialog.wabaId")}
								</Label>
								<Input
									id="add-channel-waba-id"
									value={addForm.wabaId}
									onChange={(event) =>
										updateAddForm("wabaId", event.target.value)
									}
									placeholder={t("dialog.wabaIdPlaceholder")}
									required
								/>
							</div>
							<div className="space-y-2">
								<Label htmlFor="add-channel-type">
									{t("dialog.channelType")}
								</Label>
								<Select
									value={addForm.channelType}
									onValueChange={(value) =>
										updateAddForm("channelType", value as "test" | "production")
									}
								>
									<SelectTrigger id="add-channel-type">
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectItem value="production">
											{t("badges.production")}
										</SelectItem>
										<SelectItem value="test">{t("badges.test")}</SelectItem>
									</SelectContent>
								</Select>
							</div>
							<div className="flex items-center justify-between rounded-lg border border-border/70 p-3">
								<div className="space-y-1">
									<Label htmlFor="add-channel-active">
										{t("badges.active")}
									</Label>
									<p className="text-xs text-muted-foreground">
										{t("dialog.activeDescription")}
									</p>
								</div>
								<Switch
									id="add-channel-active"
									checked={addForm.isActive}
									onCheckedChange={(value) => updateAddForm("isActive", value)}
								/>
							</div>
						</div>

						<DialogFooter>
							<Button
								type="button"
								variant="outline"
								onClick={() => setDialogOpen(false)}
							>
								{t("actions.cancel")}
							</Button>
							<Button type="submit" disabled={saving}>
								{saving ? (
									<Loader2Icon className="size-3.5 animate-spin" />
								) : null}
								{t("actions.addPhoneNumber")}
							</Button>
						</DialogFooter>
					</form>
				</DialogContent>
			</Dialog>
		</section>
	);
};

// ── Auto-reply section component ──────────────────────────────────────────

const AutoReplySection = ({
	saveChannelField,
}: {
	readonly saveChannelField: (
		field: string,
		value: string | boolean,
	) => Promise<SettingsOverview>;
}) => {
	const { overview } = useSettingsOverview();
	const t = useTranslations("settings.channel.autoReply");

	// Pull current values from overview.channel if present; the fields may not
	// be exposed on the domain type yet (PR #307 adds them at the DB layer but
	// the SettingsOverview domain model is not updated in this branch), so we
	// read them loosely.
	const channelLoose = overview.channel as unknown as {
		readonly autoReplyMode?: AutoReplyMode;
		readonly autoReplyAgentId?: string | null;
	};
	// Existing `auto_send` rows are treated as draft-only by the worker while
	// the safety policy is blocked. Surface them as `draft` instead of `off` so
	// operators do not see a misleading disabled state while drafts may still be
	// generated.
	const initialMode: SelectableAutoReplyMode =
		channelLoose.autoReplyMode === "draft" ||
		channelLoose.autoReplyMode === "auto_send"
			? "draft"
			: "off";

	const [mode, setMode] = useState<SelectableAutoReplyMode>(initialMode);
	const [agentId, setAgentId] = useState<string>(
		channelLoose.autoReplyAgentId ?? NO_AGENT_VALUE,
	);
	const [agents, setAgents] = useState<readonly AiAgentSummary[]>([]);
	const [agentsLoaded, setAgentsLoaded] = useState(false);
	const [agentsEndpointMissing, setAgentsEndpointMissing] = useState(false);
	const [saveState, setSaveState] = useState<{
		kind: "idle" | "saving" | "saved" | "error";
		message?: string;
	}>({ kind: "idle" });

	// Load agents (graceful 404 handling — endpoint may not exist yet)
	useEffect(() => {
		let cancelled = false;
		const run = async () => {
			try {
				const response = await fetch("/api/agents", { cache: "no-store" });
				if (response.status === 404) {
					if (!cancelled) {
						setAgentsEndpointMissing(true);
						setAgentsLoaded(true);
					}
					return;
				}
				if (!response.ok) {
					if (!cancelled) setAgentsLoaded(true);
					return;
				}
				const payload = (await response.json()) as {
					agents?: readonly AiAgentSummary[];
				};
				if (!cancelled) {
					setAgents(payload.agents ?? []);
					setAgentsLoaded(true);
				}
			} catch {
				if (!cancelled) {
					setAgentsEndpointMissing(true);
					setAgentsLoaded(true);
				}
			}
		};
		void run();
		return () => {
			cancelled = true;
		};
	}, []);

	const handleSave = useCallback(async () => {
		setSaveState({ kind: "saving", message: t("saving") });
		try {
			await saveChannelField("autoReplyMode", mode);
			await saveChannelField(
				"autoReplyAgentId",
				agentId === NO_AGENT_VALUE ? "" : agentId,
			);
			setSaveState({
				kind: "saved",
				message: t("saved"),
			});
		} catch (error) {
			const errorCode = error instanceof Error ? error.message : "save_failed";
			setSaveState({
				kind: "error",
				message:
					errorCode === "field_update_failed" || errorCode.includes("invalid")
						? t("backendUnavailable")
						: t("unableToSave", { errorCode }),
			});
		}
	}, [agentId, mode, saveChannelField, t]);

	const showNoAgentBanner =
		mode !== "off" && agentId === NO_AGENT_VALUE && !agentsEndpointMissing;

	const noAgentsAvailable = agentsLoaded && agents.length === 0;

	return (
		<section className="rounded-lg border border-border/70 p-4 md:p-6 space-y-6">
			<div className="space-y-1">
				<h2 className="text-base font-semibold tracking-tight">{t("title")}</h2>
				<p className="text-sm text-muted-foreground">{t("description")}</p>
			</div>
			<div className="space-y-2">
				<label
					htmlFor="auto-reply-mode"
					className="text-sm font-medium leading-none"
				>
					{t("replyMode")}
				</label>
				<Select
					value={mode}
					onValueChange={(v) => setMode(v as SelectableAutoReplyMode)}
				>
					<SelectTrigger id="auto-reply-mode" className="w-full md:w-80">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{AUTO_REPLY_MODES.map((option) => (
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
					{t(AUTO_REPLY_MODE_KEY_BY_VALUE[mode].subtitleKey)}
				</p>
			</div>

			{/* Agent selector */}
			<div className="space-y-2">
				<label
					htmlFor="auto-reply-agent"
					className="text-sm font-medium leading-none"
				>
					{t("agent")}
				</label>
				{agentsEndpointMissing || noAgentsAvailable ? (
					<div className="space-y-1.5">
						<Select disabled value={NO_AGENT_VALUE}>
							<SelectTrigger id="auto-reply-agent" className="w-full md:w-80">
								<SelectValue placeholder={t("noAgentsYet")} />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value={NO_AGENT_VALUE}>
									{t("noAgentsYet")}
								</SelectItem>
							</SelectContent>
						</Select>
						<p className="text-xs text-muted-foreground">
							{t("noAgentsConfiguredPrefix")}{" "}
							<a
								href="/settings/integrations/ai"
								className="underline text-foreground hover:text-primary"
							>
								{t("configureAiProvider")}
							</a>{" "}
							{t("noAgentsConfiguredSuffix")}
						</p>
					</div>
				) : (
					<Select value={agentId} onValueChange={setAgentId}>
						<SelectTrigger id="auto-reply-agent" className="w-full md:w-80">
							<SelectValue placeholder={t("selectAgent")} />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value={NO_AGENT_VALUE}>{t("noAgent")}</SelectItem>
							{agents.map((agent) => (
								<SelectItem key={agent.id} value={agent.id}>
									{agent.name}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				)}
			</div>

			{/* No-agent warning banner */}
			{showNoAgentBanner ? (
				<div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
					<div className="flex items-start gap-2">
						<InfoIcon className="size-4 shrink-0 mt-0.5" />
						<div>
							<p className="font-medium">{t("noAgentSelectedTitle")}</p>
							<p className="text-xs mt-0.5">
								{t.rich("noAgentSelectedDescription", {
									mode: () => (
										<strong>
											{t(AUTO_REPLY_MODE_KEY_BY_VALUE[mode].labelKey)}
										</strong>
									),
								})}
							</p>
						</div>
					</div>
				</div>
			) : null}

			{/* Save button + status */}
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
				{saveState.message ? (
					<span
						className={`text-xs ${
							saveState.kind === "error"
								? "text-destructive"
								: saveState.kind === "saved"
									? "text-emerald-600 dark:text-emerald-400"
									: "text-muted-foreground"
						}`}
					>
						{saveState.message}
					</span>
				) : null}
			</div>
		</section>
	);
};

// ── MM API section component ───────────────────────────────────────────────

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

const MmApiSection = () => {
	const { overview, setOverview } = useSettingsOverview();
	const t = useTranslations("settings.channel.mmApi");
	const channelLoose = overview.channel as unknown as {
		readonly marketingSendMode?: MarketingSendMode;
		readonly mmApiTosSigned?: boolean;
		readonly mmApiTosSignedAt?: string | null;
		readonly mmApiMessageActivitySharing?: boolean;
	};

	const tosSigned = channelLoose.mmApiTosSigned ?? false;
	const tosSignedAt = channelLoose.mmApiTosSignedAt ?? null;
	const wabaId = overview.channel.wabaId;

	const [sendMode, setSendMode] = useState<MarketingSendMode>(
		channelLoose.marketingSendMode ?? "cloud_api",
	);
	const [activitySharing, setActivitySharing] = useState<boolean>(
		channelLoose.mmApiMessageActivitySharing !== false,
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
		<section className="rounded-lg border border-border/70 p-4 md:p-6 space-y-6">
			{/* Header */}
			<div className="space-y-1">
				<h2 className="text-base font-semibold tracking-tight">{t("title")}</h2>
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
				{saveState.message ? (
					<span
						className={`text-xs ${
							saveState.kind === "error"
								? "text-destructive"
								: saveState.kind === "saved"
									? "text-emerald-600 dark:text-emerald-400"
									: "text-muted-foreground"
						}`}
					>
						{saveState.message}
					</span>
				) : null}
			</div>
		</section>
	);
};
