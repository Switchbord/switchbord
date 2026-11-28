"use client";

import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import {
	CheckCircle2Icon,
	Loader2Icon,
	RefreshCwIcon,
	TriangleAlertIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import type { CredentialCheckState } from "@/lib/meta-credential-check";

// Live check of the saved Meta token (GET …/credential-check, zero writes):
// does Meta accept it, which app issued it, can it read the WABA.

export type CredentialCheckResult =
	| { readonly kind: "idle" }
	| {
			readonly kind: "loading";
			readonly previous: CredentialCheckState | null;
	  }
	| { readonly kind: "ready"; readonly state: CredentialCheckState }
	| { readonly kind: "error"; readonly code: string };

const KNOWN_ERRORS = new Set([
	"channel_not_found",
	"channel_not_whatsapp",
	"missing_access_token",
]);

const isCredentialCheckState = (
	body: unknown,
): body is CredentialCheckState => {
	if (!body || typeof body !== "object") return false;
	const value = body as Record<string, unknown>;
	const triState = (item: unknown) =>
		item === true || item === false || item === null;
	return (
		triState(value.tokenValid) &&
		triState(value.wabaVisible) &&
		Array.isArray(value.numbers) &&
		Array.isArray(value.errors)
	);
};

/**
 * The check's state for one channel. `identityKey` (channel + phone + WABA
 * ids) resets it: a result is never shown for ids other than the ones it was
 * read for. `autoRun` runs it on mount and on every identity change.
 */
export const useCredentialCheck = (
	channelId: string | null,
	autoRun: boolean,
	identityKey: string,
) => {
	const [result, setResult] = useState<CredentialCheckResult>({
		kind: "idle",
	});
	// Only the latest request may set state (channel switch, double click).
	const requestRef = useRef(0);

	const run = useCallback(async () => {
		if (!channelId) return;
		const request = ++requestRef.current;
		setResult((current) => ({
			kind: "loading",
			previous:
				current.kind === "ready"
					? current.state
					: current.kind === "loading"
						? current.previous
						: null,
		}));
		try {
			const res = await fetch(
				`/api/settings/channels/${encodeURIComponent(channelId)}/credential-check`,
				{ cache: "no-store" },
			);
			const body = (await res.json().catch(() => ({}))) as unknown;
			if (request !== requestRef.current) return;
			if (!res.ok) {
				const code =
					body && typeof (body as { error?: unknown }).error === "string"
						? (body as { error: string }).error
						: `http_${res.status}`;
				setResult({ kind: "error", code });
				return;
			}
			if (!isCredentialCheckState(body)) {
				setResult({ kind: "error", code: "invalid_response" });
				return;
			}
			setResult({ kind: "ready", state: body });
		} catch {
			if (request !== requestRef.current) return;
			setResult({ kind: "error", code: "request_failed" });
		}
	}, [channelId]);

	// identityKey is the reset trigger (new phone or WABA id).
	useEffect(() => {
		requestRef.current += 1;
		setResult({ kind: "idle" });
		if (autoRun && channelId) void run();
	}, [autoRun, channelId, run, identityKey]);

	return { result, run };
};

/** The last complete check (kept while a re-check is loading). */
export const credentialCheckState = (
	result: CredentialCheckResult,
): CredentialCheckState | null =>
	result.kind === "ready"
		? result.state
		: result.kind === "loading"
			? result.previous
			: null;

const okBadge = (label: string) => (
	<Badge
		variant="outline"
		className="gap-1 bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800"
	>
		<CheckCircle2Icon className="size-3" />
		{label}
	</Badge>
);

const failBadge = (label: string) => (
	<Badge
		variant="outline"
		className="gap-1 bg-red-50 text-red-700 border-red-200 dark:bg-red-950/30 dark:text-red-400 dark:border-red-800"
	>
		<TriangleAlertIcon className="size-3" />
		{label}
	</Badge>
);

const Row = ({
	label,
	children,
}: {
	readonly label: string;
	readonly children: ReactNode;
}) => (
	<div className="flex flex-wrap items-center gap-2">
		<dt className="text-muted-foreground">{label}</dt>
		<dd className="flex min-w-0 flex-wrap items-center gap-1.5">{children}</dd>
	</div>
);

export const CredentialCheckPanel = ({
	result,
	onRun,
	canRun,
}: {
	readonly result: CredentialCheckResult;
	readonly onRun: () => void;
	readonly canRun: boolean;
}) => {
	const t = useTranslations("settings.channel.credentialCheck");
	const loading = result.kind === "loading";
	const state = credentialCheckState(result);
	const unknown = (
		<Badge variant="outline" className="text-muted-foreground">
			{t("unknown")}
		</Badge>
	);

	return (
		<div
			className="rounded-lg border border-border/70 p-3 space-y-3 text-sm"
			data-testid="credential-check-panel"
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
					disabled={loading || !canRun}
					onClick={onRun}
					className="gap-1.5"
				>
					{loading ? (
						<Loader2Icon className="size-3.5 animate-spin" />
					) : (
						<RefreshCwIcon className="size-3.5" />
					)}
					{loading ? t("checking") : t("run")}
				</Button>
			</div>

			{result.kind === "error" ? (
				<p className="text-xs text-destructive" role="alert">
					{KNOWN_ERRORS.has(result.code)
						? t(`errors.${result.code}` as "errors.missing_access_token")
						: t("errors.generic", { errorCode: result.code })}
				</p>
			) : null}

			{result.kind === "idle" ? (
				<p className="text-xs text-muted-foreground">{t("idle")}</p>
			) : null}

			{state ? (
				<>
					<dl className="space-y-1.5" aria-busy={loading}>
						<Row label={t("tokenLabel")}>
							{state.tokenValid === true
								? okBadge(t("tokenValid"))
								: state.tokenValid === false
									? failBadge(t("tokenInvalid"))
									: unknown}
						</Row>
						<Row label={t("appLabel")}>
							{state.app ? (
								<>
									<span className="font-medium break-words">
										{state.app.name ?? t("unnamedApp")}
									</span>
									<code className="rounded bg-muted px-1 py-0.5 font-mono text-xs break-all">
										{state.app.id}
									</code>
								</>
							) : (
								unknown
							)}
						</Row>
						<Row label={t("wabaLabel")}>
							{!state.wabaId ? (
								<span className="text-muted-foreground">{t("noWaba")}</span>
							) : state.wabaVisible === true ? (
								okBadge(
									state.waba?.name
										? t("wabaVisibleNamed", { name: state.waba.name })
										: t("wabaVisible"),
								)
							) : state.wabaVisible === false ? (
								failBadge(t("wabaNotVisible"))
							) : (
								unknown
							)}
						</Row>
					</dl>
					{state.tokenValid === false ? (
						<p className="text-xs text-destructive" role="alert">
							{t("tokenInvalidHint")}
						</p>
					) : null}
					{state.wabaVisible === false ? (
						<p className="text-xs text-amber-700 dark:text-amber-400">
							{t("wabaNotVisibleHint")}
						</p>
					) : null}
					{state.errors.length > 0 ? (
						<ul className="space-y-0.5 text-xs text-muted-foreground">
							{state.errors.map((item) => (
								<li key={item.step}>
									{t(`steps.${item.step}`)}: {item.message ?? item.code ?? "—"}
								</li>
							))}
						</ul>
					) : null}
				</>
			) : null}
		</div>
	);
};
