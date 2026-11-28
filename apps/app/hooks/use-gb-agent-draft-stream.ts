"use client";
import { useCallback } from "react";
import {
	type GbAgentDraftRunState,
	IDLE_RUN,
	useGbAgentDraftRunsStore,
} from "@/stores/gb-agent-draft-runs-store";
import { useInboxStore } from "@/stores/inbox-store";

// ─────────────────────────────────────────────────────────────────────────────
// useGbAgentDraftStream
//
// Client hook for the FLAG-GATED-OFF "draft with me" streaming path. It POSTs
// to the Switchbord-side proxy (which holds the Vault bearer server-side and
// proxies a Switchbord-safe SSE stream from GBCA's /api/agent/draft-stream).
//
// HARD INVARIANTS enforced here:
//   - The final customer-facing reply goes to the COMPOSER (setDraft) only,
//     and only when status === "draft_created" with a usable draft body.
//   - Trace / reasoning frames NEVER reach setDraft.
//   - On human_review / no usable draft: set handoffReason, leave composer.
//   - Abort → status "cancelled", composer untouched.
//   - The bearer never exists client-side; it stays in the proxy route.
//
// PER-CONVERSATION, SURVIVES SWITCHES:
//   The run state lives in a global per-conversation store
//   (gb-agent-draft-runs-store) and the run's mutable controller (abort
//   handle, cancelled/dropped/committed flags, delta accumulator) lives in a
//   module-level registry keyed by conversationId. The orchestration is driven
//   from those module-level structures, NOT from the React component instance,
//   so a generation keeps running in the background when the operator switches
//   chats and is still there (final draft / handoff / error) when they switch
//   back. `cancel()` stays the EXPLICIT operator action (the ✕ / Stop button).
//
// BORD-740 belt-and-suspenders fallback chain:
//   A run is a chain of attempts. When a stream attempt ends with a terminal
//   `error` frame, an empty/whitespace `final` body, or closes without ever
//   committing a usable draft, the orchestrator AUTOMATICALLY:
//     1. retries the stream ONCE, then
//     2. falls back to a deterministic NON-STREAM draft-run proxy request.
//   The operator therefore always ends with either a staged draft (status
//   "final" + usable body) or an explicit, friendly failure (status "error").
//   The draft is only ever STAGED in the composer, never auto-sent.
// ─────────────────────────────────────────────────────────────────────────────

export type GbAgentDraftStreamStatus =
	| "idle"
	| "streaming"
	| "final"
	| "error"
	| "cancelled";

// BORD-740: a finer-grained lifecycle phase the trigger components can render
// (thinking / retrying / fell-back / ready / failed). `status` stays the stable
// terminal signal; `phase` describes which leg of the fallback chain we're on.
//
// Soft-end (PR B): `no_reply` is a QUIET TERMINAL SUCCESS phase — GBCA decided
// the exchange is closed. It is NOT `failed` (nothing went wrong) and NOT
// `ready` (there is no draft to stage). Consumers that paint amber/red on
// `failed` must not paint anything for `no_reply`.
export type GbAgentDraftPhase =
	| "idle"
	| "thinking"
	| "retrying"
	| "falling_back"
	| "ready"
	| "no_reply"
	| "failed"
	| "cancelled";

export type GbAgentTraceEvent = {
	readonly label: string;
	readonly detailType: "event" | "decision";
	readonly status?: "ok" | "warn";
};

type TraceFrame = {
	readonly type: "trace";
	readonly label?: unknown;
	readonly detailType?: unknown;
	readonly status?: unknown;
};

type DraftDeltaFrame = {
	readonly type: "draft_delta";
	readonly text?: unknown;
};

type FinalFrame = {
	readonly type: "final";
	readonly status?: unknown;
	readonly response?: {
		readonly draft?: { readonly body?: unknown };
	};
	readonly requiresHumanApproval?: unknown;
	readonly handoffReason?: unknown;
	/**
	 * Soft-end (PR B): optional closed-enum metadata on a `no_reply` final frame.
	 * A rolling GBCA deploy may send `status: "no_reply"` with NO `noReply`
	 * object, so every read must tolerate its absence.
	 */
	readonly noReply?: { readonly reason?: unknown };
};

type ErrorFrame = {
	readonly type: "error";
	readonly message?: unknown;
	readonly recoverable?: unknown;
	readonly detail?: unknown;
};

