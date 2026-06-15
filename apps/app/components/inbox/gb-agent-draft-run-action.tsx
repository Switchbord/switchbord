import { Button } from "@repo/design-system/components/ui/button";
import type { Message } from "@repo/domain";
import { SparklesIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState } from "react";

export const getLatestInboundMessageId = (
	messages: readonly Message[],
): string | null => {
	let latest: Message | null = null;
	let latestTime = Number.NEGATIVE_INFINITY;
	for (const message of messages) {
		if (message.direction !== "inbound") continue;
		const timestamp = new Date(message.createdAt).getTime();
		const normalizedTime = Number.isNaN(timestamp) ? 0 : timestamp;
		if (!latest || normalizedTime >= latestTime) {
			latest = message;
			latestTime = normalizedTime;
		}
	}
	return latest?.id ?? null;
};

// BORD-738: client-side ceiling for how long we show the in-flight "thinking"
// state before surfacing a timeout. A terminal completion/failure broadcast
// (CONNECTOR_DRAFT_RUN_COMPLETED / _FAILED) normally retires the in-flight
// state well before this fires; the timer is the no-broadcast safety net so
// the operator NEVER sees an indefinite queued spinner.
export const DRAFT_RUN_TIMEOUT_MS = 60_000;

type RequestStatus =
	| "idle"
	| "queueing"
	| "thinking"
	| "timeout"
	| "failed"
	| "error";

/**
 * BORD-738: terminal-state outcome signal pushed down from the inbox-workspace
 * broadcast subscription. The parent owns a single workspace subscription and
 * forwards the latest connector draft run outcome here; `seq` is a monotonic
 * counter so we react to repeat outcomes (e.g. retry then complete).
 */
export type ConnectorDraftRunOutcomeSignal = {
	readonly seq: number;
	readonly conversationId: string;
	readonly status: "completed" | "failed";
	readonly runId?: string;
	readonly reason?: string;
};

