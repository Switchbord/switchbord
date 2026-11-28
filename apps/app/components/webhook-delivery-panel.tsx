"use client";

import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import {
	CheckCircle2Icon,
	CopyIcon,
	Loader2Icon,
	RefreshCwIcon,
	TriangleAlertIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";
import type { WebhookSubscriptionState } from "@/lib/meta-webhook-subscription";

// Meta-side webhook delivery checks for one channel: WABA subscribed to the
// token's app, and the callback URL Meta actually uses for the number. Both
// silently blocked inbound for a tenant (2026-11-27) while this page said
// "Connected". Reads are zero-write; Subscribe is one idempotent Meta write.

const KNOWN_ERRORS = new Set([
	"channel_not_found",
	"channel_missing_waba",
	"missing_access_token",
	"meta_subscribe_failed",
	"subscription_state_unknown",
]);

export const WebhookDeliveryPanel = ({
	channelId,
	onStateChange,
}: {
	readonly channelId: string;
	/**
	 * Called after every read: the route's state, or null when the read
	 * failed. Lets the page badge and the welcome wizard use the real check.
	 */
	readonly onStateChange?: (state: WebhookSubscriptionState | null) => void;
}) => {
	const t = useTranslations("settings.channel.webhookDelivery");
	const [state, setState] = useState<WebhookSubscriptionState | null>(null);
	const [loading, setLoading] = useState(false);
	const [subscribing, setSubscribing] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [copied, setCopied] = useState(false);
	// Read through a ref so an inline parent callback does not re-run the read.
	const onStateChangeRef = useRef(onStateChange);
	useEffect(() => {
		onStateChangeRef.current = onStateChange;
	}, [onStateChange]);

	const describeError = useCallback(
		(code: string, meta?: { message?: string; code?: number }) =>
			KNOWN_ERRORS.has(code)
				? t(`errors.${code}` as "errors.channel_not_found", {
						detail: meta?.message ?? String(meta?.code ?? ""),
					})
				: t("errors.generic", { errorCode: code }),
		[t],
	);

	const call = useCallback(
		async (method: "GET" | "POST") => {
			const res = await fetch(
				`/api/settings/channels/${encodeURIComponent(channelId)}/webhook-subscription`,
				{ method, cache: "no-store" },
			);
			const body = (await res.json().catch(() => ({}))) as Partial<
				WebhookSubscriptionState & {
					error: string;
					meta: { message?: string; code?: number };
				}
			>;
			if (!res.ok) {
				setError(describeError(body.error ?? `http_${res.status}`, body.meta));
				// A refused POST leaves the last read state in place.
				if (method === "GET") onStateChangeRef.current?.(null);
				return;
			}
			// Never render a body that is not the route's state (proxy, HTML,
			// partial JSON): show it as an error instead of crashing the page.
			if (
				typeof body.expectedCallbackUrl !== "string" ||
				!Array.isArray(body.errors) ||
				!Array.isArray(body.subscribedApps)
			) {
				setError(describeError("invalid_response"));
				onStateChangeRef.current?.(null);
				return;
			}
			setError(null);
			setState(body as WebhookSubscriptionState);
			onStateChangeRef.current?.(body as WebhookSubscriptionState);
		},
		[channelId, describeError],
	);

	const refresh = useCallback(async () => {
		setLoading(true);
		try {
			await call("GET");
		} catch (e) {
			setError(
				describeError(e instanceof Error ? e.message : "request_failed"),
			);
			onStateChangeRef.current?.(null);
		} finally {
			setLoading(false);
		}
	}, [call, describeError]);

	const subscribe = useCallback(async () => {
		setSubscribing(true);
		try {
			await call("POST");
		} catch (e) {
			setError(
				describeError(e instanceof Error ? e.message : "request_failed"),
			);
		} finally {
			setSubscribing(false);
		}
	}, [call, describeError]);

	useEffect(() => {
		void refresh();
	}, [refresh]);

	const copyExpected = useCallback(async () => {
		if (!state?.expectedCallbackUrl) return;
		try {
			await navigator.clipboard.writeText(state.expectedCallbackUrl);
			setCopied(true);
			setTimeout(() => setCopied(false), 1500);
		} catch {
			// Clipboard unavailable (permissions, insecure context): the URL stays
			// visible for manual copy.
		}
	}, [state?.expectedCallbackUrl]);

	const okBadge = (label: string) => (
		<Badge
			variant="outline"
			className="gap-1 bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800"
		>
			<CheckCircle2Icon className="size-3" />
			{label}
		</Badge>
	);
	const warnBadge = (label: string) => (
		<Badge
			variant="outline"
			className="gap-1 bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/30 dark:text-amber-400 dark:border-amber-800"
		>
			<TriangleAlertIcon className="size-3" />
			{label}
		</Badge>
	);
	const unknownBadge = () => (
		<Badge variant="outline" className="text-muted-foreground">
			{t("unknown")}
		</Badge>
	);

	const effectiveCallback =
		state?.callback?.phoneNumber ??
		state?.callback?.whatsappBusinessAccount ??
		state?.callback?.application ??
		null;

	return (
		<div
			className="rounded-lg border border-border/70 p-3 space-y-3 text-sm"
			data-testid="webhook-delivery-panel"
		>
			<div className="flex flex-wrap items-start justify-between gap-2">
				<div className="space-y-0.5">
					<h3 className="text-sm font-medium">{t("title")}</h3>
					<p className="text-xs text-muted-foreground">{t("description")}</p>
				</div>
				<Button
					type="button"
					size="sm"
					variant="outline"
					disabled={loading || subscribing}
					onClick={() => void refresh()}
					className="gap-1.5"
				>
					{loading ? (
						<Loader2Icon className="size-3.5 animate-spin" />
					) : (
						<RefreshCwIcon className="size-3.5" />
					)}
					{loading ? t("checking") : t("refresh")}
				</Button>
			</div>

			{error ? (
				<p className="text-xs text-destructive" role="alert">
					{error}
				</p>
			) : null}

			{/* 1. WABA subscribed to the token's app */}
			<div className="space-y-1.5">
				<div className="flex flex-wrap items-center gap-2">
					<span className="text-muted-foreground">
						{t("subscriptionLabel")}
					</span>
					{!state
						? null
						: state.subscribed === true
							? okBadge(
									state.tokenApp?.name
										? t("subscribedTo", { app: state.tokenApp.name })
										: t("subscribed"),
								)
							: state.subscribed === false
								? warnBadge(t("notSubscribed"))
								: unknownBadge()}
				</div>
				{state && state.subscribed === false ? (
					<div className="flex flex-col gap-1.5">
						<p className="text-xs text-muted-foreground">
							{t("notSubscribedHint")}
						</p>
						<Button
							type="button"
							size="sm"
							disabled={subscribing || loading}
							onClick={() => void subscribe()}
							className="w-fit gap-1.5"
						>
							{subscribing ? (
								<Loader2Icon className="size-3.5 animate-spin" />
							) : null}
							{subscribing ? t("subscribing") : t("subscribe")}
						</Button>
					</div>
				) : null}
			</div>

			{/* 2. Callback URL Meta uses for this number */}
			<div className="space-y-1.5">
				<div className="flex flex-wrap items-center gap-2">
					<span className="text-muted-foreground">{t("callbackLabel")}</span>
					{!state
						? null
						: state.callbackMatches === true
							? okBadge(t("callbackMatches"))
							: state.callbackMatches === false
								? warnBadge(
										effectiveCallback
											? t("callbackMismatch")
											: t("callbackMissing"),
									)
								: state.callbackStatus === "other_workspace_hint"
									? warnBadge(t("callbackOtherWorkspace"))
									: unknownBadge()}
				</div>
				{effectiveCallback && state && state.callbackMatches !== true ? (
					<p className="text-xs text-muted-foreground">
						{t("callbackCurrent")}{" "}
						<code className="rounded bg-muted px-1 py-0.5 font-mono break-all">
							{effectiveCallback}
						</code>
					</p>
				) : null}
				{state?.callbackStatus === "no_workspace_hint" ? (
					// Delivery works (verify by token, routing by phone / WABA); the
					// `?w=` hint only lets Switchbord find the workspace faster.
					<p
						className="text-xs text-muted-foreground"
						data-testid="callback-workspace-hint"
					>
						{t("callbackNoWorkspaceHint")}{" "}
						<code className="rounded bg-muted px-1 py-0.5 font-mono break-all">
							{state.expectedCallbackUrl}
						</code>
					</p>
				) : null}
				{state && state.callbackMatches !== true ? (
					<div className="rounded-md bg-muted/40 p-2.5 space-y-1.5 text-xs">
						<p className="font-medium">{t("setupTitle")}</p>
						<ol className="list-decimal pl-5 space-y-1">
							<li>{t("setupStepOpen")}</li>
							<li className="space-y-1">
								<span>{t("setupStepUrl")}</span>
								<span className="flex flex-wrap items-center gap-1.5">
									<code className="rounded bg-muted px-1 py-0.5 font-mono break-all">
										{state.expectedCallbackUrl}
									</code>
									<Button
										type="button"
										size="sm"
										variant="ghost"
										className="h-6 gap-1 px-1.5 text-xs"
										onClick={() => void copyExpected()}
									>
										<CopyIcon className="size-3" />
										{copied ? t("copied") : t("copy")}
									</Button>
								</span>
							</li>
							<li>{t("setupStepVerifyToken")}</li>
							<li>{t("setupStepFields")}</li>
							<li>{t("setupStepLive")}</li>
						</ol>
					</div>
				) : null}
			</div>

			{state && state.errors.length > 0 ? (
				<ul className="space-y-0.5 text-xs text-muted-foreground">
					{state.errors.map((item) => (
						<li key={item.step}>
							{t(`steps.${item.step}`)}: {item.message ?? item.code ?? "—"}
						</li>
					))}
				</ul>
			) : null}
		</div>
	);
};