type DoneFrame = { readonly type: "done" };

type StreamFrame =
	| TraceFrame
	| DraftDeltaFrame
	| FinalFrame
	| ErrorFrame
	| DoneFrame;

const isRecord = (value: unknown): value is Record<string, unknown> =>
	Boolean(value && typeof value === "object" && !Array.isArray(value));

const asString = (value: unknown): string | undefined =>
	typeof value === "string" && value.trim() ? value : undefined;

const parseFrame = (raw: string): StreamFrame | null => {
	// Each SSE block may carry one or more `data:` lines; we only care about the
	// JSON payload after the first `data:`.
	const dataLine = raw
		.split("\n")
		.map((line) => line.trimStart())
		.find((line) => line.startsWith("data:"));
	if (!dataLine) return null;
	const json = dataLine.slice("data:".length).trim();
	if (!json) return null;
	try {
		const parsed: unknown = JSON.parse(json);
		if (!isRecord(parsed) || typeof parsed.type !== "string") return null;
		return parsed as StreamFrame;
	} catch {
		return null;
	}
};

const normalizeTrace = (frame: TraceFrame): GbAgentTraceEvent | null => {
	const label = asString(frame.label);
	if (!label) return null;
	const detailType = frame.detailType === "decision" ? "decision" : "event";
	const status =
		frame.status === "ok" || frame.status === "warn" ? frame.status : undefined;
	return { label, detailType, ...(status ? { status } : {}) };
};

export type StartArgs = {
	readonly inboundMessageId: string;
	readonly operatorInstructions?: string;
};

// The outcome of a single stream attempt, used to drive the fallback chain.
//   - "draft": a usable draft body was committed (terminal success).
//   - "human_review": a final frame asked for an operator handoff (terminal, no fallback).
//   - "no_reply": GBCA decided no reply is needed (terminal SUCCESS, no fallback).
//   - "empty": stream closed / errored without a usable draft (retry/fallback).
//   - "cancelled": the operator aborted (terminal, no fallback).
//
// Soft-end (PR B): `human_review` and `no_reply` were previously collapsed into
// one "handoff" outcome, which made an intentional silence paint the amber
// "needs human" affordance and fire onDraftError. They are now distinct.
type StreamAttemptOutcome =
	| "draft"
	| "human_review"
	| "no_reply"
	| "empty"
	| "cancelled";

// ─────────────────────────────────────────────────────────────────────────────
// Module-level per-conversation run registry.
//
// The run-local mutable handles (abort controller, cancelled flag, delta
// accumulator, committed/handoff/dropped flags) MUST outlive the React hook
// instance so the orchestration survives a component unmount. We therefore keep
// them here, keyed by conversationId, instead of in useRef. The store
// (gb-agent-draft-runs-store) holds the RENDERED state; this registry holds the
// MUTABLE run machinery.
// ─────────────────────────────────────────────────────────────────────────────

type RunController = {
	abort: AbortController | null;
	cancelled: boolean;
	dropped: boolean;
	committedDraft: boolean;
	handoffRequested: boolean;
	/**
	 * Soft-end (PR B): GBCA returned `status: "no_reply"` — a quiet terminal
	 * SUCCESS. Tracked separately from `handoffRequested` so the orchestrator
	 * neither retries/falls back over it nor paints the amber human-review state.
	 */
	noReply: boolean;
	draftText: string;
	autoInsert: boolean;
	// STABILITY: trailing-edge coalesce handle for draft_delta store writes.
	// GBCA can emit token-level deltas at a high rate; writing zustand per
	// frame re-renders every subscriber (panel, status indicators, tab
	// badges) per token. We accumulate into `draftText` synchronously and
	// flush to the store at most every DELTA_FLUSH_MS.
	deltaFlushTimer: ReturnType<typeof setTimeout> | null;
};

// Flush cadence for streamed draft_delta text → store. 80ms ≈ 12fps for the
// live-growing panel text, imperceptible visually, and caps store fan-out at
// ~12 writes/sec regardless of upstream token rate.
const DELTA_FLUSH_MS = 80;

const runRegistry = new Map<string, RunController>();

const freshController = (autoInsert: boolean): RunController => ({
	abort: null,
	cancelled: false,
	dropped: false,
	committedDraft: false,
	handoffRequested: false,
	noReply: false,
	draftText: "",
	autoInsert,
	deltaFlushTimer: null,
});

