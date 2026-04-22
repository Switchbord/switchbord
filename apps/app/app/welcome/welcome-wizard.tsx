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
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

interface PhoneOption {
	readonly id: string;
	readonly displayPhoneNumber: string;
	readonly verifiedName: string;
	readonly qualityRating: string;
}

type StepStatus = "pending" | "active" | "done";
type DeliveryStatus =
	| "idle"
	| "sending"
	| "sent"
	| "delivered"
	| "read"
	| "failed";

const STEP_LABELS = [
	"Meta access token",
	"WABA & phone number",
	"Webhook configuration",
	"Test recipient",
	"Send hello_world",
	"Delivery",
] as const;

const LOCAL_STORAGE_KEY = "sb-welcome-state-v1";

interface PersistedState {
	step: number;
	recipient: string;
	verifyToken: string;
	wabaIdInput: string;
	resolvedWabaId: string;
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
			resolvedWabaId: "",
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
	const isLast = index === STEP_LABELS.length - 1;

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
					aria-label={`Step ${index + 1}: ${label}`}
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
}: {
	readonly label: string;
	readonly steps: ReadonlyArray<string>;
	readonly href: string;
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
						Open Meta Business Suite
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
	const [step, setStep] = useState(1);
	const [bootstrapped, setBootstrapped] = useState(false);

	// Step 1 — token
	const [token, setToken] = useState("");
	const [tokenValid, setTokenValid] = useState(false);
	const [tokenLast4, setTokenLast4] = useState<string | null>(null);
	const [tokenFirst4, setTokenFirst4] = useState<string | null>(null);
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

	// Step 3 — verify token
	const [verifyToken, setVerifyToken] = useState("");
	const [verifyBusy, setVerifyBusy] = useState(false);
	const [verifyError, setVerifyError] = useState<string | null>(null);
	const [validationOk, setValidationOk] = useState(false);

	// Step 4 — recipient
	const [recipient, setRecipient] = useState("");

	// Step 5/6 — delivery
	const [providerMessageId, setProviderMessageId] = useState<string | null>(
		null,
	);
	const [deliveryStatus, setDeliveryStatus] = useState<DeliveryStatus>("idle");
	const [deliveryError, setDeliveryError] = useState<string | null>(null);
	const [confetti, setConfetti] = useState(false);

	const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	// Hydrate from localStorage.
	useEffect(() => {
		const p = readPersisted();
		if (p) {
			if (p.recipient) setRecipient(p.recipient);
			if (p.verifyToken) setVerifyToken(p.verifyToken);
			if (p.wabaIdInput) setWabaIdInput(p.wabaIdInput);
			if (p.resolvedWabaId) setResolvedWabaId(p.resolvedWabaId);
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
			resolvedWabaId: resolvedWabaId ?? "",
		});
	}, [bootstrapped, step, recipient, verifyToken, wabaIdInput, resolvedWabaId]);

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
			setTokenError("Token looks too short.");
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
				const body = (await saveRes.json().catch(() => ({}))) as {
					error?: string;
				};
				throw new Error(body.error || "save_failed");
			}

			const validateRes = await fetch("/api/settings/secrets/validate", {
				method: "POST",
			});
			if (!validateRes.ok) {
				const body = (await validateRes.json().catch(() => ({}))) as {
					error?: string;
				};
				throw new Error(body.error || "validate_failed");
			}

			setTokenValid(true);
			setTokenFirst4(trimmed.slice(0, 4));
			setTokenLast4(trimmed.slice(-4));
			await recordEvent("token_saved");
			setStep(2);
		} catch (error) {
			setTokenError(
				error instanceof Error ? error.message : "Could not validate token.",
			);
		} finally {
			setTokenBusy(false);
		}
	}, [token]);

	// Fetch phone list using a user-supplied WABA ID.
	const loadPhones = useCallback(async () => {
		const waba = wabaIdInput.trim();
		if (!waba) {
			setPhoneError("Please enter your WABA ID.");
			return;
		}
		setPhonesLoading(true);
		setPhoneError(null);
		setPhones([]);
		setSelectedPhoneId(null);
		try {
			const res = await fetch(
				`/api/welcome/phones?wabaId=${encodeURIComponent(waba)}`,
			);
			if (!res.ok) {
				const body = (await res.json().catch(() => ({}))) as {
					error?: string;
				};
				throw new Error(body.error || "phones_failed");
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
		} catch (error) {
			setPhoneError(
				error instanceof Error
					? error.message
					: "Could not load phone numbers.",
			);
		} finally {
			setPhonesLoading(false);
		}
	}, [wabaIdInput]);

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
				throw new Error(body.error || "phone_save_failed");
			}
			setStep(3);
		} catch (error) {
			setPhoneError(
				error instanceof Error
					? error.message
					: "Could not save phone selection.",
			);
		} finally {
			setPhoneSaving(false);
		}
	}, [selectedPhoneId, resolvedWabaId, phones]);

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
				error instanceof Error ? error.message : "Could not generate token.",
			);
		} finally {
			setVerifyBusy(false);
		}
	}, []);

	const runValidation = useCallback(async () => {
		setVerifyBusy(true);
		setVerifyError(null);
		try {
			const res = await fetch("/api/settings/secrets/validate", {
				method: "POST",
			});
			if (!res.ok) {
				const body = (await res.json().catch(() => ({}))) as {
					error?: string;
				};
				throw new Error(body.error || "validate_failed");
			}
			setValidationOk(true);
			await recordEvent("webhook_validated");
		} catch (error) {
			setValidationOk(false);
			setVerifyError(
				error instanceof Error ? error.message : "Validation failed.",
			);
		} finally {
			setVerifyBusy(false);
		}
	}, []);

	const sendTestMessage = useCallback(async () => {
		if (!recipient) return;
		setDeliveryStatus("sending");
		setDeliveryError(null);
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
				error instanceof Error ? error.message : "Could not send message.";
			// Map known error codes to actionable messages
			const friendly: Record<string, string> = {
				channel_not_configured:
					"No channel configured yet. Complete step 2 to select a phone number first.",
				meta_access_token_missing:
					"Meta access token not saved. Go back to step 1 and re-save your token.",
				meta_send_failed: raw.replace(
					"meta_send_failed",
					"Meta rejected the send",
				),
			};
			const code = raw.split(":")[0].trim();
			setDeliveryError(friendly[code] ?? raw);
		}
	}, [recipient, demoMode]);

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
					<AlertTitle>Demo mode</AlertTitle>
					<AlertDescription>
						SWITCHBORD_DEMO_MODE is on. Meta API calls are mocked.
					</AlertDescription>
				</Alert>
			)}

			{/* Step tracker card with visual indicators */}
			<Card className="border-border/70">
				<CardHeader>
					<div className="flex items-start justify-between gap-3">
						<div className="space-y-1">
							<CardDescription>
								Step {step} of 6 · {STEP_LABELS[step - 1]}
							</CardDescription>
							<CardTitle>Get to first message</CardTitle>
						</div>
						<Badge variant="outline" data-testid="welcome-workspace">
							{workspaceId.slice(0, 8)}
						</Badge>
					</div>
					<Progress className="mt-4 h-1.5" value={progressPct} />
				</CardHeader>
				<CardContent className="flex flex-col gap-0">
					{STEP_LABELS.map((label, i) => {
						const status = stepStatus(i + 1);
						const canNavigate = i + 1 < step;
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
						<CardTitle>Paste your Meta access token</CardTitle>
						<CardDescription>
							We'll store it encrypted and validate it against Meta.
						</CardDescription>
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
							label="Where do I find the access token?"
							steps={[
								"Open your Meta App Dashboard.",
								"Switch to Business Settings → Users → System Users.",
								"Select the System User assigned to your WABA and click “Generate new token”.",
								"Select your WhatsApp app and grant whatsapp_business_management + whatsapp_business_messaging scopes.",
								"Copy the token (starts with EAAG…) and paste it above.",
							]}
							href="https://business.facebook.com/settings/system-users"
						/>
						{tokenError && (
							<p className="text-sm text-destructive" role="alert">
								{tokenError}
							</p>
						)}
						{tokenValid && tokenFirst4 && tokenLast4 && (
							<p className="text-sm text-emerald-600 dark:text-emerald-400">
								<CheckCircle2 className="inline size-4 mr-1" />
								Token validated: {tokenFirst4}…{tokenLast4}
							</p>
						)}
						<div className="flex gap-2">
							<Button onClick={saveToken} disabled={tokenBusy || !token}>
								{tokenBusy ? (
									<>
										<Loader2 className="mr-2 size-4 animate-spin" /> Validating
									</>
								) : (
									"Save & validate"
								)}
							</Button>
						</div>
					</CardContent>
				</Card>
			)}

			{step === 2 && (
				<Card className="border-border/70">
					<CardHeader>
						<CardTitle>Connect your WhatsApp account</CardTitle>
						<CardDescription>
							Enter your WhatsApp Business Account (WABA) ID to load your phone
							numbers. Find it in Meta Business Manager → Business Settings →
							Accounts → WhatsApp Accounts.
						</CardDescription>
					</CardHeader>
					<CardContent className="flex flex-col gap-4">
						{/* WABA ID input */}
						<div className="flex flex-col gap-2">
							<label className="text-sm font-medium" htmlFor="waba-id-input">
								WABA ID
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
									}}
									disabled={phonesLoading}
									onKeyDown={(e) => {
										if (e.key === "Enter") void loadPhones();
									}}
								/>
								<Button
									variant="outline"
									onClick={loadPhones}
									disabled={phonesLoading || !wabaIdInput.trim()}
								>
									{phonesLoading ? (
										<Loader2 className="size-4 animate-spin" />
									) : (
										"Load phones"
									)}
								</Button>
							</div>
							<p className="text-xs text-muted-foreground">
								Numeric ID, e.g. 123456789012345
							</p>
							<WhereToFind
								label="Where do I find the WABA ID?"
								steps={[
									"Open business.facebook.com/settings.",
									"In the left nav, expand Accounts → WhatsApp Accounts.",
									"Select your WABA — the numeric ID is shown under the account name (and in the URL).",
									"Copy the numeric ID into the field above.",
								]}
								href="https://business.facebook.com/settings/whatsapp-business-accounts/"
							/>
						</div>

						{/* Phone list — shown after successful load */}
						{phoneError && (
							<p className="text-sm text-destructive" role="alert">
								{phoneError}
							</p>
						)}
						{!phonesLoading &&
							phones.length === 0 &&
							resolvedWabaId &&
							!phoneError && (
								<p className="text-sm text-muted-foreground">
									No phone numbers found in this WABA. Check your Meta Business
									Manager configuration.
								</p>
							)}
						{phones.length > 0 && (
							<div className="flex flex-col gap-2">
								<p className="text-sm font-medium">Select a phone number</p>
								{phones.map((p) => (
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
											<div className="font-medium">{p.displayPhoneNumber}</div>
											<div className="text-xs text-muted-foreground">
												{p.verifiedName} · Quality {p.qualityRating}
											</div>
										</div>
									</label>
								))}
							</div>
						)}

						<div className="flex gap-2">
							<Button variant="outline" onClick={() => setStep(1)}>
								Back
							</Button>
							<Button
								onClick={savePhone}
								disabled={!selectedPhoneId || phoneSaving}
							>
								{phoneSaving ? (
									<>
										<Loader2 className="mr-2 size-4 animate-spin" /> Saving
									</>
								) : (
									"Use this number"
								)}
							</Button>
						</div>
					</CardContent>
				</Card>
			)}

			{step === 3 && (
				<Card className="border-border/70">
					<CardHeader>
						<CardTitle>Configure the webhook</CardTitle>
						<CardDescription>
							Paste these values into the WhatsApp webhook configuration in the
							Meta app dashboard, then click Validate.
						</CardDescription>
					</CardHeader>
					<CardContent className="flex flex-col gap-3">
						<div>
							<div className="text-xs text-muted-foreground mb-1">
								Callback URL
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
								Verify token
							</div>
							<SecretInput
								value={verifyToken}
								onChange={(value) => setVerifyToken(value)}
								placeholder="swb_…"
								onGenerate={generateVerifyToken}
								showGenerate
							/>
						</div>
						{verifyError && (
							<p className="text-sm text-destructive" role="alert">
								{verifyError}
							</p>
						)}
						{validationOk && (
							<p className="text-sm text-emerald-600 dark:text-emerald-400">
								<CheckCircle2 className="inline size-4 mr-1" />
								Configuration looks good.
							</p>
						)}
						<div className="flex gap-2">
							<Button variant="outline" onClick={() => setStep(2)}>
								Back
							</Button>
							<Button
								onClick={runValidation}
								disabled={verifyBusy || !verifyToken}
							>
								{verifyBusy ? (
									<>
										<Loader2 className="mr-2 size-4 animate-spin" /> Validating
									</>
								) : (
									"Validate configuration"
								)}
							</Button>
							<Button
								variant="outline"
								onClick={() => setStep(4)}
								disabled={!validationOk}
							>
								Continue
							</Button>
						</div>
					</CardContent>
				</Card>
			)}

			{step === 4 && (
				<Card className="border-border/70">
					<CardHeader>
						<CardTitle>Pick a test recipient</CardTitle>
						<CardDescription>
							Use your own number in international format (e.g. +141****1212).
							This is stored in your browser only.
						</CardDescription>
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
								Back
							</Button>
							<Button
								onClick={() => {
									void recordEvent("recipient_selected");
									setStep(5);
								}}
								disabled={!recipientValid}
							>
								Continue
							</Button>
						</div>
					</CardContent>
				</Card>
			)}

			{step === 5 && (
				<Card className="border-border/70">
					<CardHeader>
						<CardTitle>Send hello_world</CardTitle>
						<CardDescription>
							We'll send the `hello_world` template (en_US) to {recipient}.
						</CardDescription>
					</CardHeader>
					<CardContent className="flex flex-col gap-3">
						{deliveryError && (
							<p className="text-sm text-destructive" role="alert">
								{deliveryError}
							</p>
						)}
						<div className="flex gap-2">
							<Button variant="outline" onClick={() => setStep(4)}>
								Back
							</Button>
							<Button
								onClick={sendTestMessage}
								disabled={deliveryStatus === "sending"}
							>
								{deliveryStatus === "sending" ? (
									<>
										<Loader2 className="mr-2 size-4 animate-spin" /> Sending
									</>
								) : (
									<>
										<Send className="mr-2 size-4" /> Send test message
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
						<CardTitle>Delivery status</CardTitle>
						<CardDescription>
							Watching for delivery events for up to 90 seconds.
						</CardDescription>
					</CardHeader>
					<CardContent className="flex flex-col gap-3">
						<div className="flex items-center gap-2 text-sm">
							{deliveryStatus === "sending" && (
								<>
									<Loader2 className="size-4 animate-spin" /> Sending…
								</>
							)}
							{deliveryStatus === "sent" && (
								<>
									<Loader2 className="size-4 animate-spin" /> Sent — waiting for
									delivery event…
								</>
							)}
							{deliveryStatus === "delivered" && (
								<>
									<CheckCircle2 className="size-4 text-emerald-500 dark:text-emerald-400" />{" "}
									Delivered!
								</>
							)}
							{deliveryStatus === "read" && (
								<>
									<CheckCircle2 className="size-4 text-emerald-500 dark:text-emerald-400" />{" "}
									Read!
								</>
							)}
							{deliveryStatus === "failed" && (
								<span className="text-destructive">Failed to send.</span>
							)}
							{deliveryStatus === "idle" && (
								<span className="text-muted-foreground">Waiting to send…</span>
							)}
						</div>
						{providerMessageId && (
							<div className="text-xs text-muted-foreground">
								Provider message id:{" "}
								<code className="rounded-md bg-muted px-1.5 py-0.5 dark:bg-muted/50">
									{providerMessageId}
								</code>
							</div>
						)}
						{confetti && (
							<Alert className="border-emerald-200 bg-emerald-50/50 dark:border-emerald-800 dark:bg-emerald-950/20">
								<PartyPopper className="size-4 text-emerald-600 dark:text-emerald-400" />
								<AlertTitle className="text-emerald-900 dark:text-emerald-100">
									You're live!
								</AlertTitle>
								<AlertDescription className="text-emerald-700 dark:text-emerald-300">
									Your first message has been delivered. Jump into the inbox to
									keep going.
								</AlertDescription>
							</Alert>
						)}
						<div className="flex gap-2">
							{(deliveryStatus === "delivered" ||
								deliveryStatus === "read") && (
								<>
									<Button asChild>
										<Link href="/inbox">Open inbox</Link>
									</Button>
									<Button variant="outline" onClick={() => setStep(5)}>
										Resend
									</Button>
								</>
							)}
							{deliveryStatus === "failed" && (
								<Button variant="outline" onClick={() => setStep(5)}>
									Retry
								</Button>
							)}
							{(deliveryStatus === "sent" ||
								deliveryStatus === "sending" ||
								deliveryStatus === "idle") && (
								<Button variant="outline" onClick={() => setStep(3)}>
									Back to webhook setup
								</Button>
							)}
						</div>
					</CardContent>
				</Card>
			)}
		</div>
	);
};
