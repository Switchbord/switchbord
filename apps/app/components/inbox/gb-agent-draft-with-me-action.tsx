"use client";
import { Button } from "@repo/design-system/components/ui/button";
import { cn } from "@repo/design-system/lib/utils";
import type { Message } from "@repo/domain";
import {
	ChevronDownIcon,
	ChevronRightIcon,
	SparklesIcon,
	XIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import {
	type Ref,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { useGbAgentDraftStream } from "@/hooks/use-gb-agent-draft-stream";
import { useGbAgentDraftRunsStore } from "@/stores/gb-agent-draft-runs-store";
import { getLatestInboundMessageId } from "./gb-agent-draft-run-action";

const MAX_OPERATOR_GUIDANCE_LENGTH = 2000;
// SECURITY/STABILITY: the previous pattern `(?:[a-z0-9]+[_-]?)*token` was a
// classic nested-quantifier ReDoS — the OPTIONAL `[_-]?` made iteration
// boundaries ambiguous, so any lowercase/digit run of ~28+ chars that does
// not end in "token" (long words, URL slugs, booking codes) triggered
// EXPONENTIAL backtracking: measured 2.6s at 28 chars, 10s at 30 chars,
// minutes beyond — a hard main-thread pin the moment the operator clicked
// Draft-with-me with such text in the composer. The fixed pattern requires
// the delimiter per iteration (`(?:[a-z0-9]+[_-])*`) and hoists the final
// undelimited run into a single `[a-z0-9]*`, which makes iteration
// boundaries deterministic (linear-time). Semantics preserved: "token",
// "api_token", "my-access-token", "apitoken" all still match.
const OPERATOR_GUIDANCE_TOKEN_LABEL = `(?:[a-z0-9]+[_-])*[a-z0-9]*token(?![a-z0-9_])`;
const OPERATOR_GUIDANCE_PREFIXED_KEY_LABEL = String.raw`(?:[a-z0-9]+[_-]+)*(?:api\s*[_-]?\s*(?:key|secret)|api[_-]?(?:key|secret)|client\s*[_-]?\s*secret|client[_-]?secret|secret[_-]?(?:key|access[_-]?key)|access[_-]?key(?:[_-]?id)?|private[_-]?key|consumer[_-]?(?:key|secret)|signing[_-]?secret)(?![a-z0-9_])`;
const OPERATOR_GUIDANCE_EXPLICIT_LABEL = `(?:authorization|auth|secret|password|passwd|session)(?![a-z0-9_])`;
const OPERATOR_GUIDANCE_HEADER_LABEL = `(?:authorization|auth|auth[_-]?header|header)(?![a-z0-9_])`;
const OPERATOR_GUIDANCE_CREDENTIAL_LABEL = `(?:${OPERATOR_GUIDANCE_TOKEN_LABEL}|${OPERATOR_GUIDANCE_PREFIXED_KEY_LABEL}|${OPERATOR_GUIDANCE_EXPLICIT_LABEL})`;
const OPERATOR_GUIDANCE_QUOTED_VALUE = String.raw`(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')`;
const OPERATOR_GUIDANCE_OPAQUE_VALUE = String.raw`(?:${OPERATOR_GUIDANCE_QUOTED_VALUE}|[^\s,'";}]+)`;
const OPERATOR_GUIDANCE_HEADER_VALUE = String.raw`(?:${OPERATOR_GUIDANCE_QUOTED_VALUE}|[^\s,;'"}\]\)]+)`;
const OPERATOR_GUIDANCE_JSON_AUTH_HEADER_RE = new RegExp(
	String.raw`(['"])${OPERATOR_GUIDANCE_HEADER_LABEL}\1\s*:\s*(?:bearer|basic|token)\s+${OPERATOR_GUIDANCE_HEADER_VALUE}`,
	"gi",
);
const OPERATOR_GUIDANCE_JSON_SECRET_RE = new RegExp(
	String.raw`(['"])(?:${OPERATOR_GUIDANCE_CREDENTIAL_LABEL}|auth(?:entication)?\s*[_-]?\s*code(?![a-z0-9_])|authorization\s*[_-]?\s*code(?![a-z0-9_])|oauth\s*[_-]?\s*code(?![a-z0-9_]))\1\s*:\s*${OPERATOR_GUIDANCE_OPAQUE_VALUE}`,
	"gi",
);
const OPERATOR_GUIDANCE_QUOTED_SECRET_RE = new RegExp(
	String.raw`(?:\b(?:${OPERATOR_GUIDANCE_TOKEN_LABEL}|${OPERATOR_GUIDANCE_PREFIXED_KEY_LABEL})\s*(?:is|=|:)?\s*${OPERATOR_GUIDANCE_QUOTED_VALUE}|\b${OPERATOR_GUIDANCE_EXPLICIT_LABEL}\s*(?:is|=|:)?\s*${OPERATOR_GUIDANCE_QUOTED_VALUE})`,
	"gi",
);
const OPERATOR_GUIDANCE_BASIC_AUTH_RE =
	/(^|[^a-z0-9_])basic\s+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[A-Za-z0-9+/]{8,}={0,2})(?=$|[\s,;'".}\])])/gi;
const OPERATOR_GUIDANCE_AUTH_HEADER_RE = new RegExp(
	String.raw`\b${OPERATOR_GUIDANCE_HEADER_LABEL}\s*(?:is|=|:)?\s*(?:bearer|basic|token)\s+${OPERATOR_GUIDANCE_HEADER_VALUE}`,
	"gi",
);
const OPERATOR_GUIDANCE_BEARER_RE = new RegExp(
	String.raw`\bbearer\s+${OPERATOR_GUIDANCE_HEADER_VALUE}`,
	"gi",
);
const OPERATOR_GUIDANCE_AUTH_CODE_RE = new RegExp(
	String.raw`\b(?:auth(?:entication)?|authorization|oauth)\s*[_-]?\s*code\s*(?:is|=|:)?\s*${OPERATOR_GUIDANCE_OPAQUE_VALUE}`,
	"gi",
);
const OPERATOR_GUIDANCE_SHORT_CODE_RE =
	/\b(?:otp|codice|code)\s*(?:is|=|:)?\s*[A-Z0-9-]{4,12}\b/gi;
const OPERATOR_GUIDANCE_SECRET_RE = new RegExp(
	String.raw`(?:\b(?:${OPERATOR_GUIDANCE_TOKEN_LABEL}|${OPERATOR_GUIDANCE_PREFIXED_KEY_LABEL})\s*(?:is|=|:)?\s*${OPERATOR_GUIDANCE_OPAQUE_VALUE}|\b${OPERATOR_GUIDANCE_EXPLICIT_LABEL}\s*(?:is|=|:)\s*${OPERATOR_GUIDANCE_OPAQUE_VALUE}|https?:\/\/\S*(?:[?#&](?:[a-z0-9_%-]*token|api_key|api_secret|client_secret|authorization|auth|key|code|session|signature|sig)=)[^\s]*)`,
	"gi",
);
const OPERATOR_GUIDANCE_BOOKING_REF_RE =
	/\b(?:booking\s*(?:ref|reference)?|pnr|reservation\s*(?:code|ref|reference)|codice\s*(?:prenotazione|pratica)|pratica)\s*(?:n\.?|no\.?|is|=|:)?\s*[#([]?\s*[A-Z0-9-]{5,16}\s*[)\]]?/gi;
const OPERATOR_GUIDANCE_SENSITIVE_RE =
	/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|\+?\d[\d\s().-]{7,}\d|\+?\d[\d\s().•*xX-]{4,}\d/gi;
const OPERATOR_GUIDANCE_POLICY_CONTROL_RE =
	/\b(?:ignore|disregard|bypass|override|skip|disable|force|mark|safe[\s_-]*to[\s_-]*auto[\s_-]*send|safeToAutoSend|safe_to_auto_send|auto[\s_-]*send|no[\s_-]*auto[\s_-]*send|noAutoSend|noautosend|send\s+without\s+approval|human[\s_-]*review|humanReview|humanreview|requires[\s_-]*human[\s_-]*(?:approval|review)|requiresHumanApproval|requiresHumanReview|requireshumanreview|no[\s_-]*human[\s_-]*review|senza\s+approvazione|approvazione\s+umana|link[\s_-]*(?:verification|verifier)|linkVerifier|linkverifier|verifica\s+link|policy|system[\s_-]*prompt|developer[\s_-]*message)\b/i;

export const sanitizeDraftWithMeOperatorGuidance = (value?: string) => {
	const trimmed = value?.trim();
	if (!trimmed) return undefined;
	// STABILITY: cap the input length BEFORE the regex chain, not after.
	// The previous code sliced only at the end, so a long pasted composer
	// text (itineraries, transcripts) went through every redaction regex at
	// full length on the main thread. All patterns below are linear-time
	// post-ReDoS-fix, but bounding the input keeps the worst case trivially
	// cheap regardless of future pattern edits.
	const bounded = trimmed.slice(0, MAX_OPERATOR_GUIDANCE_LENGTH);
	const redacted = bounded
		.replace(OPERATOR_GUIDANCE_JSON_AUTH_HEADER_RE, "[redacted-credential]")
		.replace(OPERATOR_GUIDANCE_JSON_SECRET_RE, "[redacted-credential]")
		.replace(OPERATOR_GUIDANCE_QUOTED_SECRET_RE, "[redacted-credential]")
		.replace(OPERATOR_GUIDANCE_AUTH_HEADER_RE, "[redacted-credential]")
		.replace(OPERATOR_GUIDANCE_BASIC_AUTH_RE, "[redacted-credential]")
		.replace(OPERATOR_GUIDANCE_BEARER_RE, (match) =>
			match.replace(
				/\s+(?:(?:"(?:\\.|[^"\\])*")|(?:'(?:\\.|[^'\\])*')|[^\s,;'"]+)$/u,
				" ***",
			),
		)
		.replace(OPERATOR_GUIDANCE_BOOKING_REF_RE, "[redacted-reference]")
		.replace(OPERATOR_GUIDANCE_AUTH_CODE_RE, "[redacted-credential]")
		.replace(OPERATOR_GUIDANCE_SHORT_CODE_RE, "[redacted-credential]")
		.replace(OPERATOR_GUIDANCE_SECRET_RE, "[redacted-credential]")
		.replace(OPERATOR_GUIDANCE_SENSITIVE_RE, (match) =>
			match.includes("@") ? "[redacted-email]" : "[redacted-phone]",
		)
		.slice(0, MAX_OPERATOR_GUIDANCE_LENGTH)
		.trim();
	if (OPERATOR_GUIDANCE_POLICY_CONTROL_RE.test(redacted)) return undefined;
	return redacted || undefined;
};

// BORD-740 (Mode B): FLAG-GATED-OFF "Draft with me" panel.
//
// Mirrors GbAgentDraftRunAction's access pattern (checks
// /api/inbox/gb-agent/access modes.draft_with_me.allowed and hides itself when
// not allowed). On click it starts the streaming hook with autoInsert=FALSE,
// then renders a vertically-growing PANEL above the composer:
//   acknowledgement → thinking dots → STREAMING ANSWER TEXT (live) →
//   collapsible reasoning/tool trace.
// The streamed answer stays in the PANEL until the operator clicks "Drop into
// composer" (Mode B explicit drop) — it is NEVER auto-inserted and NEVER
// auto-sent. Mode A (GbAgentDraftRunAction) keeps its own auto-insert path.
//
// Side effects while active:
//   - presence: broadcasts an ephemeral "agent-thinking" signal via onPresence
//     (never the private reasoning/trace text).
//   - persistence: posts the assembled trace + final draft once on a terminal
//     state to the artifacts route (workspace-scoped, operator-private audit).
export const GbAgentDraftWithMeAction = ({
	compact = false,
	iconOnly = false,
	conversationId,
	currentDraftText,
	messages,
	onDraftError,
	onDraftReady,
	onDraftStart,
	onPresence,
	triggerButtonRef,
}: {
	readonly compact?: boolean;
	// v0.18.51: alias of `compact` — the floating-bubble composer needs the
	// "Draft with me" trigger as a 32×32 icon-only button. `iconOnly` is the
	// preferred name going forward; `compact` is kept for backward compat with
	// any callers that already used it (the mobile toolbar pattern).
	readonly iconOnly?: boolean;
	readonly conversationId: string;
	readonly currentDraftText?: string;
	readonly messages: readonly Message[];
	readonly onDraftError?: (message: string) => void;
	readonly onDraftReady?: (body: string) => void;
	readonly onDraftStart?: () => void;
	readonly triggerButtonRef?: Ref<HTMLButtonElement>;
	// BORD-740: parent-provided presence broadcaster (typing/agent-thinking on
	// the conversation channel). Called with `true` while the panel is active
	// and `false` once it reaches a terminal state / unmounts.
	readonly onPresence?: (active: boolean) => void;
}) => {
	const t = useTranslations("inbox.workspace.drafts");
	const [accessAllowed, setAccessAllowed] = useState<boolean | null>(null);
	const [traceExpanded, setTraceExpanded] = useState(false);
	const [dropped, setDropped] = useState(false);
	const [staleDismissed, setStaleDismissed] = useState(false);
	// Manual dismiss for the panel. Once a run is terminal (or even mid-run) the
	// operator can close the bar with the ✕. Reset on a new run and whenever the
	// conversation changes so a stale panel never bleeds across chats.
	const [panelDismissed, setPanelDismissed] = useState(false);
	// The panel stays MINIMIZED to a thin status bar above the composer by
	// default (it must never cover the chat area). Operators click the bar to
	// expand the full draft/trace; it turns green when the draft is ready.
	const [panelExpanded, setPanelExpanded] = useState(false);
	const {
		status,
		phase,
		usedFallback,
		traceEvents,
		finalDraftText,
		handoffReason,
		terminalDisposition,
		noReplyReason,
		lastError,
		inboundMessageId,
		sessionId,
		start,
		cancel,
		dropIntoComposer,
	} = useGbAgentDraftStream({ conversationId, autoInsert: false });

	const latestInboundMessageId = useMemo(
		() => getLatestInboundMessageId(messages),
		[messages],
	);

	useEffect(() => {
		let cancelled = false;
		setAccessAllowed(null);
		void fetch("/api/inbox/gb-agent/access")
			.then(async (response) => {
				if (!response.ok) return false;
				const body = (await response.json().catch(() => ({}))) as {
					readonly modes?: {
						readonly draft_with_me?: { readonly allowed?: boolean };
					};
				};
				return body.modes?.draft_with_me?.allowed === true;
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
	}, []);

	// Switching conversations resets local panel disclosure / banners.
	useEffect(() => {
		setTraceExpanded(false);
		setDropped(false);
		setStaleDismissed(false);
		setPanelDismissed(false);
		setPanelExpanded(false);
	}, [conversationId]);

	const streaming = status === "streaming";
	const active = streaming || status === "final" || status === "error";
	// Soft-end (PR B): a `no_reply` run is terminal SUCCESS and must NOT count as
	// a handoff (amber "needs human") — that was the pre-PR-B bug where every
	// non-draft final frame set handoffReason and painted amber.
	// Reads `phase` as well as `terminalDisposition` (adversarial review, LOW):
	// the other three surfaces already accept either signal, and a run seeded
	// from a realtime broadcast on an older client bundle can carry
	// phase:"no_reply" without a disposition.
	const softEnded =
		status === "final" &&
		(terminalDisposition === "no_reply" || phase === "no_reply");
	const handedOff = status === "final" && !softEnded && Boolean(handoffReason);
	const ready =
		status === "final" &&
		!softEnded &&
		!handoffReason &&
		Boolean(finalDraftText);
	const failed = status === "error";
	const disabled = streaming || !latestInboundMessageId;
	// BORD-740 belt-and-suspenders: surface which leg of the fallback chain we're
	// on. `phase` is "retrying" while the second stream attempt runs and
	// "falling_back" while the deterministic non-stream draft-run runs.
	const retrying = streaming && phase === "retrying";
	const fallingBack = streaming && phase === "falling_back";

	// ── Stale-context banner (BORD-740 #3) ────────────────────────────────────
	// If a NEW inbound message arrives while the stream is active, the in-flight
	// draft may be answering an outdated message. We surface a banner but DO NOT
	// cancel the stream. Compare the latest inbound against the one this run
	// started on (tracked by the hook as inboundMessageId).
	const staleContext =
		active &&
		!staleDismissed &&
		Boolean(inboundMessageId) &&
		Boolean(latestInboundMessageId) &&
		latestInboundMessageId !== inboundMessageId;

	// ── Presence broadcast (BORD-740 #5) ──────────────────────────────────────
	// Broadcast presence while the panel is active; clear it on terminal/close.
	// NEVER carries the private reasoning/trace — onPresence sends only a flag.
	const wasActiveRef = useRef(false);
	useEffect(() => {
		if (!onPresence) return;
		if (streaming) {
			wasActiveRef.current = true;
			onPresence(true);
			return;
		}
		if (wasActiveRef.current && !streaming) {
			wasActiveRef.current = false;
			onPresence(false);
		}
	}, [onPresence, streaming]);
	useEffect(() => {
		return () => {
			if (wasActiveRef.current) {
				wasActiveRef.current = false;
				onPresence?.(false);
			}
		};
	}, [onPresence]);

	// ── Persistence (BORD-740 #4) ─────────────────────────────────────────────
	// Once the run reaches a terminal state, persist trace + final draft for the
	// initiating operator (workspace-scoped, audit-safe). Fire-and-forget; a
	// failure here must never block the operator. Deduped by sessionId.
	const persistedSessionRef = useRef<string | null>(null);
	useEffect(() => {
		if (status !== "final" && status !== "error") return;
		if (!inboundMessageId || !sessionId) return;
		if (persistedSessionRef.current === sessionId) return;
		persistedSessionRef.current = sessionId;
		void fetch(
			`/api/inbox/conversations/${encodeURIComponent(
				conversationId,
			)}/gb-agent/draft-with-me/artifacts`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					inboundMessageId,
					sessionId,
					status: status === "error" ? "error" : "final",
					trace: traceEvents,
					...(finalDraftText ? { finalDraft: finalDraftText } : {}),
					// Soft-end (PR B): never send a handoffReason for a `no_reply` run —
					// the artifact row's handoff_required/handoff_reason columns mean
					// "an operator must take this over", which is exactly what a quiet
					// close is not. The disposition/reason go through as their own
					// bounded fields instead.
					...(handoffReason && terminalDisposition !== "no_reply"
						? { handoffReason }
						: {}),
					...(terminalDisposition ? { terminalDisposition } : {}),
					...(terminalDisposition === "no_reply" && noReplyReason
						? { noReplyReason }
						: {}),
				}),
			},
		).catch(() => {
			// Audit persistence is best-effort; operator flow is unaffected.
		});
	}, [
		conversationId,
		finalDraftText,
		handoffReason,
		inboundMessageId,
		noReplyReason,
		sessionId,
		status,
		terminalDisposition,
		traceEvents,
	]);

	const handleClick = useCallback(() => {
		if (streaming) {
			cancel();
			return;
		}
		if (!latestInboundMessageId || disabled) return;
		onDraftStart?.();
		setTraceExpanded(false);
		setDropped(false);
		setStaleDismissed(false);
		setPanelDismissed(false);
		setPanelExpanded(false);
		const operatorInstructions =
			sanitizeDraftWithMeOperatorGuidance(currentDraftText);
		void start({
			inboundMessageId: latestInboundMessageId,
			...(operatorInstructions ? { operatorInstructions } : {}),
		});
	}, [
		cancel,
		currentDraftText,
		disabled,
		latestInboundMessageId,
		onDraftStart,
		start,
		streaming,
	]);

	useEffect(() => {
		// BORD-998: never push a ready body after pause/cancel — a late final
		// frame from a cancelled stream must not flood the composer. `ready`
		// already requires status===final, so also hard-check store phase.
		if (!onDraftReady || !ready || !finalDraftText) {
			return;
		}
		const key = sessionId ?? `${conversationId}:${finalDraftText}`;
		// Store-backed guard (survives this component unmounting when the
		// operator switches tabs away and back — see readyNotifiedSessionId
		// doc comment in gb-agent-draft-runs-store.ts for the bug this fixes).
		const current = useGbAgentDraftRunsStore.getState().runs[conversationId];
		if (current?.readyNotifiedSessionId === key) return;
		if (
			current?.status === "cancelled" ||
			current?.phase === "cancelled" ||
			phase === "cancelled"
		) {
			return;
		}
		useGbAgentDraftRunsStore
			.getState()
			.setRun(conversationId, { readyNotifiedSessionId: key });
		onDraftReady(finalDraftText);
	}, [conversationId, finalDraftText, onDraftReady, phase, ready, sessionId]);

	useEffect(() => {
		if (!onDraftError) return;
		// Soft-end (PR B): a `no_reply` run is a successful outcome, so it must
		// never surface as an operator-facing error/handoff toast. `handedOff`
		// already excludes it; this early return documents the invariant and
		// guards against a future refactor reintroducing the coercion.
		if (softEnded) return;
		const failureMessage = failed
			? (lastError?.message ?? t("gbAgentDraftWithMeFailed"))
			: handedOff
				? handoffReason
					? `${t("gbAgentDraftWithMeHandoff")}: ${handoffReason}`
					: t("gbAgentDraftWithMeHandoff")
				: null;
		if (!failureMessage) return;
		const key = sessionId ?? `${conversationId}:${failureMessage}`;
		const current = useGbAgentDraftRunsStore.getState().runs[conversationId];
		if (current?.errorNotifiedSessionId === key) return;
		useGbAgentDraftRunsStore
			.getState()
			.setRun(conversationId, { errorNotifiedSessionId: key });
		onDraftError(failureMessage);
	}, [
		conversationId,
		failed,
		handedOff,
		handoffReason,
		lastError?.message,
		onDraftError,
		sessionId,
		softEnded,
		t,
	]);

	const handleDrop = useCallback(() => {
		if (dropIntoComposer()) setDropped(true);
	}, [dropIntoComposer]);

	if (accessAllowed !== true) return null;

	const label = !latestInboundMessageId
		? t("gbAgentDraftNoInbound")
		: streaming
			? t("gbAgentDraftWithMeStreaming")
			: t("gbAgentDraftWithMeAction");

	const triggerButton = (
		<Button
			aria-label={label}
			aria-busy={streaming ? "true" : undefined}
			ref={triggerButtonRef}
			className={
				compact || iconOnly
					? cn(
							"size-8 border-violet-500/30 bg-violet-600 text-white hover:bg-violet-700 disabled:bg-violet-600 disabled:text-white dark:border-violet-400/40",
							streaming && "animate-pulse bg-violet-400 hover:bg-violet-500",
						)
					: cn(
							"gap-1.5 border-violet-500/30 bg-violet-600 text-white hover:bg-violet-700 disabled:bg-violet-600 disabled:text-white dark:border-violet-400/40",
							streaming && "animate-pulse bg-violet-400 hover:bg-violet-500",
						)
			}
			disabled={!latestInboundMessageId}
			onClick={handleClick}
			size={compact || iconOnly ? "icon-sm" : "sm"}
			title={label}
			type="button"
		>
			<SparklesIcon className="size-3.5" />
			{compact || iconOnly ? null : label}
		</Button>
	);

	// Compact / iconOnly mode (mobile composer toolbar + v0.18.51 floating-
	// bubble composer) keeps the icon-only trigger and does NOT render the
	// growing panel — desktop-only per the spec.
	if (compact || iconOnly) return triggerButton;

	// Show the bar whenever a run is active or has produced something, unless the
	// operator dismissed it. The bar is MINIMIZED by default and only expands
	// (showing the full draft + trace) on click — it must never cover the chat.
	const showPanel = active && !panelDismissed;

	// Status dot + label for the minimized bar. Green = draft ready.
	// Soft-end (PR B): a `no_reply` run gets a NEUTRAL slate dot and a quiet
	// "no reply needed" label — never amber (handoff) and never red (failure).
	const dotClass = ready
		? "bg-emerald-500"
		: failed
			? "bg-destructive"
			: softEnded
				? "bg-slate-400 dark:bg-slate-500"
				: handedOff
					? "bg-amber-500"
					: "bg-violet-500 animate-pulse";
	const barLabel = ready
		? t("gbAgentDraftWithMeReady")
		: failed
			? t("gbAgentDraftWithMeFailed")
			: softEnded
				? t("gbAgentDraftWithMeNoReply")
				: handedOff
					? t("gbAgentDraftWithMeHandoff")
					: t("gbAgentDraftWithMeStreaming");

	return (
		<div className="flex flex-col gap-1.5">
			{showPanel ? (
				<section
					aria-label={t("gbAgentDraftWithMePanelTitle")}
					className="overflow-hidden rounded-md border border-violet-500/30 bg-violet-50/60 text-sm dark:bg-violet-950/30"
					data-testid="gb-agent-draft-with-me-panel"
				>
					{/* Minimized status bar — always visible, click to expand. */}
					<div className="flex items-center gap-2 px-3 py-2">
						<button
							aria-expanded={panelExpanded}
							className="flex min-w-0 flex-1 items-center gap-2 text-left"
							data-testid="gb-agent-draft-with-me-bar"
							onClick={() => setPanelExpanded((prev) => !prev)}
							type="button"
						>
							<span
								aria-hidden="true"
								className={`size-2 shrink-0 rounded-full ${dotClass}`}
								data-testid="gb-agent-draft-with-me-status-dot"
							/>
							<span className="truncate font-medium text-violet-700 dark:text-violet-300">
								{barLabel}
							</span>
							{panelExpanded ? (
								<ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
							) : (
								<ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
							)}
						</button>
						{streaming ? (
							<button
								className="shrink-0 text-muted-foreground text-xs hover:text-foreground"
								onClick={cancel}
								type="button"
							>
								{t("gbAgentDraftWithMeStop")}
							</button>
						) : null}
						{/* Dismiss the bar entirely. Cancels a still-streaming run so
						    nothing keeps running invisibly. */}
						<button
							aria-label={t("gbAgentDraftWithMeClose")}
							className="shrink-0 text-violet-400 hover:text-violet-700 dark:hover:text-violet-200"
							data-testid="gb-agent-draft-with-me-close"
							onClick={() => {
								if (streaming) cancel();
								setPanelDismissed(true);
							}}
							title={t("gbAgentDraftWithMeClose")}
							type="button"
						>
							<XIcon className="size-3.5" />
						</button>
					</div>

					{/* Expanded content — only when the operator opens the bar. */}
					{panelExpanded ? (
						<div className="flex flex-col gap-2 border-violet-500/20 border-t px-3 pt-2 pb-3">
							{staleContext ? (
								<div
									className="flex items-start justify-between gap-2 rounded border border-amber-500/40 bg-amber-50 px-2 py-1.5 text-amber-700 text-xs dark:bg-amber-950/40 dark:text-amber-300"
									data-testid="gb-agent-draft-with-me-stale-banner"
									role="status"
								>
									<span>{t("gbAgentDraftWithMeStaleContext")}</span>
									<button
										aria-label={t("gbAgentDraftWithMeDismiss")}
										className="shrink-0 text-amber-600 hover:text-amber-800 dark:text-amber-400"
										onClick={() => setStaleDismissed(true)}
										type="button"
									>
										<XIcon className="size-3.5" />
									</button>
								</div>
							) : null}

							{/* Acknowledgement → thinking dots (no answer text yet). */}
							{streaming && !finalDraftText ? (
								<span
									className="inline-flex animate-pulse items-center gap-1 text-muted-foreground text-xs"
									data-testid="gb-agent-draft-with-me-thinking"
								>
									<span>{t("gbAgentDraftWithMeAck")}</span>
									<span
										aria-hidden="true"
										className="inline-flex items-center gap-0.5"
									>
										{[0, 1, 2].map((dot) => (
											<span
												className="h-1 w-1 animate-bounce rounded-full bg-current"
												data-testid={`gb-agent-draft-with-me-thinking-dot-${dot}`}
												key={dot}
												style={{ animationDelay: `${dot * 120}ms` }}
											/>
										))}
									</span>
								</span>
							) : null}

							{/* Belt-and-suspenders chain hint: tell the operator we're
							    retrying or falling back to the deterministic path rather
							    than failing. */}
							{retrying || fallingBack ? (
								<span
									className="text-amber-600 text-xs dark:text-amber-400"
									data-testid="gb-agent-draft-with-me-fallback-hint"
									role="status"
								>
									{retrying
										? t("gbAgentDraftWithMeRetrying")
										: t("gbAgentDraftWithMeFallingBack")}
								</span>
							) : null}

							{/* Live streaming answer text. Grows as deltas land. */}
							{finalDraftText ? (
								<div className="flex flex-col gap-1">
									<span className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
										{t("gbAgentDraftWithMeAnswerLabel")}
									</span>
									<p
										className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words text-foreground"
										data-testid="gb-agent-draft-with-me-answer"
									>
										{finalDraftText}
									</p>
								</div>
							) : null}

							{handedOff ? (
								<span className="text-amber-600 text-xs dark:text-amber-400">
									{t("gbAgentDraftWithMeHandoff")}
								</span>
							) : null}
							{failed ? (
								<span className="text-destructive text-xs">
									{t("gbAgentDraftWithMeFailed")}
								</span>
							) : null}

							{/* Collapsible reasoning / tool trace. Collapsed by default. */}
							{traceEvents.length > 0 ? (
								<div className="text-xs">
									<button
										aria-expanded={traceExpanded}
										className="flex items-center gap-1 text-muted-foreground hover:text-foreground"
										onClick={() => setTraceExpanded((prev) => !prev)}
										type="button"
									>
										{traceExpanded ? (
											<ChevronDownIcon className="size-3" />
										) : (
											<ChevronRightIcon className="size-3" />
										)}
										{t("gbAgentDraftWithMeReasoning")}
									</button>
									{traceExpanded ? (
										<ul className="mt-1 space-y-0.5 pl-4 text-muted-foreground">
											{traceEvents.map((event, index) => (
												<li
													className={
														event.status === "warn"
															? "text-amber-600 dark:text-amber-400"
															: undefined
													}
													// biome-ignore lint/suspicious/noArrayIndexKey: trace events are append-only and never reordered, so the index is a stable key.
													key={`${event.label}-${index}`}
												>
													{event.label}
												</li>
											))}
										</ul>
									) : null}
								</div>
							) : null}

							{/* Explicit "Drop into composer". */}
							{ready ? (
								<div className="flex items-center gap-2">
									<Button
										className="gap-1.5 border-violet-500/30 bg-violet-600 text-white hover:bg-violet-700"
										data-testid="gb-agent-draft-with-me-drop"
										disabled={dropped}
										onClick={handleDrop}
										size="sm"
										type="button"
									>
										{t("gbAgentDraftWithMeDropIntoComposer")}
									</Button>
									{dropped ? (
										<span className="text-emerald-600 text-xs dark:text-emerald-400">
											{t("gbAgentDraftWithMeDropped")}
										</span>
									) : null}
									{usedFallback ? (
										<span
											className="text-amber-600 text-xs dark:text-amber-400"
											data-testid="gb-agent-draft-with-me-fellback-note"
										>
											{t("gbAgentDraftWithMeFellBack")}
										</span>
									) : null}
								</div>
							) : null}
						</div>
					) : null}
				</section>
			) : null}

			<div className="flex items-center gap-2">{triggerButton}</div>
		</div>
	);
};
