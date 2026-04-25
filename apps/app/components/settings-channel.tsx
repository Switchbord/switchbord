"use client";

// NOTE: Auto-reply controls in this file require backend from PR #307
// (feat/bord-192-agent-inbound) — channel-field route accepts
// `autoReplyMode` + `autoReplyAgentId`. Until that PR is merged to main,
// saves fall back gracefully (HTTP 400 surfaces as a user-friendly error).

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
import type {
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
	RefreshCwIcon,
	TriangleAlertIcon,
} from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useCallback, useEffect, useState, useTransition } from "react";
import { formatDate } from "@/lib/format-date";
import { ClickToChatGenerator } from "./click-to-chat-generator";
import { ConfigField } from "./config-field";
import { ConfigToggle } from "./config-toggle";
import { MetaIdField } from "./meta-id-field";
import { QrCodeCard } from "./qr-code-card";
import { useSettingsOverview } from "./settings-context";

// ── Auto-reply types ────────────────────────────────────────────────────────

type AutoReplyMode = "off" | "draft" | "auto_send";

interface AiAgentSummary {
	readonly id: string;
	readonly name: string;
}

const AUTO_REPLY_MODE_LABELS: Record<
	AutoReplyMode,
	{ readonly label: string; readonly subtitle: string }
> = {
	off: {
		label: "Off",
		subtitle: "Inbound messages do not trigger any AI reply.",
	},
	draft: {
		label: "Draft only",
		subtitle:
			"Generate a reply and surface it as a draft in the inbox for an operator to review.",
	},
	auto_send: {
		label: "Auto-send",
		subtitle:
			"Generate and immediately send replies without operator review (use with care).",
	},
};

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
	readonly label: string;
	readonly description: string;
	readonly placeholder: string;
	readonly canGenerate: boolean;
}> = [
	{
		id: "meta-access-token",
		label: "Meta Access Token",
		description:
			"System User token from Meta App Dashboard. Used by the worker to dispatch outbound messages.",
		placeholder: "EAAG...",
		canGenerate: false,
	},
	{
		id: "meta-verify-token",
		label: "Meta verify token",
		description:
			"Your custom verify token for webhook URL validation. Set this in Meta App Dashboard \u2192 Webhooks.",
		placeholder: "Create or paste verify token",
		canGenerate: true,
	},
	{
		id: "webhook-signing-secret",
		label: "Webhook Signing Secret",
		description:
			"App Secret from Meta App Dashboard \u003E Settings \u003E Basic. Used to validate inbound webhook signatures.",
		placeholder: "Paste Meta App Secret",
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

// ── Friendly error messages ────────────────────────────────────────────────

const _friendlyErrorMessage = (errorCode: string): string => {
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

// ── Meta error code hints ──────────────────────────────────────────────────

const metaErrorHint = (errorCode: string): string => {
	if (errorCode === "meta_graph_190") {
		return "Your System User must be assigned to this WhatsApp Business Account in Meta Business Suite";
	}
	if (errorCode === "meta_graph_100") {
		return "The WhatsApp phone ID may be incorrect — verify it in Meta Business Manager";
	}
	if (errorCode === "meta_graph_10" || errorCode === "meta_graph_4") {
		return "Permission error — check your System User has the right permissions";
	}
	return "Check your Meta App Dashboard for details";
};

// ── Collapsible validation details ─────────────────────────────────────────

const ValidationDetailPanel = ({
	errorCode,
	errorMessage,
	details,
	lastValidatedAt,
	isValid,
}: {
	readonly errorCode?: string;
	readonly errorMessage?: string;
	readonly details?: CredentialValidationDetails;
	readonly lastValidatedAt?: string;
	readonly isValid: boolean;
}) => {
	const [open, setOpen] = useState(false);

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
				{open ? "Hide details" : "Show details"}
			</button>
			{open && (
				<div className="mt-2 rounded-md border bg-muted/50 p-3 text-xs space-y-1.5 overflow-hidden">
					{isValid ? (
						<>
							{details?.verified_name && (
								<div className="flex gap-2 min-w-0">
									<span className="text-muted-foreground shrink-0">
										Verified name:
									</span>
									<span className="font-medium break-words">
										{details.verified_name}
									</span>
								</div>
							)}
							{details?.display_phone_number && (
								<div className="flex gap-2 min-w-0">
									<span className="text-muted-foreground shrink-0">
										Phone number:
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
										Error code:
									</span>
									<code className="font-mono text-destructive break-all">
										{errorCode}
									</code>
								</div>
							)}
							{errorMessage && (
								<div className="flex gap-2 min-w-0">
									<span className="text-muted-foreground shrink-0">
										Message:
									</span>
									<span className="break-words">{errorMessage}</span>
								</div>
							)}
							{details?.phone_number_id && (
								<div className="flex gap-2 min-w-0">
									<span className="text-muted-foreground shrink-0">
										WhatsApp phone ID:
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
							<span className="text-muted-foreground shrink-0">Endpoint:</span>
							<code className="font-mono break-all text-muted-foreground">
								{details.endpoint}
							</code>
						</div>
					)}
					{details?.response_code != null && (
						<div className="flex gap-2 min-w-0">
							<span className="text-muted-foreground shrink-0">
								HTTP status:
							</span>
							<span>{details.response_code}</span>
						</div>
					)}
					{details?.error_type && (
						<div className="flex gap-2 min-w-0">
							<span className="text-muted-foreground shrink-0">
								Error type:
							</span>
							<span>{details.error_type}</span>
						</div>
					)}
					{lastValidatedAt && (
						<div className="flex gap-2 min-w-0">
							<span className="text-muted-foreground shrink-0">
								Last checked:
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
	const [, startTransition] = useTransition();

	// ── Channel field state ───────────────────────────────────────────────

	const applyOverview = useCallback(
		(nextOverview: SettingsOverview) => {
			setOverview(nextOverview);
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

	const saveSecret = useCallback(
		(kind: WorkspaceSecretKind, value: string) =>
			new Promise<SettingsOverview>((resolve, reject) => {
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
						.catch(reject);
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
		setValidationState({ kind: "saving", message: "Validating\u2026" });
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
						message:
							"Validation complete \u2014 see credential badges for updated status.",
					});
				})
				.catch((error) => {
					const errorCode =
						error instanceof Error ? error.message : "secret_validation_failed";
					setValidationState({
						kind: "error",
						message: `Validation failed (${errorCode}). Review credentials and retry.`,
					});
				});
		});
	}, [applyOverview, startTransition]);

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
	const phoneNumberIdIsReal = !isPlaceholder(channel.phoneNumberId);
	const wabaIdIsReal = !isPlaceholder(channel.wabaId);

	// ── Render ───────────────────────────────────────────────────────────

	return (
		<div className="flex flex-col gap-8 w-full min-w-0 overflow-hidden">
			{/* Page header */}
			<div className="space-y-1">
				<h1 className="text-xl font-semibold tracking-tight">
					Channel configuration
				</h1>
				<p className="text-sm text-muted-foreground">
					Connect your WhatsApp Business API channel.
				</p>
			</div>

			{/* Getting started link */}
			<Link
				className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground transition-colors"
				href={"/settings/getting-started" as Route}
			>
				<span className="text-emerald-600 dark:text-emerald-400">↗</span>
				View the getting-started guide
			</Link>

			{/* ── Channel identity section ──────────────────────────────────────── */}
			<section className="rounded-lg border border-border/70 p-4 md:p-6 space-y-8">
				<h2 className="text-base font-semibold tracking-tight">
					Channel identity
				</h2>

				<ConfigField
					id="channel-display-name"
					label="Display name"
					description="How this channel appears in the operator app."
					value={channel.displayName}
					placeholder="My Business WhatsApp"
					onSave={(v) => saveChannelField("displayName", v)}
				/>

				<MetaIdField
					id="channel-phone-number-id"
					kind="phoneNumberId"
					label="WhatsApp phone ID"
					description="The unique numeric ID Meta assigns to this WhatsApp number. Paste from Meta Business Suite → WhatsApp Accounts → [your WABA] → Phone Numbers → the value in the “ID” column."
					value={phoneNumberIdIsReal ? channel.phoneNumberId : ""}
					maskedValue={
						phoneNumberIdIsReal ? maskId(channel.phoneNumberId) : undefined
					}
					isConfigured={phoneNumberIdIsReal}
					placeholder="1035860172949802"
					externalUrl="https://business.facebook.com/wa/manage/phone-numbers/"
					findSteps={[
						"Open business.facebook.com and switch to the business that owns your WABA.",
						"Go to All tools → WhatsApp Manager (or Business Settings → Accounts → WhatsApp Accounts).",
						"Select your WABA, then open Phone Numbers.",
						"Copy the long numeric value in the “ID” column for the number you want to use.",
					]}
					onSave={(v) => saveChannelField("phoneNumberId", v)}
				/>

				<MetaIdField
					id="channel-waba-id"
					kind="wabaId"
					label="WhatsApp Business Account ID"
					description="Your WABA ID — the account that owns the phone number above. Paste from Meta Business Suite → Business Settings → Accounts → WhatsApp Accounts."
					value={wabaIdIsReal ? channel.wabaId : ""}
					maskedValue={wabaIdIsReal ? maskId(channel.wabaId) : undefined}
					isConfigured={wabaIdIsReal}
					placeholder="987654321098765"
					externalUrl="https://business.facebook.com/settings/whatsapp-business-accounts/"
					findSteps={[
						"Open business.facebook.com/settings.",
						"In the left nav, expand Accounts → WhatsApp Accounts.",
						"Select your WABA — the numeric ID is shown under the account name (and in the URL).",
					]}
					onSave={(v) => saveChannelField("wabaId", v)}
				/>

				<ConfigField
					id="channel-phone-e164"
					label="Display phone"
					description="The phone number customers see (E.164 format)."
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
					label="Channel active"
					description="Inactive channels are visible but not used for dispatch."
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
							Click-to-Chat QR Code
						</h2>
						<p className="text-sm text-muted-foreground">
							Generate a QR code that opens a WhatsApp conversation with your
							business number when scanned.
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
							Click-to-Chat Link
						</h2>
						<p className="text-sm text-muted-foreground">
							Generate a direct WhatsApp link with an optional pre-filled
							message for customers.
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
						Provider credentials
					</h2>
					<div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
						<div className="flex items-start gap-2">
							<TriangleAlertIcon className="size-4 shrink-0 mt-0.5" />
							<div className="space-y-1">
								<p className="font-semibold">
									Your System User must be assigned to this WABA
								</p>
								<p>
									in Meta Business Suite before validation will work: Business
									Settings \u2192 Accounts \u2192 WhatsApp Accounts \u2192
									select your WABA \u2192 Settings \u2192 Assigned system users.
									Add your System User with <strong>Full control</strong>.
								</p>
							</div>
						</div>
					</div>
				</div>

				<div className="space-y-8">
					{SECRET_DEFINITIONS.map((secret) => {
						const existing = getCredential(secret.id);
						const isConfigured = existing?.configured === true;
						const maskedValue = existing?.maskedValue ?? undefined;
						const isValid = existing?.validationStatus === "valid";
						const isInvalid = existing?.validationStatus === "invalid";

						let successMsg: string | undefined;
						if (existing?.lastValidatedAt) {
							if (isValid && existing.validationDetails?.verified_name) {
								successMsg = `Saved \u00B7 Verified as "${existing.validationDetails.verified_name}"`;
							} else {
								successMsg = `Saved \u00B7 Validated ${existing.lastValidatedAt}`;
							}
						}

						return (
							<div key={secret.id}>
								<ConfigField
									id={`secret-${secret.id}`}
									label={secret.label}
									description={secret.description}
									value="" // secrets are never pre-populated
									maskedValue={isConfigured ? maskedValue : undefined}
									isSecret
									isConfigured={isConfigured}
									placeholder={secret.placeholder}
									onSave={(v) => saveSecret(secret.id, v)}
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
									/>
								)}
							</div>
						);
					})}
				</div>
			</section>

			{/* ── Connection status section ────────────────────────────────────── */}
			<section className="rounded-lg border border-border/70 p-4 md:p-6 space-y-4">
				<h2 className="text-base font-semibold tracking-tight">
					Connection status
				</h2>

				<div className="space-y-3">
					{/* Connection indicator */}
					<div className="flex flex-wrap items-center gap-2 text-sm">
						<CircleIcon
							className={`size-2.5 fill-current ${
								phoneNumberIdIsReal && wabaIdIsReal
									? "text-emerald-500 dark:text-emerald-400"
									: "text-muted-foreground"
							}`}
						/>
						<span>
							{phoneNumberIdIsReal && wabaIdIsReal
								? "Connected to Meta Graph API"
								: "Not connected \u2014 configure WhatsApp phone ID and WhatsApp Business Account ID"}
						</span>
						{phoneNumberIdIsReal && wabaIdIsReal && (
							<Badge
								className="ml-1 bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800"
								variant="outline"
							>
								Active
							</Badge>
						)}
					</div>

					{/* Webhook endpoint */}
					{webhookEndpoint?.url && (
						<div className="flex flex-wrap items-center gap-2 text-sm">
							<span className="text-muted-foreground">Webhook endpoint:</span>
							<code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs break-all">
								{webhookEndpoint.url}
							</code>
						</div>
					)}

					{/* Quality rating */}
					{channel.qualityRating && (
						<div className="flex flex-wrap items-center gap-2 text-sm">
							<span className="text-muted-foreground">
								Phone number quality:
							</span>
							<span className={qualityColor(channel.qualityRating)}>
								{qualityStars(channel.qualityRating)} {channel.qualityRating}
							</span>
						</div>
					)}

					{/* Throughput tier */}
					{channel.throughputTier && (
						<div className="flex flex-wrap items-center gap-2 text-sm">
							<span className="text-muted-foreground">Throughput tier:</span>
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
											{SECRET_DEFINITIONS.find((s) => s.id === cred.id)?.label}:
										</span>
										{cred.configured ? (
											<Badge
												variant="outline"
												className="gap-1 bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800"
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
														? "Verified"
														: cred.validationStatus}
												</Badge>
											)}
										{cred.lastValidatedAt && (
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
								? "Validating\u2026"
								: "Re-validate credentials"}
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
							Onboarding checklist
						</h2>
						<p className="text-sm text-muted-foreground">
							Complete these steps to get your channel fully operational.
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
						{overview.onboarding.completedCount}/
						{overview.onboarding.totalCount} complete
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
											Done
										</span>
									) : (
										"Pending"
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

	// Pull current values from overview.channel if present; the fields may not
	// be exposed on the domain type yet (PR #307 adds them at the DB layer but
	// the SettingsOverview domain model is not updated in this branch), so we
	// read them loosely.
	const channelLoose = overview.channel as unknown as {
		readonly autoReplyMode?: AutoReplyMode;
		readonly autoReplyAgentId?: string | null;
	};

	const [mode, setMode] = useState<AutoReplyMode>(
		channelLoose.autoReplyMode ?? "off",
	);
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
				const response = await fetch("/api/ai-agents", { cache: "no-store" });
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
		setSaveState({ kind: "saving", message: "Saving\u2026" });
		try {
			await saveChannelField("autoReplyMode", mode);
			await saveChannelField(
				"autoReplyAgentId",
				agentId === NO_AGENT_VALUE ? "" : agentId,
			);
			setSaveState({
				kind: "saved",
				message: "Auto-reply settings saved.",
			});
		} catch (error) {
			const errorCode = error instanceof Error ? error.message : "save_failed";
			setSaveState({
				kind: "error",
				message:
					errorCode === "field_update_failed" || errorCode.includes("invalid")
						? "Auto-reply backend not available yet — requires PR #307."
						: `Unable to save (${errorCode}).`,
			});
		}
	}, [agentId, mode, saveChannelField]);

	const showNoAgentBanner =
		mode !== "off" && agentId === NO_AGENT_VALUE && !agentsEndpointMissing;

	const noAgentsAvailable = agentsLoaded && agents.length === 0;

	return (
		<section className="rounded-lg border border-border/70 p-4 md:p-6 space-y-6">
			<div className="space-y-1">
				<h2 className="text-base font-semibold tracking-tight">Auto-reply</h2>
				<p className="text-sm text-muted-foreground">
					Let an AI agent answer inbound WhatsApp messages automatically, or
					stage replies as drafts for an operator to review.
				</p>
			</div>
			<div className="space-y-2">
				<label
					htmlFor="auto-reply-mode"
					className="text-sm font-medium leading-none"
				>
					Reply mode
				</label>
				<Select value={mode} onValueChange={(v) => setMode(v as AutoReplyMode)}>
					<SelectTrigger id="auto-reply-mode" className="w-full md:w-80">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{(Object.keys(AUTO_REPLY_MODE_LABELS) as AutoReplyMode[]).map(
							(key) => (
								<SelectItem key={key} value={key}>
									<div className="flex flex-col items-start">
										<span className="font-medium">
											{AUTO_REPLY_MODE_LABELS[key].label}
										</span>
										<span className="text-xs text-muted-foreground">
											{AUTO_REPLY_MODE_LABELS[key].subtitle}
										</span>
									</div>
								</SelectItem>
							),
						)}
					</SelectContent>
				</Select>
				<p className="text-xs text-muted-foreground">
					{AUTO_REPLY_MODE_LABELS[mode].subtitle}
				</p>
			</div>

			{/* Agent selector */}
			<div className="space-y-2">
				<label
					htmlFor="auto-reply-agent"
					className="text-sm font-medium leading-none"
				>
					Agent
				</label>
				{agentsEndpointMissing || noAgentsAvailable ? (
					<div className="space-y-1.5">
						<Select disabled value={NO_AGENT_VALUE}>
							<SelectTrigger id="auto-reply-agent" className="w-full md:w-80">
								<SelectValue placeholder="No agents yet" />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value={NO_AGENT_VALUE}>No agents yet</SelectItem>
							</SelectContent>
						</Select>
						<p className="text-xs text-muted-foreground">
							You have no AI agents configured.{" "}
							<a
								href="/settings/integrations/ai"
								className="underline text-foreground hover:text-primary"
							>
								Configure an AI provider
							</a>{" "}
							to enable auto-reply.
						</p>
					</div>
				) : (
					<Select value={agentId} onValueChange={setAgentId}>
						<SelectTrigger id="auto-reply-agent" className="w-full md:w-80">
							<SelectValue placeholder="Select an agent" />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value={NO_AGENT_VALUE}>No agent</SelectItem>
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
							<p className="font-medium">No agent selected</p>
							<p className="text-xs mt-0.5">
								Auto-reply mode is set to{" "}
								<strong>{AUTO_REPLY_MODE_LABELS[mode].label}</strong> but no
								agent is assigned. Select an agent or set mode to Off.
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
							Saving…
						</>
					) : (
						"Save auto-reply settings"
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

type MmOnboardingStatus = "NOT_STARTED" | "ELIGIBLE" | "ONBOARDED" | null;
type MarketingSendMode = "cloud_api" | "mm_api" | "mm_api_strict";

const MM_SEND_MODE_LABELS: Record<
	MarketingSendMode,
	{ readonly label: string; readonly subtitle: string }
> = {
	cloud_api: {
		label: "Cloud API (default)",
		subtitle: "Standard marketing template send via WhatsApp Cloud API.",
	},
	mm_api: {
		label: "MM API (with fallback)",
		subtitle:
			"Use MM API for marketing sends; fall back to Cloud API if not onboarded.",
	},
	mm_api_strict: {
		label: "MM API strict",
		subtitle: "Use MM API only — sends fail if the WABA is not onboarded.",
	},
};

const MmApiSection = () => {
	const { overview, setOverview } = useSettingsOverview();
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
	const [onboardingStatus, setOnboardingStatus] =
		useState<MmOnboardingStatus>(null);
	const [statusLoading, setStatusLoading] = useState(false);
	const [intentLoading, setIntentLoading] = useState(false);
	const [intentError, setIntentError] = useState<string | null>(null);
	const [saveState, setSaveState] = useState<{
		kind: "idle" | "saving" | "saved" | "error";
		message?: string;
	}>({ kind: "idle" });

	// Fetch onboarding status from Meta Graph API via a proxy endpoint
	useEffect(() => {
		if (!wabaId || wabaId.length < 3) return;
		let cancelled = false;
		setStatusLoading(true);
		void fetch(
			`/api/settings/meta/validate-ids?wabaId=${encodeURIComponent(wabaId)}&fields=marketing_messages_onboarding_status`,
			{ cache: "no-store" },
		)
			.then(async (res) => {
				if (!res.ok) return;
				const data = (await res.json()) as {
					marketing_messages_onboarding_status?: string;
				};
				if (!cancelled) {
					const raw =
						data.marketing_messages_onboarding_status?.toUpperCase() ?? null;
					setOnboardingStatus(
						raw === "NOT_STARTED" || raw === "ELIGIBLE" || raw === "ONBOARDED"
							? (raw as MmOnboardingStatus)
							: null,
					);
				}
			})
			.catch(() => {
				/* silent — status display is best-effort */
			})
			.finally(() => {
				if (!cancelled) setStatusLoading(false);
			});
		return () => {
			cancelled = true;
		};
	}, [wabaId]);

	const handleSave = useCallback(async () => {
		setSaveState({ kind: "saving", message: "Saving\u2026" });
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
			setSaveState({ kind: "saved", message: "MM API settings saved." });
		} catch (error) {
			setSaveState({
				kind: "error",
				message: `Unable to save (${error instanceof Error ? error.message : "unknown"}).`,
			});
		}
	}, [sendMode, activitySharing, setOverview]);

	const mmApiRequiresOnboarding =
		(sendMode === "mm_api" || sendMode === "mm_api_strict") && !tosSigned;

	const handleGetOnboardingLink = useCallback(async () => {
		setIntentLoading(true);
		setIntentError(null);
		try {
			const res = await fetch("/api/settings/mm-api/intent", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ type: "EMBEDDED_SIGNUP" }),
			});
			const body = (await res.json()) as {
				onboardingUrl?: string | null;
				error?: string;
			};
			if (!res.ok || !body.onboardingUrl) {
				throw new Error(body.error ?? "intent_api_failed");
			}
			window.open(body.onboardingUrl, "_blank", "noopener,noreferrer");
		} catch (error) {
			setIntentError(
				error instanceof Error
					? error.message
					: "Failed to get onboarding link",
			);
		} finally {
			setIntentLoading(false);
		}
	}, []);

	const statusBadge = () => {
		if (statusLoading) {
			return (
				<Badge variant="outline" className="text-muted-foreground gap-1">
					<Loader2Icon className="size-3 animate-spin" />
					Checking\u2026
				</Badge>
			);
		}
		if (onboardingStatus === "ONBOARDED") {
			return (
				<Badge
					variant="outline"
					className="bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800"
				>
					Onboarded
				</Badge>
			);
		}
		if (onboardingStatus === "ELIGIBLE") {
			return (
				<Badge
					variant="outline"
					className="bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/30 dark:text-amber-400 dark:border-amber-800"
				>
					Eligible \u2014 action required
				</Badge>
			);
		}
		if (onboardingStatus === "NOT_STARTED") {
			return (
				<Badge variant="outline" className="text-muted-foreground">
					Not started
				</Badge>
			);
		}
		return null;
	};

	return (
		<section className="rounded-lg border border-border/70 p-4 md:p-6 space-y-6">
			{/* Header */}
			<div className="space-y-1">
				<h2 className="text-base font-semibold tracking-tight">
					Marketing Messages API (MM API)
				</h2>
				<p className="text-sm text-muted-foreground">
					Send marketing templates via Meta\u2019s dedicated MM API for WhatsApp
					to unlock Creative Optimizations, click tracking, conversion
					measurement, and message TTL. Requires signing the Meta Terms of
					Service in WhatsApp Manager.
				</p>
			</div>

			{/* Onboarding status */}
			<div className="space-y-3">
				<div className="flex flex-wrap items-center gap-2 text-sm">
					<span className="text-muted-foreground">Onboarding status:</span>
					{statusBadge()}
				</div>

				{onboardingStatus === "ONBOARDED" && tosSignedAt && (
					<p className="text-xs text-muted-foreground">
						Terms of Service signed:{" "}
						<span className="font-medium text-foreground">
							{formatDate(tosSignedAt)}
						</span>
					</p>
				)}

				{(onboardingStatus === "NOT_STARTED" ||
					onboardingStatus === "ELIGIBLE") && (
					<div className="flex flex-col gap-2">
						<div className="flex flex-wrap items-center gap-3">
							<Button
								type="button"
								size="sm"
								variant="default"
								disabled={intentLoading}
								onClick={() => void handleGetOnboardingLink()}
								className="gap-1.5"
							>
								{intentLoading ? (
									<>
										<Loader2Icon className="size-3.5 animate-spin" />
										Getting link…
									</>
								) : (
									<>
										<ExternalLinkIcon className="size-3.5" />
										Get onboarding link
									</>
								)}
							</Button>
							<a
								href="https://business.facebook.com/wa/manage/phone-numbers/"
								target="_blank"
								rel="noopener noreferrer"
								className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground hover:underline"
							>
								Enable in WhatsApp Manager
								<ExternalLinkIcon className="size-3.5" />
							</a>
						</div>
						{intentError && (
							<p className="text-xs text-destructive">{intentError}</p>
						)}
					</div>
				)}
			</div>

			{/* Marketing send mode */}
			<div className="space-y-2">
				<label
					htmlFor="mm-send-mode"
					className="text-sm font-medium leading-none"
				>
					Marketing send mode
				</label>
				<Select
					value={sendMode}
					onValueChange={(v) => setSendMode(v as MarketingSendMode)}
				>
					<SelectTrigger id="mm-send-mode" className="w-full md:w-96">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{(Object.keys(MM_SEND_MODE_LABELS) as MarketingSendMode[]).map(
							(key) => (
								<SelectItem key={key} value={key}>
									<div className="flex flex-col items-start">
										<span className="font-medium">
											{MM_SEND_MODE_LABELS[key].label}
										</span>
										<span className="text-xs text-muted-foreground">
											{MM_SEND_MODE_LABELS[key].subtitle}
										</span>
									</div>
								</SelectItem>
							),
						)}
					</SelectContent>
				</Select>
				<p className="text-xs text-muted-foreground">
					{MM_SEND_MODE_LABELS[sendMode].subtitle}
				</p>

				{/* Warning if trying to use MM API without having signed ToS */}
				{mmApiRequiresOnboarding && (
					<div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
						<div className="flex items-start gap-2">
							<InfoIcon className="size-4 shrink-0 mt-0.5" />
							<div>
								<p className="font-medium">MM API not yet onboarded</p>
								<p className="text-xs mt-0.5">
									The Meta Terms of Service for MM API have not been signed for
									this WABA. Enable MM API in WhatsApp Manager before selecting
									this mode, or messages may fail to send.
								</p>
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
							Share message read events with Meta
						</p>
						<p className="text-xs text-muted-foreground">
							When enabled, Meta receives read receipts for MM API messages.
							Disable to opt out.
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
							Marketing Message Limits
						</p>
						<p className="text-xs text-muted-foreground leading-relaxed">
							Meta enforces a per-user 24-hour marketing message frequency cap.
							Each user can receive a limited number of marketing messages per
							day across all businesses — if the cap is reached, your message
							will not be delivered to that contact.
						</p>
						<p className="text-xs text-muted-foreground leading-relaxed">
							Contacts can opt out of your marketing messages at any time via
							WhatsApp. Switchbord handles opt-out signals automatically through
							the <span className="font-mono text-xs">user_preferences</span>{" "}
							webhook and will suppress future sends to opted-out contacts.
						</p>
						<p className="text-xs text-muted-foreground leading-relaxed">
							If your campaign read rate drops significantly, Meta may reduce
							your marketing send quota. Monitor read rates in Campaign
							Analytics.
						</p>
						<a
							href="https://developers.facebook.com/docs/whatsapp/marketing-messages/messaging-limits"
							target="_blank"
							rel="noopener noreferrer"
							className="inline-flex items-center gap-1 text-xs text-primary hover:underline mt-1"
						>
							Meta Docs: Marketing message limits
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
							Saving\u2026
						</>
					) : (
						"Save MM API settings"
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
