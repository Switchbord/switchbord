"use client";

import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@repo/design-system/components/ui/alert-dialog";
import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import { Input } from "@repo/design-system/components/ui/input";
import { Label } from "@repo/design-system/components/ui/label";
import { Switch } from "@repo/design-system/components/ui/switch";
import { Loader2Icon, RefreshCwIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
	type ChannelRegistrationActionName,
	type ChannelRegistrationActionRequest,
	type ChannelRegistrationBadge,
	type ChannelRegistrationError,
	type ChannelRegistrationStatus,
	deriveRegistrationBadge,
	isValidRegistrationPin,
	isValidVerificationCode,
	normalizeVerificationCode,
	otherRegistrationBlockers,
	parseRegistrationError,
	parseRegistrationStatus,
	REGISTRATION_ACTION_FALLBACK_ERROR,
	REGISTRATION_STATUS_FALLBACK_ERROR,
	type RegistrationBadgeTone,
	type RegistrationCodeMethod,
	type RegistrationMetaValue,
	registrationBadgeKey,
	registrationBadgeTone,
	registrationErrorKey,
	remainingRegistrationAttempts,
	retryAfterDisplay,
	sanitizePinInput,
} from "@/lib/channel-registration-view";

// BORD-1133: operator UI for taking a connected WhatsApp number from Meta's
// "Pending" to "Connected". Talks only to
// `GET|POST /api/settings/channels/{channelId}/registration`; every action is
// one request, never retried automatically, and all controls are disabled
// while any request is in flight.

type InFlight = "status" | ChannelRegistrationActionName | null;

type Notice =
	| "registered"
	| "alreadyRegistered"
	| "codeRequested"
	| "alreadyVerified"
	| "verified";

export interface ChannelRegistrationPanelProps {
	readonly channelId: string;
	/** Seeds the error block, e.g. a failed auto-register from the wizard save. */
	readonly initialError?: ChannelRegistrationError | null;
	readonly expectedTarget?: string;
	/** Called after every status read (`null` when the read failed). */
	readonly onStatusChange?: (status: ChannelRegistrationStatus | null) => void;
	readonly className?: string;
}

const BADGE_TONE_CLASSNAMES: Record<RegistrationBadgeTone, string> = {
	success:
		"bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800",
	warning:
		"bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/30 dark:text-amber-400 dark:border-amber-800",
	neutral: "text-muted-foreground",
};

