"use client";

import { createBrowserSupabaseClient } from "@repo/auth/client";
import {
	Alert,
	AlertDescription,
	AlertTitle,
} from "@repo/design-system/components/ui/alert";
import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import { Input } from "@repo/design-system/components/ui/input";
import { Progress } from "@repo/design-system/components/ui/progress";
import { SecretInput } from "@repo/design-system/components/ui/secret-input";
import {
	MESSAGE_STATUS_UPDATED,
	subscribeToWorkspaceGeneric as subscribeToWorkspace,
} from "@repo/realtime";
import {
	CheckCircle2,
	ChevronRight,
	Copy,
	ExternalLink,
	Loader2,
	PartyPopper,
	Send,
} from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	ChannelRegistrationPanel,
	RegistrationBadge,
} from "@/components/channel-registration-panel";
import { WebhookDeliveryPanel } from "@/components/webhook-delivery-panel";
import {
	derivePhoneStatusBadge,
	formatRegistrationTarget,
	type ImportRegistrationOutcome,
	importRegistrationOutcomeKey,
	importRegistrationOutcomeTone,
	type PhoneMetaStatusFields,
	parseImportRegistrationOutcome,
	type RegistrationMetaValue,
	registrationBadgeKey,
	sendFailureRegistrationCode,
} from "@/lib/channel-registration-view";
import type { WebhookSubscriptionState } from "@/lib/meta-webhook-subscription";
import { phoneDiscoveryDiagnostics } from "@/lib/phone-discovery-diagnostics";
import { KnownPhoneCheck } from "./known-phone-check";
import { usePhoneProofRecovery } from "./use-phone-proof-recovery";

const phoneListErrorKey = (error: unknown) => {
	switch (error) {
		case "meta_access_token_missing":
			return "errors.metaAccessTokenMissing";
		case "meta_phone_token_rejected":
			return "errors.phoneTokenRejected";
		case "meta_phone_app_proof":
			return "errors.phoneAppProof";
		case "meta_phone_access_denied":
			return "errors.phoneAccessDenied";
		case "invalid_waba_id":
			return "errors.invalidWabaId";
		case "waba_not_found":
			return "errors.wabaNotFound";
		case "meta_phone_waba_unavailable":
			return "errors.phoneWabaUnavailable";
		case "meta_phone_list_incomplete":
			return "errors.phoneListIncomplete";
		case "meta_phone_retry":
			return "errors.phoneListRetry";
		default:
			return "errors.couldNotLoadPhones";
	}
};

interface PhoneOption extends PhoneMetaStatusFields {
	readonly id: string;
	readonly displayPhoneNumber: string;
	readonly verifiedName: string;
	readonly qualityRating: string;
	// BORD-1133: Meta registration state from GET /api/welcome/phones
	// (`null` = Meta did not report it).
	readonly status?: RegistrationMetaValue;
	readonly platformType?: RegistrationMetaValue;
	readonly codeVerificationStatus?: RegistrationMetaValue;
	readonly nameStatus?: RegistrationMetaValue;
	readonly isOnBizApp?: RegistrationMetaValue;
}

/** BORD-1133: the saved number and the import's best-effort register outcome. */
interface SavedPhone {
	readonly phoneNumberId: string;
	readonly channelId: string | null;
	readonly expectedTarget: string;
	readonly registration: ImportRegistrationOutcome | null;
	readonly saveId: number;
}

const metaValueText = (
	value: RegistrationMetaValue | undefined,
	fallback: string,
): string => (typeof value === "string" && value.length > 0 ? value : fallback);

type StepStatus = "pending" | "active" | "done";
type DeliveryStatus =
	| "idle"
	| "sending"
	| "sent"
	| "delivered"
	| "read"
	| "failed";

const STEP_LABEL_KEYS = [
	"metaAccessToken",
	"wabaAndPhone",
	"webhookConfiguration",
	"testRecipient",
	"sendHelloWorld",
	"delivery",
] as const;

const LOCAL_STORAGE_KEY = "sb-welcome-state-v1";

interface PersistedState {
	step: number;
	recipient: string;
	verifyToken: string;
	wabaIdInput: string;
}

const readPersisted = (): PersistedState | null => {
	if (typeof window === "undefined") return null;
	try {
		const raw = window.localStorage.getItem(LOCAL_STORAGE_KEY);
		if (!raw) return null;
		const parsed = JSON.parse(raw) as PersistedState;
		return parsed;
	} catch {
		return null;
	}
};

const writePersisted = (patch: Partial<PersistedState>) => {
	if (typeof window === "undefined") return;
	try {
		const current = readPersisted() ?? {
			step: 1,
			recipient: "",
			verifyToken: "",
			wabaIdInput: "",
		};
		const next = { ...current, ...patch };
		window.localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(next));
	} catch {
		// ignore
	}
};

const recordEvent = async (
	stepName: string,
	metadata?: Record<string, unknown>,
) => {
	try {
		await fetch("/api/welcome/events", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ step_name: stepName, metadata: metadata ?? {} }),
		});
	} catch {
		// ignore telemetry failure
	}
};