export const GbAgentDraftRunAction = ({
	conversationId,
	messages,
	pendingDraftCount = 0,
	onQueued,
	outcomeSignal,
}: {
	readonly conversationId: string;
	readonly messages: readonly Message[];
	readonly pendingDraftCount?: number;
	readonly onQueued?: (jobId: string | null) => void;
	readonly outcomeSignal?: ConnectorDraftRunOutcomeSignal | null;
}) => {
	const t = useTranslations("inbox.workspace.drafts");
	const [status, setStatus] = useState<RequestStatus>("idle");
	const [staleContext, setStaleContext] = useState(false);
	const [accessAllowed, setAccessAllowed] = useState<boolean | null>(null);
	// Inbound message id captured at queue time, used to detect mid-flight
	// context drift without dropping the in-flight signal.
	const inFlightInboundIdRef = useRef<string | null>(null);
	const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	// Track the last outcome seq we already handled so a stable signal (same
	// seq across re-renders) does not repeatedly stomp the local state.
	const handledOutcomeSeqRef = useRef<number>(-1);
	const latestInboundMessageId = useMemo(
		() => getLatestInboundMessageId(messages),
		[messages],
	);

	const clearTimer = () => {
		if (timeoutRef.current !== null) {
			clearTimeout(timeoutRef.current);
			timeoutRef.current = null;
		}
	};

	useEffect(() => {
		let cancelled = false;
		setAccessAllowed(null);
		void fetch("/api/inbox/gb-agent/access")
			.then(async (response) => {
				if (!response.ok) return false;
				const body = (await response.json().catch(() => ({}))) as {
					readonly modes?: {
						readonly draft_reply?: { readonly allowed?: boolean };
					};
				};
				return body.modes?.draft_reply?.allowed === true;
			})
			.then((allowed) => {
				if (!cancelled) setAccessAllowed(allowed);
			})
			.catch(() => {
				if (!cancelled) setAccessAllowed(false);
			});
		return () => {
			cancelled = true;
		};
	}, [conversationId]);

	// Reset everything when the operator switches conversations.
	useEffect(() => {
		setStatus("idle");
		setStaleContext(false);
		inFlightInboundIdRef.current = null;
		handledOutcomeSeqRef.current = -1;
		clearTimer();
	}, [conversationId]);

	// A pending draft landing is the authoritative "ready" signal (rendered by the
	// pending-draft banner). When it appears, retire the in-flight state.
	useEffect(() => {
		if (pendingDraftCount > 0) {
			setStatus("idle");
			setStaleContext(false);
			inFlightInboundIdRef.current = null;
			clearTimer();
		}
	}, [pendingDraftCount]);

	// BORD-738: a terminal completion/failure broadcast for THIS conversation
	// retires the in-flight state immediately — no waiting on the 60s timer.
	// Completion falls back to "idle" (the pending-draft banner takes over for
	// a created draft); failure surfaces an explicit, retryable failed state.
	useEffect(() => {
		if (!outcomeSignal) return;
		if (outcomeSignal.seq === handledOutcomeSeqRef.current) return;
		if (outcomeSignal.conversationId !== conversationId) return;
		handledOutcomeSeqRef.current = outcomeSignal.seq;
		clearTimer();
		inFlightInboundIdRef.current = null;
		setStaleContext(false);
		setStatus(outcomeSignal.status === "completed" ? "idle" : "failed");
	}, [outcomeSignal, conversationId]);

	// While a run is in flight, a newer inbound message means the draft may answer
	// stale context. Warn, but keep the run — the operator decides whether to re-run.
	useEffect(() => {
		if (status !== "thinking") return;
		if (
			inFlightInboundIdRef.current !== null &&
			latestInboundMessageId !== inFlightInboundIdRef.current
		) {
			setStaleContext(true);
		}
	}, [latestInboundMessageId, status]);

	useEffect(() => () => clearTimer(), []);

	if (accessAllowed !== true) return null;

	const inFlight = status === "queueing" || status === "thinking";
	const disabled = inFlight || !latestInboundMessageId || pendingDraftCount > 0;

	const label =
		pendingDraftCount > 0
			? t("gbAgentDraftPending")
			: latestInboundMessageId
				? status === "queueing"
					? t("gbAgentDraftQueueing")
					: t("gbAgentDraftAction")
				: t("gbAgentDraftNoInbound");

	const requestDraft = async () => {
		if (!latestInboundMessageId || disabled) return;
		setStatus("queueing");
		setStaleContext(false);
		clearTimer();
		try {
			const response = await fetch(
				`/api/inbox/conversations/${encodeURIComponent(conversationId)}/connector-drafts/gb-agent`,
				{
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						inboundMessageId: latestInboundMessageId,
						mode: "draft_reply",
					}),
				},
			);
			const body = (await response.json().catch(() => ({}))) as {
				readonly error?: string;
				readonly jobId?: string;
			};
			const enterThinking = () => {
				inFlightInboundIdRef.current = latestInboundMessageId;
				setStatus("thinking");
				clearTimer();
				timeoutRef.current = setTimeout(() => {
					setStatus("timeout");
					inFlightInboundIdRef.current = null;
					timeoutRef.current = null;
				}, DRAFT_RUN_TIMEOUT_MS);
			};
			if (response.ok) {
				enterThinking();
				onQueued?.(body.jobId ?? null);
				return;
			}
			if (
				response.status === 409 &&
				body.error === "connector_draft_run_already_queued"
			) {
				// A run is already in flight for this conversation; the dedupe key
				// rejected our enqueue as a SOFT already-queued. This is exactly the
				// non-duplicate retry path: reflect it as thinking so the operator
				// sees the same in-flight affordance without a second job.
				enterThinking();
				onQueued?.(null);
				return;
			}
			setStatus("error");
		} catch {
			setStatus("error");
		}
	};

	// BORD-738: retry re-enqueues through the same endpoint, which is guarded by
	// the connector dedupe key — a still-queued run returns a soft 409 that we
	// fold back into the in-flight "thinking" affordance, so retry can never
	// create a duplicate enqueue.
	const showRetry =
		status === "timeout" || status === "failed" || status === "error";

	return (
		<div className="flex items-center gap-2">
			<Button
				aria-label={label}
				className="gap-1.5 border-violet-500/30 bg-violet-600 text-white hover:bg-violet-700 disabled:bg-violet-600 disabled:text-white dark:border-violet-400/40"
				disabled={disabled}
				onClick={() => void requestDraft()}
				size="sm"
				type="button"
			>
				<SparklesIcon className="size-3.5" />
				{label}
			</Button>
			{status === "queueing" ? (
				<span className="text-xs text-muted-foreground">
					{t("gbAgentDraftAcknowledged")}
				</span>
			) : null}
			{status === "thinking" ? (
				<span className="text-xs text-muted-foreground">
					{t("gbAgentDraftThinking")}
				</span>
			) : null}
			{staleContext ? (
				<span className="text-xs text-amber-600 dark:text-amber-400">
					{t("gbAgentDraftStaleContext")}
				</span>
			) : null}
			{status === "timeout" ? (
				<span className="text-xs text-amber-600 dark:text-amber-400">
					{t("gbAgentDraftTimeout")}
				</span>
			) : null}
			{status === "failed" ? (
				<span className="text-xs text-destructive">
					{t("gbAgentDraftFailed")}
				</span>
			) : null}
			{status === "error" ? (
				<span className="text-xs text-destructive">
					{t("gbAgentDraftQueueFailed")}
				</span>
			) : null}
			{showRetry ? (
				<Button
					aria-label={t("gbAgentDraftRetry")}
					className="h-auto px-2 py-1 text-xs"
					disabled={!latestInboundMessageId || pendingDraftCount > 0}
					onClick={() => void requestDraft()}
					size="sm"
					type="button"
					variant="outline"
				>
					{t("gbAgentDraftRetry")}
				</Button>
			) : null}
		</div>
	);
};