// Flush the accumulated delta text into the rendered run state and clear any
// pending trailing flush. Called on the coalesce timer, and synchronously
// before any terminal/authoritative write so the panel never shows stale text.
// No-ops (beyond clearing the timer) when `run` is no longer the registered
// controller for the conversation — a superseded/aborted run must never write
// its stale text over the run that replaced it.
const flushDeltaText = (conversationId: string, run: RunController): void => {
	if (run.deltaFlushTimer !== null) {
		clearTimeout(run.deltaFlushTimer);
		run.deltaFlushTimer = null;
	}
	if (runRegistry.get(conversationId) !== run) return;
	setRun(conversationId, { finalDraftText: run.draftText });
};

const setRun = (
	conversationId: string,
	patch: Partial<GbAgentDraftRunState>,
): void => useGbAgentDraftRunsStore.getState().setRun(conversationId, patch);

const resetRun = (conversationId: string): void =>
	useGbAgentDraftRunsStore.getState().resetRun(conversationId);

// Commit a usable draft body (from a stream `final` or the non-stream
// fallback) into run state and, when autoInsert is on, the composer.
// Fail-closed (BORD-998): never write after cancel or if this run is no
// longer the registered controller (late stream finals after Pause Robot /
// operator typing must not flood the composer).
const commitDraftBody = (
	conversationId: string,
	run: RunController,
	body: string,
): void => {
	// Cancel any pending coalesced delta flush — this write is authoritative.
	if (run.deltaFlushTimer !== null) {
		clearTimeout(run.deltaFlushTimer);
		run.deltaFlushTimer = null;
	}
	if (run.cancelled || runRegistry.get(conversationId) !== run) {
		return;
	}
	setRun(conversationId, { finalDraftText: body });
	run.draftText = body;
	run.committedDraft = true;
	if (run.autoInsert) {
		run.dropped = true;
		useInboxStore.getState().setDraft(conversationId, body);
	}
};

// Outcome after a destination has already been silenced: never promote a
// cancelled controller to draft/handoff/empty — settle must keep cancelled.
const outcomeOrCancelled = (
	run: RunController,
	outcome: StreamAttemptOutcome,
): StreamAttemptOutcome => (run.cancelled ? "cancelled" : outcome);

/**
 * The terminal outcome this attempt ALREADY observed from an applied `final`
 * frame, or null when the attempt genuinely produced nothing.
 *
 * Shared by the clean-close path and the catch path so a late transport failure
 * cannot erase a terminal frame we already acted on (adversarial-review HIGH:
 * `no_reply` → read error → "empty" → fallback leg manufactured a draft after
 * intentional silence).
 *
 * Priority order matters: a committed draft is the most concrete result; a
 * requested handoff outranks a soft ending because escalating to an operator is
 * always the safe side of an ambiguous/malformed stream.
 */
const resolveObservedOutcome = (
	run: RunController,
): StreamAttemptOutcome | null => {
	if (run.committedDraft) return "draft";
	if (run.handoffRequested) return "human_review";
	if (run.noReply) return "no_reply";
	return null;
};