/** Step indicator dot with connecting line for multi-step wizard. */
const StepDot = ({
	index,
	status,
	canNavigate,
	onClick,
	label,
}: {
	readonly index: number;
	readonly status: StepStatus;
	readonly canNavigate: boolean;
	readonly onClick: () => void;
	readonly label: string;
}) => {
	const isLast = index === STEP_LABEL_KEYS.length - 1;

	return (
		<div className="flex items-start gap-3">
			<div className="flex flex-col items-center">
				<button
					type="button"
					onClick={onClick}
					disabled={!canNavigate}
					className={`flex size-7 items-center justify-center rounded-full border-2 transition-colors ${
						status === "done"
							? "border-emerald-500 bg-emerald-50 text-emerald-600 dark:border-emerald-400 dark:bg-emerald-950/30 dark:text-emerald-400"
							: status === "active"
								? "border-emerald-500 bg-emerald-50 text-emerald-600 dark:border-emerald-400 dark:bg-emerald-950/30 dark:text-emerald-400"
								: "border-border bg-background text-muted-foreground"
					} ${canNavigate ? "cursor-pointer hover:border-emerald-400 dark:hover:border-emerald-500" : "cursor-default"}`}
					aria-label={label}
				>
					{status === "done" ? (
						<CheckCircle2 className="size-4" />
					) : status === "active" ? (
						<span className="size-2 rounded-full bg-emerald-500 dark:bg-emerald-400" />
					) : (
						<span className="size-1.5 rounded-full bg-muted-foreground/40" />
					)}
				</button>
				{!isLast && (
					<div
						className={`w-0.5 flex-1 min-h-4 transition-colors ${
							status === "done"
								? "bg-emerald-300 dark:bg-emerald-700"
								: "bg-border"
						}`}
					/>
				)}
			</div>
			<div className="pt-0.5 pb-3">
				<span
					className={`text-sm font-medium ${
						status === "pending"
							? "text-muted-foreground"
							: status === "done"
								? "text-emerald-700 dark:text-emerald-400"
								: "text-foreground"
					}`}
				>
					{label}
				</span>
			</div>
		</div>
	);
};

interface WelcomeWizardProps {
	readonly demoMode: boolean;
	readonly webhookUrl: string;
	readonly workspaceId: string;
}

/**
 * BORD-179: Collapsible "Where do I find this?" helper for each credential
 * substep. Renders numbered steps plus a deep-link to Meta Business Suite.
 */
const WhereToFind = ({
	label,
	steps,
	href,
	linkLabel,
}: {
	readonly label: string;
	readonly steps: ReadonlyArray<string>;
	readonly href: string;
	readonly linkLabel: string;
}) => {
	const [open, setOpen] = useState(false);
	return (
		<div>
			<button
				type="button"
				onClick={() => setOpen((prev) => !prev)}
				className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
				aria-expanded={open}
			>
				<ChevronRight
					className={`size-3 transition-transform ${open ? "rotate-90" : ""}`}
				/>
				{label}
			</button>
			{open && (
				<div className="mt-2 rounded-md border bg-muted/40 p-3 text-xs space-y-2">
					<ol className="list-decimal space-y-1 pl-4">
						{steps.map((s) => (
							<li key={s}>{s}</li>
						))}
					</ol>
					<a
						href={href}
						target="_blank"
						rel="noopener noreferrer"
						className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 hover:underline"
					>
						{linkLabel}
						<ExternalLink className="size-3" />
					</a>
				</div>
			)}
		</div>
	);
};