const AUTH_ERRORS = new Set(["unauthenticated", "forbidden"]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const noticeForSuccess = (
	action: ChannelRegistrationActionName,
	body: Record<string, unknown>,
): Notice => {
	switch (action) {
		case "request_code":
			return body.alreadyVerified === true
				? "alreadyVerified"
				: "codeRequested";
		case "verify_code":
			return "verified";
		default:
			return body.alreadyRegistered === true
				? "alreadyRegistered"
				: "registered";
	}
};

const metaText = (value: RegistrationMetaValue | undefined): string | null =>
	typeof value === "string" && value.length > 0 ? value : null;

/** Registration state badge in the settings visual language (outline + tone). */
export const RegistrationBadge = ({
	badge,
	label,
	testId,
}: {
	readonly badge: ChannelRegistrationBadge;
	readonly label: string;
	readonly testId?: string;
}) => (
	<Badge
		variant="outline"
		className={BADGE_TONE_CLASSNAMES[registrationBadgeTone(badge)]}
		data-testid={testId}
	>
		{label}
	</Badge>
);

export const ChannelRegistrationPanel = ({
	channelId,
	initialError = null,
	expectedTarget,
	onStatusChange,
	className,
}: ChannelRegistrationPanelProps) => {
	const t = useTranslations("settings.channel.registration");
	const fieldId = useId();
	const pinInputId = `${fieldId}-pin`;
	const pinToggleId = `${fieldId}-pin-toggle`;
	const codeInputId = `${fieldId}-code`;

	const [status, setStatus] = useState<ChannelRegistrationStatus | null>(null);
	const targetTagRef = useRef<string | null>(null);
	const [statusError, setStatusError] =
		useState<ChannelRegistrationError | null>(null);
	const [loaded, setLoaded] = useState(false);
	const [inFlight, setInFlight] = useState<InFlight>(null);
	const [actionError, setActionError] =
		useState<ChannelRegistrationError | null>(initialError);
	const [notice, setNotice] = useState<Notice | null>(null);
	const [pinMismatch, setPinMismatch] = useState(
		initialError?.error === "pin_mismatch",
	);
	const [useExistingPin, setUseExistingPin] = useState(false);
	const [pin, setPin] = useState("");
	const [code, setCode] = useState("");
	const [codeMethod, setCodeMethod] = useState<RegistrationCodeMethod | null>(
		null,
	);
	const [confirmResetOpen, setConfirmResetOpen] = useState(false);

	// Synchronous guard: a second click before React re-renders must not send a
	// second request (protects Meta's 10-per-72 h register budget).
	const busyRef = useRef(false);
	// The callback is read through a ref so an inline parent arrow does not
	// re-trigger the mount fetch.
	const onStatusChangeRef = useRef(onStatusChange);
	useEffect(() => {
		onStatusChangeRef.current = onStatusChange;
	}, [onStatusChange]);

	const endpoint = `/api/settings/channels/${encodeURIComponent(channelId)}/registration`;

	const fetchStatus = useCallback(async () => {
		let nextTag: string | null = null;
		let next: ChannelRegistrationStatus | null = null;
		let error: ChannelRegistrationError | null = null;
		try {
			const response = await fetch(endpoint, { cache: "no-store" });
			const body: unknown = await response.json().catch(() => null);
			next = response.ok ? parseRegistrationStatus(body) : null;
			if (next) nextTag = response.headers.get("ETag");
			if (!next) {
				error = parseRegistrationError(
					body,
					REGISTRATION_STATUS_FALLBACK_ERROR,
				);
			}
		} catch {
			error = { error: REGISTRATION_STATUS_FALLBACK_ERROR };
		}
		const wrongSavedTarget =
			expectedTarget !== undefined && nextTag !== expectedTarget;
		if (wrongSavedTarget && next) {
			next = null;
			nextTag = null;
			error = { error: "channel_not_registrable" };
		}
		if (
			wrongSavedTarget ||
			(targetTagRef.current && nextTag !== targetTagRef.current)
		) {
			setActionError(null);
			setPinMismatch(false);
			setConfirmResetOpen(false);
			setPin("");
			setCode("");
			setUseExistingPin(false);
		}
		targetTagRef.current = nextTag;
		setStatus(next);
		setStatusError(error);
		setLoaded(true);
		onStatusChangeRef.current?.(next);
	}, [endpoint, expectedTarget]);

	const runExclusive = useCallback(
		async (kind: Exclude<InFlight, null>, task: () => Promise<void>) => {
			if (busyRef.current) return;
			busyRef.current = true;
			setInFlight(kind);
			try {
				await task();
			} finally {
				busyRef.current = false;
				setInFlight(null);
			}
		},
		[],
	);

	useEffect(() => {
		void runExclusive("status", fetchStatus);
	}, [fetchStatus, runExclusive]);

	const refresh = useCallback(() => {
		void runExclusive("status", fetchStatus);
	}, [fetchStatus, runExclusive]);

	const runAction = useCallback(
		(request: ChannelRegistrationActionRequest) =>
			runExclusive(request.action, async () => {
				const targetTag = targetTagRef.current;
				if (!targetTag) return;
				setNotice(null);
				setActionError(null);
				let ok = false;
				let body: unknown = null;
				try {
					const response = await fetch(endpoint, {
						method: "POST",
						headers: {
							"Content-Type": "application/json",
							"If-Match": targetTag,
						},
						body: JSON.stringify(request),
						cache: "no-store",
					});
					ok = response.ok;
					body = await response.json().catch(() => null);
				} catch {
					ok = false;
				}

				if (ok) {
					setNotice(
						noticeForSuccess(request.action, isRecord(body) ? body : {}),
					);
					if (
						request.action === "register" ||
						request.action === "reset_pin_and_register"
					) {
						setPinMismatch(false);
					}
					if (request.action === "verify_code") setCode("");
					await fetchStatus();
					return;
				}

				const error = parseRegistrationError(
					body,
					REGISTRATION_ACTION_FALLBACK_ERROR,
				);
				setActionError(error);
				if (error.error === "pin_mismatch") setPinMismatch(true);
				// One read-only status refresh so attempts and blockers stay accurate
				// after a failed attempt (no write, no retry of the action itself).
				if (!AUTH_ERRORS.has(error.error)) await fetchStatus();
			}),
		[endpoint, fetchStatus, runExclusive],
	);

	const handleRegister = useCallback(() => {
		const existingPin = useExistingPin ? pin : "";
		// Never leave the typed PIN in the DOM after submit.
		setPin("");
		if (useExistingPin && !isValidRegistrationPin(existingPin)) return;
		void runAction(
			existingPin
				? { action: "register", pin: existingPin }
				: { action: "register" },
		);
	}, [pin, runAction, useExistingPin]);

	const handleRequestCode = useCallback(
		(method: RegistrationCodeMethod) => {
			setCodeMethod(method);
			void runAction({ action: "request_code", codeMethod: method });
		},
		[runAction],
	);

	const handleVerify = useCallback(() => {
		const normalized = normalizeVerificationCode(code);
		if (!isValidVerificationCode(normalized)) return;
		void runAction({ action: "verify_code", code: normalized });
	}, [code, runAction]);

	const handleConfirmReset = useCallback(() => {
		setConfirmResetOpen(false);
		void runAction({ action: "reset_pin_and_register" });
	}, [runAction]);

	const busy = inFlight !== null;
	const badge = deriveRegistrationBadge(status);
	const remaining = remainingRegistrationAttempts(status?.attempts);
	const cap = status?.attempts?.localCap ?? null;
	const actionable =
		targetTagRef.current !== null &&
		status?.needsRegistration === true &&
		badge !== "coexistence";
	const canRegisterNow =
		actionable &&
		status?.canRegister === true &&
		(remaining === null || remaining > 0);
	const needsVerification =
		actionable &&
		((status?.blockers.includes("verification_required") ?? false) ||
			actionError?.error === "verification_required");
	const pinReady = !useExistingPin || isValidRegistrationPin(pin);
	const codeReady = isValidVerificationCode(code);
	const blockers = otherRegistrationBlockers(status);

	const metaFacts: ReadonlyArray<{ label: string; value: string | null }> =
		status
			? [
					{
						label: t("fields.metaStatus"),
						value: metaText(status.meta.status),
					},
					{
						label: t("fields.platformType"),
						value: metaText(status.meta.platformType),
					},
					{
						label: t("fields.codeVerification"),
						value: metaText(status.meta.codeVerificationStatus),
					},
					{
						label: t("fields.nameStatus"),
						value: metaText(status.meta.nameStatus),
					},
				]
			: [];

	const summary =
		badge === "connected"
			? t("summary.connected")
			: badge === "coexistence"
				? t("summary.coexistence")
				: badge === "needs_verification"
					? t("summary.needsVerification")
					: badge === "pending"
						? t("summary.pending")
						: null;

	const renderError = (error: ChannelRegistrationError) => {
		const retry = retryAfterDisplay(error.retryAfterSec);
		return (
			<div className="space-y-1 text-xs" role="alert">
				<p className="text-destructive break-words">
					{t(registrationErrorKey(error.error))}
				</p>
				{retry ? (
					<p className="text-muted-foreground">
						{retry.unit === "minutes"
							? t("errorMeta.retryAfterMinutes", { minutes: retry.value })
							: t("errorMeta.retryAfterHours", { hours: retry.value })}
					</p>
				) : null}
				{error.detail ? (
					<p className="text-muted-foreground break-words">
						{t("errorMeta.detail", { detail: error.detail })}
					</p>
				) : null}
				{error.metaCode !== undefined || error.fbtraceId ? (
					<p className="flex flex-wrap gap-x-3 gap-y-1 font-mono text-muted-foreground">
						{error.metaCode !== undefined ? (
							<span>
								{t("errorMeta.metaCode", { code: String(error.metaCode) })}
							</span>
						) : null}
						{error.fbtraceId ? (
							<span className="break-all">
								{t("errorMeta.fbtraceId", { id: error.fbtraceId })}
							</span>
						) : null}
					</p>
				) : null}
			</div>
		);
	};

	return (
		<section
			aria-label={t("title")}
			className={`space-y-3 ${className ?? ""}`.trim()}
			data-testid="channel-registration-panel"
		>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex flex-wrap items-center gap-2">
					<p className="text-sm font-medium">{t("title")}</p>
					{loaded ? (
						<RegistrationBadge
							badge={badge}
							label={t(registrationBadgeKey(badge))}
							testId="channel-registration-badge"
						/>
					) : (
						<span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
							<Loader2Icon className="size-3.5 animate-spin" />
							{t("loading")}
						</span>
					)}
				</div>
				<Button
					type="button"
					variant="outline"
					size="sm"
					onClick={refresh}
					disabled={busy}
					className="w-full sm:w-auto"
				>
					{inFlight === "status" ? (
						<Loader2Icon className="size-3.5 animate-spin" />
					) : (
						<RefreshCwIcon className="size-3.5" />
					)}
					{t("actions.refresh")}
				</Button>
			</div>

			{statusError ? renderError(statusError) : null}

			{status ? (
				<div className="space-y-3">
					<div className="grid gap-3 text-xs sm:grid-cols-2 xl:grid-cols-4">
						{metaFacts.map((fact) => (
							<div className="space-y-1" key={fact.label}>
								<p className="text-muted-foreground">{fact.label}</p>
								<code className="font-mono break-all">
									{fact.value ?? t("fields.unknown")}
								</code>
							</div>
						))}
					</div>
					{summary ? (
						<p className="text-xs text-muted-foreground">{summary}</p>
					) : null}
					{actionable && blockers.length > 0 ? (
						<div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
							<p className="font-medium">{t("blockersTitle")}</p>
							<ul className="mt-1 list-disc space-y-1 pl-4">
								{blockers.map((blocker) => (
									<li key={blocker}>{t(registrationErrorKey(blocker))}</li>
								))}
							</ul>
						</div>
					) : null}
					{actionable && remaining !== null && cap !== null ? (
						<p
							className={`text-xs ${
								remaining > 0
									? "text-muted-foreground"
									: "text-amber-700 dark:text-amber-400"
							}`}
							data-testid="channel-registration-attempts"
						>
							{remaining > 0
								? t("attempts.remaining", { remaining, cap })
								: t("attempts.exhausted", { cap })}
						</p>
					) : null}
				</div>
			) : null}

			{actionable && needsVerification ? (
				<div className="space-y-2 rounded-lg border border-border/70 p-3">
					<div className="flex flex-col gap-2 sm:flex-row">
						<Button
							type="button"
							variant="outline"
							size="sm"
							disabled={busy}
							onClick={() => handleRequestCode("SMS")}
							className="w-full sm:w-auto"
						>
							{inFlight === "request_code" && codeMethod === "SMS" ? (
								<Loader2Icon className="size-3.5 animate-spin" />
							) : null}
							{t("actions.sendCodeSms")}
						</Button>
						<Button
							type="button"
							variant="outline"
							size="sm"
							disabled={busy}
							onClick={() => handleRequestCode("VOICE")}
							className="w-full sm:w-auto"
						>
							{inFlight === "request_code" && codeMethod === "VOICE" ? (
								<Loader2Icon className="size-3.5 animate-spin" />
							) : null}
							{t("actions.sendCodeVoice")}
						</Button>
					</div>
					<div className="space-y-2">
						<Label htmlFor={codeInputId}>{t("code.label")}</Label>
						<div className="flex flex-col gap-2 sm:flex-row">
							<Input
								id={codeInputId}
								value={code}
								onChange={(event) => setCode(event.target.value)}
								inputMode="numeric"
								autoComplete="one-time-code"
								maxLength={12}
								disabled={busy}
								className="sm:max-w-48"
							/>
							<Button
								type="button"
								size="sm"
								disabled={busy || !codeReady}
								onClick={handleVerify}
								className="w-full sm:w-auto"
							>
								{inFlight === "verify_code" ? (
									<Loader2Icon className="size-3.5 animate-spin" />
								) : null}
								{t("actions.verify")}
							</Button>
						</div>
						<p className="text-xs text-muted-foreground">{t("code.help")}</p>
					</div>
				</div>
			) : null}

			{actionable ? (
				<div className="space-y-3">
					<div className="flex items-center justify-between gap-3 rounded-lg border border-border/70 p-3">
						<div className="space-y-1">
							<Label htmlFor={pinToggleId}>{t("pin.toggle")}</Label>
							<p className="text-xs text-muted-foreground">{t("pin.help")}</p>
						</div>
						<Switch
							id={pinToggleId}
							checked={useExistingPin}
							onCheckedChange={(value) => {
								setUseExistingPin(value);
								setPin("");
							}}
							disabled={busy}
						/>
					</div>
					{useExistingPin ? (
						<div className="space-y-2">
							<Label htmlFor={pinInputId}>{t("pin.label")}</Label>
							<Input
								id={pinInputId}
								type="password"
								value={pin}
								onChange={(event) =>
									setPin(sanitizePinInput(event.target.value))
								}
								inputMode="numeric"
								autoComplete="off"
								maxLength={6}
								disabled={busy}
								className="sm:max-w-48"
							/>
							{pin.length > 0 && !isValidRegistrationPin(pin) ? (
								<p className="text-xs text-muted-foreground">
									{t("pin.invalid")}
								</p>
							) : null}
						</div>
					) : null}
					<div className="flex flex-col gap-2 sm:flex-row">
						<Button
							type="button"
							size="sm"
							disabled={busy || !canRegisterNow || !pinReady}
							onClick={handleRegister}
							className="w-full sm:w-auto"
						>
							{inFlight === "register" ? (
								<Loader2Icon className="size-3.5 animate-spin" />
							) : null}
							{t("actions.register")}
						</Button>
						{pinMismatch ? (
							<Button
								type="button"
								variant="outline"
								size="sm"
								disabled={busy || !canRegisterNow}
								onClick={() => setConfirmResetOpen(true)}
								className="w-full sm:w-auto"
							>
								{inFlight === "reset_pin_and_register" ? (
									<Loader2Icon className="size-3.5 animate-spin" />
								) : null}
								{t("actions.resetPinAndRegister")}
							</Button>
						) : null}
					</div>
					<p className="text-xs text-muted-foreground">
						{pinMismatch ? t("reset.hint") : t("register.help")}
					</p>
				</div>
			) : null}

			{notice ? (
				<p
					className="text-xs text-emerald-600 dark:text-emerald-400"
					role="status"
				>
					{notice === "registered"
						? t("notices.registered")
						: notice === "alreadyRegistered"
							? t("notices.alreadyRegistered")
							: notice === "codeRequested"
								? t("notices.codeRequested")
								: notice === "alreadyVerified"
									? t("notices.alreadyVerified")
									: t("notices.verified")}
				</p>
			) : null}

			{actionError ? renderError(actionError) : null}

			<AlertDialog onOpenChange={setConfirmResetOpen} open={confirmResetOpen}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{t("resetDialog.title")}</AlertDialogTitle>
						<AlertDialogDescription>
							{t("resetDialog.description")}
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel disabled={busy}>
							{t("resetDialog.cancel")}
						</AlertDialogCancel>
						<AlertDialogAction disabled={busy} onClick={handleConfirmReset}>
							{t("resetDialog.confirm")}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</section>
	);
};