const handleFrame = (
	conversationId: string,
	run: RunController,
	frame: StreamFrame,
): boolean => {
	switch (frame.type) {
		case "trace": {
			const trace = normalizeTrace(frame);
			if (trace) {
				const prev =
					useGbAgentDraftRunsStore.getState().runs[conversationId] ?? IDLE_RUN;
				setRun(conversationId, { traceEvents: [...prev.traceEvents, trace] });
			}
			return false;
		}
		case "draft_delta": {
			const text = typeof frame.text === "string" ? frame.text : "";
			if (text) {
				run.draftText += text;
				// STABILITY: coalesce store writes on a trailing 80ms timer.
				// Token-rate deltas previously produced one zustand write —
				// and therefore one re-render of every run-store subscriber
				// (panel + header/tab/list status indicators) — PER TOKEN.
				// Combined with any expensive subscriber render, a fast
				// stream could saturate the main thread. The accumulator
				// (`run.draftText`) stays synchronously exact; only the
				// rendered mirror is throttled.
				if (run.deltaFlushTimer === null) {
					run.deltaFlushTimer = setTimeout(() => {
						run.deltaFlushTimer = null;
						// Guard against a superseded run's trailing flush
						// stomping the run that replaced it.
						if (runRegistry.get(conversationId) !== run) return;
						setRun(conversationId, { finalDraftText: run.draftText });
					}, DELTA_FLUSH_MS);
				}
			}
			return false;
		}
		case "final": {
			// Make the panel text authoritative before terminal handling so a
			// pending coalesced flush can't land after the final frame.
			flushDeltaText(conversationId, run);
			const draftBody = asString(frame.response?.draft?.body);
			const usableBody = draftBody ?? asString(run.draftText);
			if (frame.status === "draft_created" && usableBody) {
				// The authoritative final draft body wins over any partial/stale
				// deltas and never includes trace text.
				commitDraftBody(conversationId, run, usableBody);
			} else if (frame.status === "no_reply") {
				// Soft-end (PR B): GBCA decided the exchange is closed. This is a
				// QUIET TERMINAL SUCCESS: no composer write, no retry, no fallback,
				// no handoffReason (which the UI paints amber as "needs human"), and
				// no onDraftError. Record the disposition explicitly instead.
				//
				// Defensive: if a malformed stream already requested a human handoff
				// earlier in THIS attempt (double `final` frame), the handoff wins and
				// must keep its reason — the outcome resolver below also prefers
				// human_review. Escalating to an operator is always the safe side.
				if (run.handoffRequested) {
					return false;
				}
				// Fail-closed on cancel (adversarial review, LOW): a late frame from a
				// run the operator already stopped must not write terminal state (which
				// would leave terminalDisposition:"no_reply" under status:"cancelled"
				// and could blank a legitimate handoffReason). Mirrors the same guard
				// commitDraftBody applies to the draft path.
				if (run.cancelled || runRegistry.get(conversationId) !== run) {
					return false;
				}
				setRun(conversationId, {
					terminalDisposition: "no_reply",
					...(asString(frame.noReply?.reason)
						? { noReplyReason: asString(frame.noReply?.reason) ?? null }
						: {}),
					handoffReason: null,
				});
				run.noReply = true;
			} else {
				// human_review / no usable draft → record the handoff
				// reason; the orchestrator decides whether to fall back.
				const reason =
					asString(frame.handoffReason) ??
					(typeof frame.status === "string" ? frame.status : null);
				setRun(conversationId, {
					handoffReason: reason,
					terminalDisposition: "human_review",
				});
				run.handoffRequested = true;
			}
			return false;
		}
		case "error": {
			// A terminal error frame leaves no usable draft; the orchestrator
			// will retry / fall back. Record the error so the Copy-chat export
			// (and any debug surface) can carry the message + recoverable flag
			// for on-the-fly issue review.
			const message = asString(frame.message);
			if (message) {
				setRun(conversationId, {
					lastError: {
						message,
						recoverable:
							typeof frame.recoverable === "boolean"
								? frame.recoverable
								: undefined,
						// GBCA's content-free failure class (e.g. "AI_APICallError
						// status=429"); surfaced for on-the-fly debugging via Copy-chat.
						detail: asString(frame.detail),
						at: new Date().toISOString(),
					},
				});
			}
			return false;
		}
		case "done": {
			return true;
		}
		default:
			return false;
	}
};