export const WelcomeWizard = ({
	demoMode,
	webhookUrl,
	workspaceId,
}: WelcomeWizardProps) => {
	const t = useTranslations("welcome");
	const tRegistration = useTranslations("settings.channel.registration");
	const proofRecovery = usePhoneProofRecovery();
	const [step, setStep] = useState(1);
	const [bootstrapped, setBootstrapped] = useState(false);

	// Step 1 — token
	const [token, setToken] = useState("");

	const [tokenBusy, setTokenBusy] = useState(false);
	const [tokenError, setTokenError] = useState<string | null>(null);

	// Step 2 — WABA ID input + phone
	const [wabaIdInput, setWabaIdInput] = useState("");
	const [phones, setPhones] = useState<PhoneOption[]>([]);
	const [phonesLoading, setPhonesLoading] = useState(false);
	const [phoneError, setPhoneError] = useState<string | null>(null);
	const [selectedPhoneId, setSelectedPhoneId] = useState<string | null>(null);
	const [resolvedWabaId, setResolvedWabaId] = useState<string | null>(null);
	const [phoneSaving, setPhoneSaving] = useState(false);
	const [savedPhone, setSavedPhone] = useState<SavedPhone | null>(null);

	// Step 3 — verify token + the real webhook check (Meta's subscribed_apps and
	// the callback URL in effect, read by the webhook-subscription route)
	const [verifyToken, setVerifyToken] = useState("");
	const [verifyBusy, setVerifyBusy] = useState(false);
	const [verifyError, setVerifyError] = useState<string | null>(null);
	const [webhookChannel, setWebhookChannel] = useState<
		| { readonly kind: "idle" | "loading" | "missing" }
		| { readonly kind: "ready"; readonly channelId: string }
	>({ kind: "idle" });
	/** undefined = not read yet, null = the read failed. */
	const [webhookState, setWebhookState] = useState<
		WebhookSubscriptionState | null | undefined
	>(undefined);
	const webhookEventRecorded = useRef(false);

	// Step 4 — recipient
	const [recipient, setRecipient] = useState("");

	// Step 5/6 — delivery
	const [providerMessageId, setProviderMessageId] = useState<string | null>(
		null,
	);
	const [deliveryStatus, setDeliveryStatus] = useState<DeliveryStatus>("idle");
	const [deliveryError, setDeliveryError] = useState<string | null>(null);
	const [deliveryRegisterCode, setDeliveryRegisterCode] = useState<
		string | null
	>(null);
	const [confetti, setConfetti] = useState(false);

	const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	// Hydrate from localStorage.
	useEffect(() => {
		const p = readPersisted();
		if (p) {
			if (p.recipient) setRecipient(p.recipient);
			if (p.verifyToken) setVerifyToken(p.verifyToken);
			if (p.wabaIdInput) setWabaIdInput(p.wabaIdInput);
			if (p.step > 1 && p.step <= 6) setStep(p.step);
		}
		setBootstrapped(true);
	}, []);

	// Persist on changes
	useEffect(() => {
		if (!bootstrapped) return;
		writePersisted({
			step,
			recipient,
			verifyToken,
			wabaIdInput,
		});
	}, [bootstrapped, step, recipient, verifyToken, wabaIdInput]);

	const stepLabels = STEP_LABEL_KEYS.map((key) => t(`steps.${key}`));
	const progressPct = Math.round(((step - 1) / 6) * 100);

	const copyToClipboard = useCallback(async (text: string) => {
		try {
			await navigator.clipboard.writeText(text);
		} catch {
			// ignore clipboard failure
		}
	}, []);

	const saveToken = useCallback(async () => {
		const trimmed = token.trim();
		if (trimmed.length < 10) {
			setTokenError(t("errors.tokenTooShort"));
			return;
		}
		setTokenBusy(true);
		setTokenError(null);
		try {
			const saveRes = await fetch("/api/settings/secrets", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					secrets: [{ kind: "meta-access-token", value: trimmed }],
				}),
			});
			if (!saveRes.ok) {
				setTokenError(t("errors.saveFailed"));
				return;
			}

			// Saving is not verification. Recheck WABA access before showing
			// numbers, including when the operator replaces the token.
			setToken("");
			setPhones([]);
			setPhoneError(null);
			setSelectedPhoneId(null);
			setResolvedWabaId(null);
			setSavedPhone(null);
			setWebhookState(undefined);
			void recordEvent("token_saved");
			setStep(2);
		} catch {
			setTokenError(t("errors.saveFailed"));
		} finally {
			setTokenBusy(false);
		}
	}, [token, t]);

	// Fetch phone list using a user-supplied WABA ID.
	const loadPhones = useCallback(async () => {
		if (phonesLoading || phoneSaving) return;
		const waba = wabaIdInput.trim();
		if (!waba) {
			setPhoneError(t("errors.enterWabaId"));
			return;
		}
		setPhonesLoading(true);
		setPhoneError(null);
		setPhones([]);
		setSelectedPhoneId(null);
		setResolvedWabaId(null);
		setSavedPhone(null);
		try {
			const res = await fetch(
				`/api/welcome/phones?wabaId=${encodeURIComponent(waba)}`,
			);
			if (!res.ok) {
				const body = (await res.json().catch(() => null)) as {
					error?: unknown;
					diagnostics?: unknown;
				} | null;
				const { httpStatus, metaCode, metaSubcode } = phoneDiscoveryDiagnostics(
					body?.diagnostics,
				);
				const details = [
					httpStatus && t("errors.graphHttp", { value: String(httpStatus) }),
					metaCode && t("errors.graphCode", { value: String(metaCode) }),
					metaSubcode &&
						t("errors.graphSubcode", { value: String(metaSubcode) }),
				]
					.filter(Boolean)
					.join(" · ");
				const key = phoneListErrorKey(body?.error);
				const message = key === "errors.phoneAppProof" ? proofRecovery : t(key);
				setPhoneError([message, details].filter(Boolean).join(" "));
				return;
			}
			const body = (await res.json()) as {
				wabaId: string;
				phones: PhoneOption[];
			};
			setPhones(body.phones);
			setResolvedWabaId(body.wabaId);
			if (body.phones.length === 1) {
				setSelectedPhoneId(body.phones[0].id);
			}
		} catch {
			setPhoneError(t("errors.couldNotLoadPhones"));
		} finally {
			setPhonesLoading(false);
		}
	}, [wabaIdInput, phonesLoading, phoneSaving, proofRecovery, t]);

	const savePhone = useCallback(async () => {
		if (!selectedPhoneId || !resolvedWabaId) return;
		const selected = phones.find((p) => p.id === selectedPhoneId);
		if (!selected) return;
		setPhoneSaving(true);
		setPhoneError(null);
		try {
			const res = await fetch("/api/welcome/phones", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					wabaId: resolvedWabaId,
					phoneNumberId: selected.id,
					displayPhoneNumber: selected.displayPhoneNumber,
					verifiedName: selected.verifiedName,
				}),
			});
			if (!res.ok) {
				const body = (await res.json().catch(() => ({}))) as {
					error?: string;
				};
				throw new Error(body.error || t("errors.phoneSaveFailed"));
			}
			// BORD-1133: the save auto-registers once when Meta's preflight allows
			// it and reports the outcome; it never fails the save. Stay on this
			// step so the operator sees the outcome and can finish registration
			// in the inline panel, then continue.
			const body = (await res.json().catch(() => ({}))) as {
				overview?: { channel?: { id?: unknown } };
				registration?: unknown;
			};
			const channelId = body.overview?.channel?.id;
			setSavedPhone((current) => ({
				phoneNumberId: selected.id,
				expectedTarget: formatRegistrationTarget(selected.id, resolvedWabaId),
				channelId:
					typeof channelId === "string" && channelId.length > 0
						? channelId
						: null,
				registration: parseImportRegistrationOutcome(body.registration),
				saveId: (current?.saveId ?? 0) + 1,
			}));
		} catch (error) {
			setPhoneError(
				error instanceof Error ? error.message : t("errors.couldNotSavePhone"),
			);
		} finally {
			setPhoneSaving(false);
		}
	}, [selectedPhoneId, resolvedWabaId, phones, t]);

	const generateVerifyToken = useCallback(async () => {
		setVerifyBusy(true);
		setVerifyError(null);
		try {
			// Generate client-side first so a network hiccup doesn't block the user.
			// The token is cryptographically random bytes encoded as base64url.
			const bytes = new Uint8Array(32);
			crypto.getRandomValues(bytes);
			const b64 = btoa(String.fromCharCode(...bytes))
				.replace(/\+/g, "-")
				.replace(/\//g, "_")
				.replace(/=/g, "");
			const generated = `swb_${b64}`;
			setVerifyToken(generated);

			// Persist to vault in the background — best-effort, won't block UI.
			fetch("/api/settings/secrets", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					secrets: [{ kind: "meta-verify-token", value: generated }],
				}),
			}).catch(() => {
				// Swallow — user can re-save if the network was down
			});
		} catch (error) {
			setVerifyError(
				error instanceof Error
					? error.message
					: t("errors.couldNotGenerateToken"),
			);
		} finally {
			setVerifyBusy(false);
		}
	}, [t]);

	// Step 3 checks the channel saved in step 2, or (after a reload) the
	// workspace's default WhatsApp channel with a real WABA id.
	const savedChannelId = savedPhone?.channelId ?? null;
	useEffect(() => {
		if (step !== 3) return;
		// The panel re-reads on every visit; never reuse another number's state.
		setWebhookState(undefined);
		if (savedChannelId) {
			setWebhookChannel({ kind: "ready", channelId: savedChannelId });
			return;
		}
		let cancelled = false;
		setWebhookChannel({ kind: "loading" });
		void (async () => {
			try {
				const res = await fetch("/api/settings/channels", {
					cache: "no-store",
				});
				const body = (await res.json().catch(() => ({}))) as {
					channels?: ReadonlyArray<{
						id?: unknown;
						provider?: unknown;
						wabaId?: unknown;
						isDefault?: unknown;
					}>;
				};
				const candidates = (
					res.ok && Array.isArray(body.channels) ? body.channels : []
				).filter(
					(item) =>
						typeof item.id === "string" &&
						item.provider === "meta_whatsapp_cloud" &&
						typeof item.wabaId === "string" &&
						/^\d+$/.test(item.wabaId),
				);
				const pick =
					candidates.find((item) => item.isDefault === true) ?? candidates[0];
				if (cancelled) return;
				setWebhookChannel(
					typeof pick?.id === "string"
						? { kind: "ready", channelId: pick.id }
						: { kind: "missing" },
				);
			} catch {
				if (!cancelled) setWebhookChannel({ kind: "missing" });
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [step, savedChannelId]);

	// Continue is blocked only by a definite problem Meta reports: the WABA is
	// not subscribed, or the callback is missing or points somewhere that is
	// not Switchbord's ingest. A value Meta did not report, or a read that
	// failed (shown by the panel), never traps the operator.
	const webhookConfirmed =
		webhookState?.subscribed === true && webhookState.callbackMatches === true;
	const webhookCanContinue =
		webhookState !== undefined &&
		webhookState?.subscribed !== false &&
		webhookState?.callbackMatches !== false;

	useEffect(() => {
		if (!webhookConfirmed || webhookEventRecorded.current) return;
		webhookEventRecorded.current = true;
		void recordEvent("webhook_validated");
	}, [webhookConfirmed]);

	const sendTestMessage = useCallback(async () => {
		if (!recipient) return;
		setDeliveryStatus("sending");
		setDeliveryError(null);
		setDeliveryRegisterCode(null);
		try {
			const res = await fetch("/api/welcome/send-test", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ recipient }),
			});
			if (!res.ok) {
				const body = (await res.json().catch(() => ({}))) as {
					error?: string;
					detail?: string;
				};
				const message = body.error || "send_failed";
				const detail = body.detail ? `: ${body.detail}` : "";
				throw new Error(`${message}${detail}`);
			}
			const body = (await res.json()) as {
				providerMessageId: string | null;
				demo?: boolean;
			};
			setProviderMessageId(body.providerMessageId);
			setDeliveryStatus("sent");
			await recordEvent("test_message_sent", {
				providerMessageId: body.providerMessageId,
			});
			setStep(6);

			if (demoMode || body.demo) {
				// Simulate delivered after 1s.
				setTimeout(() => {
					setDeliveryStatus("delivered");
					setConfetti(true);
					void recordEvent("welcome_completed", { demo: true });
				}, 1000);
			}
		} catch (error) {
			setDeliveryStatus("failed");
			const raw =
				error instanceof Error
					? error.message
					: t("errors.couldNotSendMessage");
			// Map known error codes to actionable messages
			const friendly: Record<string, string> = {
				channel_not_configured: t("errors.channelNotConfigured"),
				meta_access_token_missing: t("errors.metaAccessTokenMissing"),
				meta_send_failed: raw.replace(
					"meta_send_failed",
					t("errors.metaRejectedSend"),
				),
			};
			const code = raw.split(":")[0].trim();
			setDeliveryError(friendly[code] ?? raw);
			// BORD-1133: 133010 / 131045 mean the number is not registered on the
			// Cloud API yet; point the operator at the register action.
			setDeliveryRegisterCode(sendFailureRegistrationCode(raw));
		}
	}, [recipient, demoMode, t]);

	// Delivery realtime + polling fallback, only once we're on step 6 with a provider id.
	useEffect(() => {
		if (step !== 6) return;
		if (!providerMessageId) return;
		if (demoMode) return;
		if (deliveryStatus === "delivered" || deliveryStatus === "read") return;

		const supabase = createBrowserSupabaseClient();
		let cancelled = false;
		let attempts = 0;

		const channel = supabase
			.channel(`welcome-delivery-${providerMessageId}`)
			.on(
				"postgres_changes",
				{
					event: "INSERT",
					schema: "public",
					table: "message_events",
				},
				(payload: { new?: Record<string, unknown> }) => {
					const row = payload.new as
						| { event_type?: string; payload?: Record<string, unknown> }
						| undefined;
					if (!row) return;
					const evt = (row.event_type || "").toLowerCase();
					if (evt === "delivered" || evt === "message.delivered") {
						setDeliveryStatus("delivered");
						setConfetti(true);
						void recordEvent("welcome_completed");
					} else if (evt === "read" || evt === "message.read") {
						setDeliveryStatus("read");
					}
				},
			)
			.subscribe();

		// BORD-203: Broadcast listener alongside postgres_changes for delivery status.
		// Falls back gracefully if workspaceId is not available.
		const broadcastChannel = subscribeToWorkspace(
			supabase,
			workspaceId,
			(event, _payload) => {
				if (event === MESSAGE_STATUS_UPDATED) {
					// The polling fallback will pick up the actual status;
					// this Broadcast signal tells us something changed.
				}
			},
		);

		// Polling fallback every 2s up to 90s.
		const tick = async () => {
			attempts += 1;
			if (cancelled) return;
			try {
				const res = await fetch(
					`/api/operations?messageProviderId=${encodeURIComponent(providerMessageId)}`,
				);
				if (res.ok) {
					const body = (await res.json()) as {
						status?: string;
					};
					if (body.status === "delivered") {
						setDeliveryStatus("delivered");
						setConfetti(true);
						void recordEvent("welcome_completed");
						return;
					}
					if (body.status === "read") {
						setDeliveryStatus("read");
					}
				}
			} catch {
				// swallow
			}
			if (attempts < 45 && !cancelled) {
				pollTimerRef.current = setTimeout(tick, 2000);
			}
		};
		pollTimerRef.current = setTimeout(tick, 2000);

		return () => {
			cancelled = true;
			if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
			void supabase.removeChannel(channel);
			void supabase.removeChannel(broadcastChannel);
		};
	}, [step, providerMessageId, demoMode, deliveryStatus]);

	const goToStep = (target: number) => {
		// Only allow navigating to completed steps or the current step
		if (target >= 1 && target < step) {
			setStep(target);
		}
	};

	const stepStatus = (index: number): StepStatus => {
		if (step > index) return "done";
		if (step === index) return "active";
		return "pending";
	};

	const recipientValid = useMemo(
		() => /^\+?\d{8,15}$/.test(recipient.replace(/[\s-]/g, "")),
		[recipient],
	);

	return (
		<div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
			{demoMode && (
				<Alert>
					<AlertTitle>{t("demoMode.title")}</AlertTitle>
					<AlertDescription>{t("demoMode.description")}</AlertDescription>
				</Alert>
			)}

			<KnownPhoneCheck key={`${workspaceId}:${step}`} />

			{/* Step tracker card with visual indicators */}
			<Card className="border-border/70">
				<CardHeader>
					<div className="flex items-start justify-between gap-3">
						<div className="space-y-1">
							<CardDescription>
								{t("progress", { step, total: 6, label: stepLabels[step - 1] })}
							</CardDescription>
							<CardTitle>{t("tracker.title")}</CardTitle>
						</div>
						<Badge variant="outline" data-testid="welcome-workspace">
							{workspaceId.slice(0, 8)}
						</Badge>
					</div>
					<Progress className="mt-4 h-1.5" value={progressPct} />
				</CardHeader>
				<CardContent className="flex flex-col gap-0">
					{stepLabels.map((label, i) => {
						const status = stepStatus(i + 1);
						const canNavigate = i + 1 < step && !phonesLoading && !phoneSaving;
						return (
							<StepDot
								key={label}
								index={i}
								status={status}
								canNavigate={canNavigate}
								onClick={() => canNavigate && goToStep(i + 1)}
								label={label}
							/>
						);
					})}
				</CardContent>
			</Card>

			{step === 1 && (
				<Card className="border-border/70">
					<CardHeader>
						<CardTitle>{t("token.title")}</CardTitle>
						<CardDescription>{t("token.description")}</CardDescription>
					</CardHeader>
					<CardContent className="flex flex-col gap-3">
						<Input
							type="password"
							placeholder="EAAG…"
							value={token}
							onChange={(e) => setToken(e.target.value)}
							disabled={tokenBusy}
							autoFocus
						/>
						<WhereToFind
							label={t("token.whereLabel")}
							steps={[
								t("token.whereSteps.openDashboard"),
								t("token.whereSteps.switchSettings"),
								t("token.whereSteps.selectUser"),
								t("token.whereSteps.grantScopes"),
								t("token.whereSteps.copyToken"),
							]}
							href="https://business.facebook.com/settings/system-users"
							linkLabel={t("openMetaBusinessSuite")}
						/>
						{tokenError && (
							<p className="text-sm text-destructive" role="alert">
								{tokenError}
							</p>
						)}
						<div className="flex gap-2">
							<Button onClick={saveToken} disabled={tokenBusy || !token}>
								{tokenBusy ? (
									<>
										<Loader2 className="mr-2 size-4 animate-spin" />{" "}
										{t("actions.saving")}
									</>
								) : (
									t("actions.saveAndContinue")
								)}
							</Button>
						</div>
					</CardContent>
				</Card>
			)}

			{step === 2 && (
				<Card className="border-border/70">
					<CardHeader>
						<CardTitle>{t("phone.title")}</CardTitle>
						<CardDescription>{t("phone.description")}</CardDescription>
					</CardHeader>
					<CardContent className="flex flex-col gap-4">
						{/* WABA ID input */}
						<div className="flex flex-col gap-2">
							<label className="text-sm font-medium" htmlFor="waba-id-input">
								{t("phone.wabaIdLabel")}
							</label>
							<div className="flex gap-2">
								<Input
									id="waba-id-input"
									placeholder="123456789012345"
									value={wabaIdInput}
									onChange={(e) => {
										setWabaIdInput(e.target.value);
										setPhones([]);
										setPhoneError(null);
										setSelectedPhoneId(null);
										setResolvedWabaId(null);
										setSavedPhone(null);
									}}
									disabled={phonesLoading || phoneSaving}
									onKeyDown={(e) => {
										if (e.key === "Enter") void loadPhones();
									}}
								/>
								<Button
									variant="outline"
									onClick={loadPhones}
									disabled={phonesLoading || phoneSaving || !wabaIdInput.trim()}
								>
									{phonesLoading ? (
										<Loader2 className="size-4 animate-spin" />
									) : (
										t("actions.loadPhones")
									)}
								</Button>
							</div>
							<p className="text-xs text-muted-foreground">
								{t("phone.numericHint")}
							</p>
							<WhereToFind
								label={t("phone.whereLabel")}
								steps={[
									t("phone.whereSteps.openSettings"),
									t("phone.whereSteps.expandAccounts"),
									t("phone.whereSteps.selectWaba"),
									t("phone.whereSteps.copyId"),
								]}
								href="https://business.facebook.com/settings/whatsapp-business-accounts/"
								linkLabel={t("openMetaBusinessSuite")}
							/>
						</div>

						{/* Phone list — shown after successful load */}
						{phoneError && (
							<p
								className="whitespace-pre-line text-sm text-destructive"
								role="alert"
							>
								{phoneError}
							</p>
						)}
						{!phonesLoading &&
							phones.length === 0 &&
							resolvedWabaId &&
							!phoneError && (
								<p className="text-sm text-muted-foreground">
									{t("phone.noneFound")}
								</p>
							)}
						{phones.length > 0 && (
							<div className="flex flex-col gap-2">
								<p className="text-sm font-medium">{t("phone.selectPhone")}</p>
								{phones.map((p) => {
									const phoneBadge = derivePhoneStatusBadge(p);
									const metaStatusKnown =
										(typeof p.status === "string" && p.status.length > 0) ||
										(typeof p.platformType === "string" &&
											p.platformType.length > 0);
									return (
										<label
											key={p.id}
											className={`flex cursor-pointer items-center gap-3 rounded-lg border p-3 transition-colors ${
												selectedPhoneId === p.id
													? "border-emerald-500 bg-emerald-50/50 dark:border-emerald-400 dark:bg-emerald-950/20"
													: "border-border hover:border-border/80 bg-background"
											}`}
										>
											<input
												type="radio"
												name="phone"
												value={p.id}
												checked={selectedPhoneId === p.id}
												onChange={() => setSelectedPhoneId(p.id)}
											/>
											<div className="flex-1">
												<div className="font-medium">
													{p.displayPhoneNumber}
												</div>
												<div className="text-xs text-muted-foreground">
													{p.verifiedName} ·{" "}
													{t("phone.quality", { rating: p.qualityRating })}
												</div>
												{phoneBadge || metaStatusKnown ? (
													<div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
														{phoneBadge ? (
															<RegistrationBadge
																badge={phoneBadge}
																label={tRegistration(
																	registrationBadgeKey(phoneBadge),
																)}
															/>
														) : null}
														{metaStatusKnown ? (
															<span>
																{t("phone.metaStatus", {
																	status: metaValueText(
																		p.status,
																		t("phone.metaUnknown"),
																	),
																	platformType: metaValueText(
																		p.platformType,
																		t("phone.metaUnknown"),
																	),
																	codeVerification: metaValueText(
																		p.codeVerificationStatus,
																		t("phone.metaUnknown"),
																	),
																})}
															</span>
														) : null}
													</div>
												) : null}
											</div>
										</label>
									);
								})}
							</div>
						)}

						{savedPhone && savedPhone.phoneNumberId === selectedPhoneId ? (
							<div
								className="flex flex-col gap-3 rounded-lg border border-border/70 p-4"
								data-testid="welcome-registration"
							>
								{savedPhone.registration ? (
									<p
										className={`text-sm ${
											importRegistrationOutcomeTone(savedPhone.registration) ===
											"success"
												? "text-emerald-600 dark:text-emerald-400"
												: importRegistrationOutcomeTone(
															savedPhone.registration,
														) === "warning"
													? "text-amber-700 dark:text-amber-400"
													: "text-destructive"
										}`}
										role={
											savedPhone.registration.status === "failed"
												? "alert"
												: "status"
										}
									>
										{t(
											`registration.outcome.${importRegistrationOutcomeKey(savedPhone.registration)}`,
										)}
									</p>
								) : null}
								{savedPhone.channelId ? (
									<ChannelRegistrationPanel
										key={`${savedPhone.channelId}-${savedPhone.saveId}`}
										channelId={savedPhone.channelId}
										expectedTarget={savedPhone.expectedTarget}
										initialError={
											savedPhone.registration?.status === "failed"
												? savedPhone.registration
												: null
										}
									/>
								) : null}
								<p className="text-xs text-muted-foreground">
									{t("registration.continueHint")}
								</p>
							</div>
						) : null}

						<div className="flex gap-2">
							<Button
								variant="outline"
								onClick={() => setStep(1)}
								disabled={phonesLoading || phoneSaving}
							>
								{t("phone.back")}
							</Button>
							{savedPhone && savedPhone.phoneNumberId === selectedPhoneId ? (
								<Button onClick={() => setStep(3)}>
									{t("actions.continue")}
								</Button>
							) : (
								<Button
									onClick={savePhone}
									disabled={!selectedPhoneId || phoneSaving}
								>
									{phoneSaving ? (
										<>
											<Loader2 className="mr-2 size-4 animate-spin" />{" "}
											{t("actions.saving")}
										</>
									) : (
										t("actions.useThisNumber")
									)}
								</Button>
							)}
						</div>
					</CardContent>
				</Card>
			)}

			{step === 3 && (
				<Card className="border-border/70">
					<CardHeader>
						<CardTitle>{t("webhook.title")}</CardTitle>
						<CardDescription>{t("webhook.description")}</CardDescription>
					</CardHeader>
					<CardContent className="flex flex-col gap-3">
						<div>
							<div className="text-xs text-muted-foreground mb-1">
								{t("webhook.callbackUrl")}
							</div>
							<div className="flex items-center gap-2">
								<code className="flex-1 rounded-md bg-muted px-2 py-1.5 text-xs dark:bg-muted/50">
									{webhookUrl}
								</code>
								<Button
									size="sm"
									variant="outline"
									onClick={() => copyToClipboard(webhookUrl)}
								>
									<Copy className="size-3" />
								</Button>
							</div>
						</div>
						<div>
							<div className="text-xs text-muted-foreground mb-1">
								{t("webhook.verifyToken")}
							</div>
							<SecretInput
								value={verifyToken}
								onChange={(value) => setVerifyToken(value)}
								placeholder="swb_…"
								onGenerate={generateVerifyToken}
								showGenerate
								disabled={verifyBusy}
							/>
						</div>
						{verifyError && (
							<p className="text-sm text-destructive" role="alert">
								{verifyError}
							</p>
						)}
						{webhookChannel.kind === "loading" ? (
							<p className="flex items-center gap-2 text-sm text-muted-foreground">
								<Loader2 className="size-4 animate-spin" />
								{t("webhook.loadingChannel")}
							</p>
						) : webhookChannel.kind === "missing" ? (
							<p className="text-sm text-destructive" role="alert">
								{t("webhook.noChannel")}
							</p>
						) : webhookChannel.kind === "ready" ? (
							<WebhookDeliveryPanel
								key={webhookChannel.channelId}
								channelId={webhookChannel.channelId}
								onStateChange={setWebhookState}
							/>
						) : null}
						{webhookConfirmed ? (
							<p
								className="text-sm text-emerald-600 dark:text-emerald-400"
								role="status"
							>
								<CheckCircle2 className="inline size-4 mr-1" />
								{t("webhook.confirmed")}
							</p>
						) : webhookState === null ? (
							<p className="text-sm text-muted-foreground" role="status">
								{t("webhook.unreadable")}
							</p>
						) : webhookCanContinue ? (
							<p className="text-sm text-muted-foreground" role="status">
								{t("webhook.partlyConfirmed")}
							</p>
						) : webhookState ? (
							<p className="text-sm text-muted-foreground">
								{t("webhook.blocked")}
							</p>
						) : null}
						<div className="flex gap-2">
							<Button variant="outline" onClick={() => setStep(2)}>
								{t("actions.back")}
							</Button>
							<Button onClick={() => setStep(4)} disabled={!webhookCanContinue}>
								{t("actions.continue")}
							</Button>
						</div>
					</CardContent>
				</Card>
			)}

			{step === 4 && (
				<Card className="border-border/70">
					<CardHeader>
						<CardTitle>{t("recipient.title")}</CardTitle>
						<CardDescription>{t("recipient.description")}</CardDescription>
					</CardHeader>
					<CardContent className="flex flex-col gap-3">
						<Input
							type="tel"
							placeholder="+141****1212"
							value={recipient}
							onChange={(e) => setRecipient(e.target.value)}
						/>
						<div className="flex gap-2">
							<Button variant="outline" onClick={() => setStep(3)}>
								{t("actions.back")}
							</Button>
							<Button
								onClick={() => {
									void recordEvent("recipient_selected");
									setStep(5);
								}}
								disabled={!recipientValid}
							>
								{t("actions.continue")}
							</Button>
						</div>
					</CardContent>
				</Card>
			)}

			{step === 5 && (
				<Card className="border-border/70">
					<CardHeader>
						<CardTitle>{t("send.title")}</CardTitle>
						<CardDescription>
							{t("send.description", { recipient })}
						</CardDescription>
					</CardHeader>
					<CardContent className="flex flex-col gap-3">
						{deliveryError && (
							<p className="text-sm text-destructive" role="alert">
								{deliveryError}
							</p>
						)}
						{deliveryRegisterCode ? (
							<Alert>
								<AlertDescription className="flex flex-col items-start gap-2">
									<span>
										{t("send.registerHint", { code: deliveryRegisterCode })}
									</span>
									{savedPhone?.channelId ? (
										<Button
											size="sm"
											variant="outline"
											onClick={() => setStep(2)}
										>
											{t("actions.registerThisNumber")}
										</Button>
									) : (
										<Button asChild size="sm" variant="outline">
											<Link href="/settings/integrations/channels/whatsapp">
												{t("actions.registerThisNumber")}
											</Link>
										</Button>
									)}
								</AlertDescription>
							</Alert>
						) : null}
						<div className="flex gap-2">
							<Button variant="outline" onClick={() => setStep(4)}>
								{t("actions.back")}
							</Button>
							<Button
								onClick={sendTestMessage}
								disabled={deliveryStatus === "sending"}
							>
								{deliveryStatus === "sending" ? (
									<>
										<Loader2 className="mr-2 size-4 animate-spin" />{" "}
										{t("actions.sending")}
									</>
								) : (
									<>
										<Send className="mr-2 size-4" />{" "}
										{t("actions.sendTestMessage")}
									</>
								)}
							</Button>
						</div>
					</CardContent>
				</Card>
			)}

			{step === 6 && (
				<Card className="border-border/70">
					<CardHeader>
						<CardTitle>{t("delivery.title")}</CardTitle>
						<CardDescription>{t("delivery.description")}</CardDescription>
					</CardHeader>
					<CardContent className="flex flex-col gap-3">
						<div className="flex items-center gap-2 text-sm">
							{deliveryStatus === "sending" && (
								<>
									<Loader2 className="size-4 animate-spin" />{" "}
									{t("delivery.sending")}
								</>
							)}
							{deliveryStatus === "sent" && (
								<>
									<Loader2 className="size-4 animate-spin" />{" "}
									{t("delivery.sentWaiting")}
								</>
							)}
							{deliveryStatus === "delivered" && (
								<>
									<CheckCircle2 className="size-4 text-emerald-500 dark:text-emerald-400" />{" "}
									{t("delivery.delivered")}
								</>
							)}
							{deliveryStatus === "read" && (
								<>
									<CheckCircle2 className="size-4 text-emerald-500 dark:text-emerald-400" />{" "}
									{t("delivery.read")}
								</>
							)}
							{deliveryStatus === "failed" && (
								<span className="text-destructive">{t("delivery.failed")}</span>
							)}
							{deliveryStatus === "idle" && (
								<span className="text-muted-foreground">
									{t("delivery.waiting")}
								</span>
							)}
						</div>
						{providerMessageId && (
							<div className="text-xs text-muted-foreground">
								{t("delivery.providerMessageId")}:{" "}
								<code className="rounded-md bg-muted px-1.5 py-0.5 dark:bg-muted/50">
									{providerMessageId}
								</code>
							</div>
						)}
						{confetti && (
							<Alert className="border-emerald-200 bg-emerald-50/50 dark:border-emerald-800 dark:bg-emerald-950/20">
								<PartyPopper className="size-4 text-emerald-600 dark:text-emerald-400" />
								<AlertTitle className="text-emerald-900 dark:text-emerald-100">
									{t("delivery.liveTitle")}
								</AlertTitle>
								<AlertDescription className="text-emerald-700 dark:text-emerald-300">
									{t("delivery.liveDescription")}
								</AlertDescription>
							</Alert>
						)}
						<div className="flex gap-2">
							{(deliveryStatus === "delivered" ||
								deliveryStatus === "read") && (
								<>
									<Button asChild>
										<Link href="/inbox">{t("actions.openInbox")}</Link>
									</Button>
									<Button variant="outline" onClick={() => setStep(5)}>
										{t("actions.resend")}
									</Button>
								</>
							)}
							{deliveryStatus === "failed" && (
								<Button variant="outline" onClick={() => setStep(5)}>
									{t("actions.retry")}
								</Button>
							)}
							{(deliveryStatus === "sent" ||
								deliveryStatus === "sending" ||
								deliveryStatus === "idle") && (
								<Button variant="outline" onClick={() => setStep(3)}>
									{t("actions.backToWebhookSetup")}
								</Button>
							)}
						</div>
					</CardContent>
				</Card>
			)}
		</div>
	);
};
