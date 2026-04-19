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
import {
	CheckCircle2,
	Circle,
	Copy,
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
	"Phone number",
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

interface WelcomeWizardProps {
	readonly demoMode: boolean;
	readonly webhookUrl: string;
	readonly workspaceId: string;
}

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

	// Step 2 — phone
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
			if (p.step > 1 && p.step <= 6) setStep(p.step);
		}
		setBootstrapped(true);
	}, []);

	// Persist on changes
	useEffect(() => {
		if (!bootstrapped) return;
		writePersisted({ step, recipient, verifyToken });
	}, [bootstrapped, step, recipient, verifyToken]);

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

	// When step 2 becomes active, fetch phone list.
	useEffect(() => {
		if (step !== 2) return;
		let cancelled = false;
		(async () => {
			setPhonesLoading(true);
			setPhoneError(null);
			try {
				const res = await fetch("/api/welcome/phones");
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
				if (cancelled) return;
				setPhones(body.phones);
				setResolvedWabaId(body.wabaId);
				if (body.phones.length === 1) {
					setSelectedPhoneId(body.phones[0].id);
				}
			} catch (error) {
				if (cancelled) return;
				setPhoneError(
					error instanceof Error
						? error.message
						: "Could not load phone numbers.",
				);
			} finally {
				if (!cancelled) setPhonesLoading(false);
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [step]);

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
			const genRes = await fetch("/api/settings/secrets/generate", {
				method: "POST",
			});
			if (!genRes.ok) {
				throw new Error("generate_failed");
			}
			const { token: generated } = (await genRes.json()) as { token: string };
			setVerifyToken(generated);

			// Persist it as the meta-verify-token secret.
			const saveRes = await fetch("/api/settings/secrets", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					secrets: [{ kind: "meta-verify-token", value: generated }],
				}),
			});
			if (!saveRes.ok) {
				throw new Error("verify_save_failed");
			}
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
				throw new Error(body.error || "send_failed");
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
			setDeliveryError(
				error instanceof Error ? error.message : "Could not send message.",
			);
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
					<Progress className="mt-4" value={progressPct} />
				</CardHeader>
				<CardContent className="flex flex-col gap-3">
					{STEP_LABELS.map((label, i) => {
						const status = stepStatus(i + 1);
						const canNavigate = i + 1 < step;
						return (
							<button
								key={label}
								type="button"
								onClick={() => canNavigate && goToStep(i + 1)}
								disabled={!canNavigate}
								className={`flex items-center gap-2 text-sm ${
									canNavigate
										? "cursor-pointer hover:text-primary transition-colors"
										: "cursor-default"
								}`}
								data-step={i + 1}
								data-status={status}
							>
								{status === "done" ? (
									<CheckCircle2 className="size-4 text-emerald-500 dark:text-emerald-400" />
								) : (
									<Circle
										className={
											status === "active"
												? "size-4 text-primary"
												: "size-4 text-muted-foreground"
										}
									/>
								)}
								<span
									className={
										status === "pending"
											? "text-muted-foreground"
											: "text-foreground"
									}
								>
									{i + 1}. {label}
								</span>
							</button>
						);
					})}
				</CardContent>
			</Card>

			{step === 1 && (
				<Card>
					<CardHeader>
						<CardTitle>Paste your Meta access token</CardTitle>
						<CardDescription>
							We'll store it encrypted and validate it against Meta.
						</CardDescription>
					</CardHeader>
					<CardContent className="flex flex-col gap-3">
						<Input
							type="password"
							placeholder="EAAG..."
							value={token}
							onChange={(e) => setToken(e.target.value)}
							disabled={tokenBusy}
							autoFocus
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
				<Card>
					<CardHeader>
						<CardTitle>Pick a phone number</CardTitle>
						<CardDescription>
							We'll load phone numbers from your WABA and save the primary
							channel.
						</CardDescription>
					</CardHeader>
					<CardContent className="flex flex-col gap-3">
						{phonesLoading && (
							<p className="text-sm text-muted-foreground">
								<Loader2 className="inline size-4 animate-spin mr-1" /> Loading
								phone numbers…
							</p>
						)}
						{phoneError && (
							<p className="text-sm text-destructive" role="alert">
								{phoneError}
							</p>
						)}
						<div className="flex flex-col gap-2">
							{phones.map((p) => (
								<label
									key={p.id}
									className={`flex cursor-pointer items-center gap-3 rounded-md border p-3 ${
										selectedPhoneId === p.id
											? "border-primary bg-primary/5"
											: "border-border"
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
				<Card>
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
								<code className="flex-1 rounded bg-muted px-2 py-1 text-xs">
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
							<div className="flex items-center gap-2">
								<code className="flex-1 rounded bg-muted px-2 py-1 text-xs">
									{verifyToken || "— not generated —"}
								</code>
								<Button
									size="sm"
									variant="outline"
									onClick={() => copyToClipboard(verifyToken)}
									disabled={!verifyToken}
								>
									<Copy className="size-3" />
								</Button>
							</div>
							<Button
								className="mt-2"
								variant="outline"
								size="sm"
								onClick={generateVerifyToken}
								disabled={verifyBusy}
							>
								{verifyToken ? "Regenerate" : "Generate verify token"}
							</Button>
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
				<Card>
					<CardHeader>
						<CardTitle>Pick a test recipient</CardTitle>
						<CardDescription>
							Use your own number in international format (e.g. +14155551212).
							This is stored in your browser only.
						</CardDescription>
					</CardHeader>
					<CardContent className="flex flex-col gap-3">
						<Input
							type="tel"
							placeholder="+14155551212"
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
				<Card>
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
				<Card>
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
									<CheckCircle2 className="size-4 text-emerald-500 dark:text-emerald-400" /> Read!
								</>
							)}
							{deliveryStatus === "failed" && (
								<span className="text-destructive">Failed to send.</span>
							)}
						</div>
						{providerMessageId && (
							<div className="text-xs text-muted-foreground">
								Provider message id:{" "}
								<code className="rounded bg-muted px-1">
									{providerMessageId}
								</code>
							</div>
						)}
						{confetti && (
							<Alert>
								<PartyPopper className="size-4" />
								<AlertTitle>You're live!</AlertTitle>
								<AlertDescription>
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
						</div>
					</CardContent>
				</Card>
			)}
		</div>
	);
};