// Run a SINGLE stream attempt. Resolves with the attempt outcome so the
// orchestrator can drive retry / fallback. Never sets a terminal status itself
// (the orchestrator owns that), so partial attempts don't flicker the
// composer/UI between legs of the chain.
const runStreamAttempt = async (
	conversationId: string,
	run: RunController,
	{ inboundMessageId: inbound, operatorInstructions }: StartArgs,
): Promise<StreamAttemptOutcome> => {
	run.draftText = "";
	run.committedDraft = false;
	run.handoffRequested = false;
	run.noReply = false;
	setRun(conversationId, {
		handoffReason: null,
		terminalDisposition: null,
		noReplyReason: null,
	});
	const controller = new AbortController();
	run.abort = controller;
	try {
		const response = await fetch(
			`/api/inbox/conversations/${encodeURIComponent(conversationId)}/gb-agent/draft-stream`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				signal: controller.signal,
				body: JSON.stringify({
					inboundMessageId: inbound,
					mode: "draft_with_me",
					...(operatorInstructions ? { operatorInstructions } : {}),
				}),
			},
		);

		if (!response.ok || !response.body) {
			return "empty";
		}

		const reader = response.body.getReader();
		const decoder = new TextDecoder();
		let buffer = "";
		let done = false;
		while (!done) {
			const chunk = await reader.read();
			if (chunk.done) break;
			buffer += decoder.decode(chunk.value, { stream: true });
			let separatorIndex = buffer.indexOf("\n\n");
			while (separatorIndex !== -1) {
				const rawFrame = buffer.slice(0, separatorIndex);
				buffer = buffer.slice(separatorIndex + 2);
				const frame = parseFrame(rawFrame);
				if (frame && handleFrame(conversationId, run, frame)) {
					done = true;
					break;
				}
				separatorIndex = buffer.indexOf("\n\n");
			}
		}
		// Flush any trailing buffered frame (stream closed without final \n\n).
		if (!done && buffer.trim()) {
			const frame = parseFrame(buffer);
			if (frame) handleFrame(conversationId, run, frame);
		}

		if (run.cancelled) return "cancelled";
		return resolveObservedOutcome(run) ?? "empty";
	} catch (error) {
		if (
			run.cancelled ||
			(error instanceof Error && error.name === "AbortError")
		) {
			return "cancelled";
		}
		// Soft-end follow-up (adversarial review, HIGH): a terminal frame we
		// ALREADY applied must survive a late transport failure. Previously this
		// returned "empty" unconditionally, so a `no_reply` (or handoff, or
		// committed draft) followed by a non-abort read/fetch error walked leg 2
		// and the non-stream fallback — manufacturing a draft after GBCA had
		// deliberately declined to write one. Honour the observed outcome first;
		// only a genuinely empty attempt falls through to retry/fallback.
		return resolveObservedOutcome(run) ?? "empty";
	} finally {
		run.abort = null;
		// Ensure any partial streamed text pending on the coalesce timer is
		// visible (and no dangling timer survives the attempt).
		flushDeltaText(conversationId, run);
	}
};

// The deterministic NON-STREAM fallback. Calls the one-shot draft-run proxy
// (which calls GBCA's /api/agent/draft-run) and surfaces any usable draft.
const runNonStreamFallback = async (
	conversationId: string,
	run: RunController,
	{ inboundMessageId: inbound, operatorInstructions }: StartArgs,
): Promise<StreamAttemptOutcome> => {
	const controller = new AbortController();
	run.abort = controller;
	try {
		const response = await fetch(
			`/api/inbox/conversations/${encodeURIComponent(conversationId)}/gb-agent/draft-run`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				signal: controller.signal,
				body: JSON.stringify({
					inboundMessageId: inbound,
					mode: "draft_with_me",
					...(operatorInstructions ? { operatorInstructions } : {}),
				}),
			},
		);
		if (!response.ok) return "empty";
		const json: unknown = await response.json().catch(() => null);
		if (!isRecord(json)) return "empty";
		const draft = isRecord(json.draft) ? json.draft : undefined;
		const body = draft ? asString(draft.body) : undefined;
		if (run.cancelled) return "cancelled";
		if (json.status === "draft_created" && body) {
			commitDraftBody(conversationId, run, body);
			return outcomeOrCancelled(run, "draft");
		}
		const reason =
			asString(json.handoffReason) ??
			(typeof json.status === "string" ? json.status : null);
		if (reason && json.status === "human_review") {
			if (run.cancelled) return "cancelled";
			setRun(conversationId, {
				handoffReason: reason,
				terminalDisposition: "human_review",
			});
			return "human_review";
		}
		// Soft-end (PR B): the non-stream leg can also resolve to an intentional
		// silence. That is terminal SUCCESS — NOT "empty" (which would settle the
		// run as status:"error" and fire onDraftError at the operator).
		if (json.status === "no_reply") {
			if (run.cancelled) return "cancelled";
			const noReplyReason = isRecord(json.noReply)
				? asString(json.noReply.reason)
				: undefined;
			setRun(conversationId, {
				terminalDisposition: "no_reply",
				...(noReplyReason ? { noReplyReason } : {}),
				handoffReason: null,
			});
			run.noReply = true;
			return "no_reply";
		}
		return outcomeOrCancelled(run, "empty");
	} catch (error) {
		if (
			run.cancelled ||
			(error instanceof Error && error.name === "AbortError")
		) {
			return "cancelled";
		}
		return "empty";
	} finally {
		run.abort = null;
	}
};

// Apply a chain outcome to the terminal run state.
const settle = (
	conversationId: string,
	outcome: StreamAttemptOutcome,
): void => {
	// BORD-998: if pause/operator cancel already won, do not let a late
	// draft/handoff/empty promote the run out of cancelled.
	const current = useGbAgentDraftRunsStore.getState().runs[conversationId];
	if (current?.status === "cancelled" || current?.phase === "cancelled") {
		setRun(conversationId, { status: "cancelled", phase: "cancelled" });
		return;
	}
	switch (outcome) {
		case "draft":
			setRun(conversationId, {
				status: "final",
				phase: "ready",
				terminalDisposition: "draft",
			});
			return;
		case "human_review":
			// Amber operator handoff. `phase: "failed"` is the historical signal the
			// inbox surfaces amber on; kept for compatibility, but the authoritative
			// meaning now lives in terminalDisposition.
			setRun(conversationId, {
				status: "final",
				phase: "failed",
				terminalDisposition: "human_review",
			});
			return;
		case "no_reply":
			// Soft-end (PR B): quiet terminal SUCCESS. status "final" so nothing
			// treats the run as broken; phase "no_reply" so no consumer keyed on
			// "failed" (amber/red) or "ready" (green draft) lights up.
			setRun(conversationId, {
				status: "final",
				phase: "no_reply",
				terminalDisposition: "no_reply",
				handoffReason: null,
			});
			return;
		case "cancelled":
			setRun(conversationId, { status: "cancelled", phase: "cancelled" });
			return;
		default:
			setRun(conversationId, {
				status: "error",
				phase: "failed",
				terminalDisposition: "failed",
			});
	}
};

// Terminal outcomes that must never be retried or fallen back over.
const isTerminalOutcome = (outcome: StreamAttemptOutcome): boolean =>
	outcome === "draft" ||
	outcome === "human_review" ||
	outcome === "no_reply" ||
	outcome === "cancelled";

// Timing knobs for the fallback chain. Production never reassigns them; they
// are exported so tests can skip the real inter-leg wait instead of sleeping
// for 1.5-4.5 s per retry.
export const draftStreamTiming = {
	// Leg 2 backoff: a 1.5-4.5 s jittered wait (see runOrchestration).
	retryBackoffMs: (): number => 1500 + Math.floor(Math.random() * 3000),
};

// Drive a full run (the 3-leg fallback chain) for a conversation. This is
// module-level so it keeps running after the React hook unmounts.
const runOrchestration = async (
	conversationId: string,
	run: RunController,
	args: StartArgs,
): Promise<void> => {
	// Leg 1: first stream attempt.
	let outcome = await runStreamAttempt(conversationId, run, args);
	if (isTerminalOutcome(outcome)) {
		settle(conversationId, outcome);
		return;
	}

	// Leg 2: retry the stream ONCE, after a short jittered backoff. The most
	// common transient failure under campaign burst is GBCA's rate limiter
	// (429) — an immediate retry would likely land in the same 1-minute
	// window. A 1.5-4.5s jittered wait lets the burst drain and de-syncs many
	// workers retrying at once (thundering-herd avoidance).
	setRun(conversationId, { phase: "retrying", status: "streaming" });
	await new Promise((resolve) =>
		setTimeout(resolve, draftStreamTiming.retryBackoffMs()),
	);
	if (run.cancelled) {
		settle(conversationId, "cancelled");
		return;
	}
	outcome = await runStreamAttempt(conversationId, run, args);
	if (isTerminalOutcome(outcome)) {
		settle(conversationId, outcome);
		return;
	}

	// Leg 3: deterministic non-stream fallback.
	setRun(conversationId, { phase: "falling_back", status: "streaming" });
	outcome = await runNonStreamFallback(conversationId, run, args);
	if (outcome === "draft") setRun(conversationId, { usedFallback: true });
	settle(conversationId, outcome);
};

// ─────────────────────────────────────────────────────────────────────────────
// Module-level cancel (no React hook needed).
//
// Requirement: the moment a human operator starts typing in the composer of an
// OPEN conversation, any in-flight GB-Agent draft generation for that
// conversation must stop — otherwise the operator writes their own reply while
// the agent is still generating one, and the two collide ("split-brain").
//
// This aborts the run's in-flight fetch and marks it cancelled, but ONLY when a
// run is actually STREAMING. A run that has already settled (final / ready /
// error / cancelled) is left untouched, so an operator editing a staged draft
// does NOT wipe the run state. Returns true when it actually cancelled an
// in-flight run.
// ─────────────────────────────────────────────────────────────────────────────
export const cancelGbAgentDraftRun = (conversationId: string): boolean => {
	const current = useGbAgentDraftRunsStore.getState().runs[conversationId];
	if (!current || current.status !== "streaming") return false;
	const controller = runRegistry.get(conversationId);
	if (controller) {
		controller.cancelled = true;
		if (controller.deltaFlushTimer !== null) {
			clearTimeout(controller.deltaFlushTimer);
			controller.deltaFlushTimer = null;
		}
		controller.abort?.abort();
	}
	setRun(conversationId, { status: "cancelled", phase: "cancelled" });
	return true;
};

export const useGbAgentDraftStream = ({
	conversationId,
	autoInsert = true,
}: {
	readonly conversationId: string;
	// BORD-740 (Mode B): when false, a draft_created final does NOT auto-write
	// the composer. The body stays in `finalDraftText` and the caller drops it
	// into the composer explicitly via `dropIntoComposer()`. Defaults to true so
	// any existing auto-insert caller keeps its current behaviour.
	readonly autoInsert?: boolean;
}) => {
	// Read THIS conversation's slice from the global per-conversation store so
	// the returned values stay identical to the previous useState-backed shape.
	const run =
		useGbAgentDraftRunsStore((state) => state.runs[conversationId]) ?? IDLE_RUN;

	const cancel = useCallback(() => {
		const controller = runRegistry.get(conversationId);
		if (controller) {
			controller.cancelled = true;
			controller.abort?.abort();
		}
		// The explicit operator action is terminal even if no attempt is
		// currently in-flight (e.g. during the inter-leg backoff sleep).
		setRun(conversationId, { status: "cancelled", phase: "cancelled" });
	}, [conversationId]);

	// BORD-740 (Mode B): explicit "Drop into composer". Idempotent — once the
	// body is in the composer we never write it again. Preserves the BORD-737
	// composer write path (setDraft) so the amber/never-overwrite invariants the
	// store enforces still apply.
	const dropIntoComposer = useCallback(() => {
		const controller = runRegistry.get(conversationId);
		if (!controller || controller.dropped) return false;
		const current =
			useGbAgentDraftRunsStore.getState().runs[conversationId] ?? IDLE_RUN;
		const body =
			asString(controller.draftText) ?? asString(current.finalDraftText);
		if (!body) return false;
		controller.dropped = true;
		useInboxStore.getState().setDraft(conversationId, body);
		return true;
	}, [conversationId]);

	const start = useCallback(
		async ({ inboundMessageId: inbound, operatorInstructions }: StartArgs) => {
			// A NEW run supersedes any still-running one for the SAME
			// conversation: abort it, then reset both the rendered state and the
			// run machinery.
			const existing = runRegistry.get(conversationId);
			if (existing) {
				existing.cancelled = true;
				existing.abort?.abort();
			}
			resetRun(conversationId);
			const run = freshController(autoInsert);
			runRegistry.set(conversationId, run);

			// A fresh per-run session id used to dedupe artifact persistence.
			const newSessionId =
				typeof crypto !== "undefined" && "randomUUID" in crypto
					? crypto.randomUUID()
					: `dwm-${Date.now()}-${Math.random().toString(36).slice(2)}`;
			setRun(conversationId, {
				inboundMessageId: inbound,
				sessionId: newSessionId,
				status: "streaming",
				phase: "thinking",
			});

			await runOrchestration(conversationId, run, {
				inboundMessageId: inbound,
				operatorInstructions,
			});
		},
		[autoInsert, conversationId],
	);

	return {
		status: run.status,
		phase: run.phase,
		usedFallback: run.usedFallback,
		traceEvents: run.traceEvents,
		finalDraftText: run.finalDraftText,
		handoffReason: run.handoffReason,
		terminalDisposition: run.terminalDisposition,
		noReplyReason: run.noReplyReason,
		lastError: run.lastError,
		inboundMessageId: run.inboundMessageId,
		sessionId: run.sessionId,
		start,
		cancel,
		dropIntoComposer,
	};
};
