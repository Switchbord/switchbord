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
<<<<<<< HEAD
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
=======
// BORD-740 belt-and-suspenders fallback chain:
//   A run is a chain of attempts. When a stream attempt ends with a terminal
//   `error` frame, an empty/whitespace `final` body, or closes without ever
//   committing a usable draft, the hook AUTOMATICALLY:
>>>>>>> bord-818-proactive-draft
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
export type GbAgentDraftPhase =
	| "idle"
	| "thinking"
	| "retrying"
	| "falling_back"
	| "ready"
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
	readonly reviewRecommended?: unknown;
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
//   - "handoff": a final frame asked for human review (terminal, no fallback).
//   - "empty": stream closed / errored without a usable draft (retry/fallback).
//   - "cancelled": the operator aborted (terminal, no fallback).
type StreamAttemptOutcome = "draft" | "handoff" | "empty" | "cancelled";

<<<<<<< HEAD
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
	draftText: string;
	autoInsert: boolean;
};

const runRegistry = new Map<string, RunController>();

const freshController = (autoInsert: boolean): RunController => ({
	abort: null,
	cancelled: false,
	dropped: false,
	committedDraft: false,
	handoffRequested: false,
	draftText: "",
	autoInsert,
});

const setRun = (
	conversationId: string,
	patch: Partial<GbAgentDraftRunState>,
): void => useGbAgentDraftRunsStore.getState().setRun(conversationId, patch);

const resetRun = (conversationId: string): void =>
	useGbAgentDraftRunsStore.getState().resetRun(conversationId);

// Commit a usable draft body (from a stream `final` or the non-stream
// fallback) into run state and, when autoInsert is on, the composer.
const commitDraftBody = (
	conversationId: string,
	run: RunController,
	body: string,
): void => {
	setRun(conversationId, { finalDraftText: body });
	run.draftText = body;
	run.committedDraft = true;
	if (run.autoInsert) {
		run.dropped = true;
		useInboxStore.getState().setDraft(conversationId, body);
	}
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
				setRun(conversationId, { finalDraftText: run.draftText });
			}
			return false;
		}
		case "final": {
			const draftBody = asString(frame.response?.draft?.body);
			const usableBody = draftBody ?? asString(run.draftText);
			if (frame.status === "draft_created" && usableBody) {
				// The authoritative final draft body wins over any partial/stale
				// deltas and never includes trace text.
				commitDraftBody(conversationId, run, usableBody);
			} else {
				// human_review / no_reply / no usable draft → record the handoff
				// reason; the orchestrator decides whether to fall back.
				const reason =
					asString(frame.handoffReason) ??
					(typeof frame.status === "string" ? frame.status : null);
				setRun(conversationId, { handoffReason: reason });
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
	setRun(conversationId, { handoffReason: null });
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

		if (run.committedDraft) return "draft";
		// A final frame that explicitly requested human review is terminal —
		// we never fall back over an intentional handoff.
		if (run.handoffRequested) return "handoff";
		// A closed stream with only trace/delta/done frames (or an `error`
		// frame) is an upstream/proxy failure, not a ready draft.
		return "empty";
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
		if (json.status === "draft_created" && body) {
			commitDraftBody(conversationId, run, body);
			return "draft";
		}
		const reason =
			asString(json.handoffReason) ??
			(typeof json.status === "string" ? json.status : null);
		if (reason && json.status === "human_review") {
			setRun(conversationId, { handoffReason: reason });
			return "handoff";
		}
		return "empty";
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
	switch (outcome) {
		case "draft":
			setRun(conversationId, { status: "final", phase: "ready" });
			return;
		case "handoff":
			setRun(conversationId, { status: "final", phase: "failed" });
			return;
		case "cancelled":
			setRun(conversationId, { status: "cancelled", phase: "cancelled" });
			return;
		default:
			setRun(conversationId, { status: "error", phase: "failed" });
	}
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
	if (outcome === "draft" || outcome === "handoff" || outcome === "cancelled") {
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
		setTimeout(resolve, 1500 + Math.floor(Math.random() * 3000)),
	);
	if (run.cancelled) {
		settle(conversationId, "cancelled");
		return;
	}
	outcome = await runStreamAttempt(conversationId, run, args);
	if (outcome === "draft" || outcome === "handoff" || outcome === "cancelled") {
		settle(conversationId, outcome);
		return;
	}

	// Leg 3: deterministic non-stream fallback.
	setRun(conversationId, { phase: "falling_back", status: "streaming" });
	outcome = await runNonStreamFallback(conversationId, run, args);
	if (outcome === "draft") setRun(conversationId, { usedFallback: true });
	settle(conversationId, outcome);
};

=======
>>>>>>> bord-818-proactive-draft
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
<<<<<<< HEAD
	// Read THIS conversation's slice from the global per-conversation store so
	// the returned values stay identical to the previous useState-backed shape.
	const run =
		useGbAgentDraftRunsStore((state) => state.runs[conversationId]) ?? IDLE_RUN;
=======
	const [status, setStatus] = useState<GbAgentDraftStreamStatus>("idle");
	const [phase, setPhase] = useState<GbAgentDraftPhase>("idle");
	const [traceEvents, setTraceEvents] = useState<GbAgentTraceEvent[]>([]);
	const [finalDraftText, setFinalDraftText] = useState("");
	const [handoffReason, setHandoffReason] = useState<string | null>(null);
	// BORD-740: surfaced so the panel can show that the deterministic fallback
	// (non-stream draft-run) ultimately produced the staged draft.
	const [usedFallback, setUsedFallback] = useState(false);
	// BORD-740: the inbound message id + a per-run session id, surfaced so the
	// panel can persist artifacts against the right inbound + dedupe re-posts.
	const [inboundMessageId, setInboundMessageId] = useState<string | null>(null);
	const [sessionId, setSessionId] = useState<string | null>(null);
	const abortRef = useRef<AbortController | null>(null);
	// Accumulate deltas in a ref so the final handler reads a coherent value
	// regardless of React state batching.
	const draftTextRef = useRef("");
	const cancelledRef = useRef(false);
	// Whether the final body has already landed in the composer (auto-insert or
	// an explicit drop) — guards against double-insert.
	const droppedRef = useRef(false);
	// Set true the moment a stream attempt commits a usable draft body, so the
	// orchestrator can tell a "ready" close from an "empty" close.
	const committedDraftRef = useRef(false);
	// Set true when a stream `final` frame explicitly requested human review, so
	// the orchestrator never falls back over an intentional handoff. Read
	// synchronously within the same attempt (state updates are async).
	const handoffRequestedRef = useRef(false);

	const reset = useCallback(() => {
		setTraceEvents([]);
		setFinalDraftText("");
		setHandoffReason(null);
		setUsedFallback(false);
		draftTextRef.current = "";
		cancelledRef.current = false;
		droppedRef.current = false;
		committedDraftRef.current = false;
		handoffRequestedRef.current = false;
	}, []);
>>>>>>> bord-818-proactive-draft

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
<<<<<<< HEAD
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
=======
		if (droppedRef.current) return false;
		const body = asString(draftTextRef.current) ?? asString(finalDraftText);
		if (!body) return false;
		droppedRef.current = true;
		useInboxStore.getState().setDraft(conversationId, body);
		return true;
	}, [conversationId, finalDraftText]);

	// Commit a usable draft body (from a stream `final` or the non-stream
	// fallback) into hook state and, when autoInsert is on, the composer.
	const commitDraftBody = useCallback(
		(body: string) => {
			setFinalDraftText(body);
			draftTextRef.current = body;
			committedDraftRef.current = true;
			if (autoInsert) {
				droppedRef.current = true;
				useInboxStore.getState().setDraft(conversationId, body);
			}
		},
		[autoInsert, conversationId],
	);

	const handleFrame = useCallback(
		(frame: StreamFrame): boolean => {
			switch (frame.type) {
				case "trace": {
					const trace = normalizeTrace(frame);
					if (trace) setTraceEvents((prev) => [...prev, trace]);
					return false;
				}
				case "draft_delta": {
					const text = typeof frame.text === "string" ? frame.text : "";
					if (text) {
						draftTextRef.current += text;
						setFinalDraftText(draftTextRef.current);
					}
					return false;
				}
				case "final": {
					const draftBody = asString(frame.response?.draft?.body);
					const usableBody = draftBody ?? asString(draftTextRef.current);
					if (frame.status === "draft_created" && usableBody) {
						// The authoritative final draft body wins over any partial/stale
						// deltas and never includes trace text.
						commitDraftBody(usableBody);
						// Step 6: when the coherence pass flagged reviewRecommended but
						// safety checks passed (draft_created), surface the advisory flag
						// WITHOUT blocking the draft. The UI can show a "review
						// recommended" indicator alongside the populated composer.
						if (frame.reviewRecommended === true) {
							setHandoffReason("review_recommended");
						}
					} else if (frame.status === "human_review" && draftBody) {
						// BORD-740 Step 4: when the model returns human_review but DID
						// generate a draft body (in response.draft.body), commit it to
						// the composer so the operator has something to edit — but
						// still set the handoff reason so the UI shows a "review
						// needed" indicator. The draft is only staged (setDraft),
						// never auto-sent. We use the explicit response draft body
						// here (NOT the delta fallback) so partial/stale deltas alone
						// never trigger a composer write on human_review.
						commitDraftBody(draftBody);
						const reason =
							asString(frame.handoffReason) ??
							(typeof frame.status === "string" ? frame.status : null);
						setHandoffReason(reason);
						handoffRequestedRef.current = true;
					} else {
						// no_reply / human_review without a draft body / no usable
						// draft → record the handoff reason; the orchestrator decides
						// whether to fall back.
						const reason =
							asString(frame.handoffReason) ??
							(typeof frame.status === "string" ? frame.status : null);
						setHandoffReason(reason);
						handoffRequestedRef.current = true;
					}
					return false;
				}
				case "error": {
					// A terminal error frame leaves no usable draft; the orchestrator
					// will retry / fall back.
					return false;
				}
				case "done": {
					return true;
				}
				default:
					return false;
			}
		},
		[commitDraftBody],
	);

	// Run a SINGLE stream attempt. Resolves with the attempt outcome so the
	// orchestrator can drive retry / fallback. Never sets a terminal status
	// itself (the orchestrator owns that), so partial attempts don't flicker the
	// composer/UI between legs of the chain.
	const runStreamAttempt = useCallback(
		async ({
			inboundMessageId: inbound,
			operatorInstructions,
		}: StartArgs): Promise<StreamAttemptOutcome> => {
			draftTextRef.current = "";
			committedDraftRef.current = false;
			handoffRequestedRef.current = false;
			setHandoffReason(null);
			const controller = new AbortController();
			abortRef.current = controller;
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
						if (frame && handleFrame(frame)) {
							done = true;
							break;
						}
						separatorIndex = buffer.indexOf("\n\n");
					}
				}
				// Flush any trailing buffered frame (stream closed without final \n\n).
				if (!done && buffer.trim()) {
					const frame = parseFrame(buffer);
					if (frame) handleFrame(frame);
				}

				// BORD-740 Step 4: a final frame that explicitly requested human
				// review is terminal — we never fall back over an intentional
				// handoff. This check MUST come before the committedDraftRef check,
				// because a human_review frame may have committed a draft body to
				// the composer (for the operator to edit) while still being a
				// handoff (the UI shows "review needed").
				if (handoffRequestedRef.current) return "handoff";
				if (committedDraftRef.current) return "draft";
				// A closed stream with only trace/delta/done frames (or an `error`
				// frame) is an upstream/proxy failure, not a ready draft.
				return "empty";
			} catch (error) {
				if (
					cancelledRef.current ||
					(error instanceof Error && error.name === "AbortError")
				) {
					return "cancelled";
				}
				return "empty";
			} finally {
				abortRef.current = null;
>>>>>>> bord-818-proactive-draft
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
<<<<<<< HEAD
		[autoInsert, conversationId],
	);

	return {
		status: run.status,
		phase: run.phase,
		usedFallback: run.usedFallback,
		traceEvents: run.traceEvents,
		finalDraftText: run.finalDraftText,
		handoffReason: run.handoffReason,
		inboundMessageId: run.inboundMessageId,
		sessionId: run.sessionId,
=======
		[conversationId, handleFrame],
	);

	// The deterministic NON-STREAM fallback. Calls the one-shot draft-run proxy
	// (which calls GBCA's /api/agent/draft-run) and surfaces any usable draft.
	const runNonStreamFallback = useCallback(
		async ({
			inboundMessageId: inbound,
			operatorInstructions,
		}: StartArgs): Promise<StreamAttemptOutcome> => {
			const controller = new AbortController();
			abortRef.current = controller;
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
				if (json.status === "draft_created" && body) {
					commitDraftBody(body);
					return "draft";
				}
				const reason =
					asString(json.handoffReason) ??
					(typeof json.status === "string" ? json.status : null);
				if (json.status === "human_review") {
					// BORD-740 Step 4: if the non-stream fallback also returns
					// human_review but has a usable draft body, commit it so the
					// operator has something to edit while still seeing the review
					// indicator. The draft is staged only, never auto-sent.
					if (body) commitDraftBody(body);
					if (reason) setHandoffReason(reason);
					return "handoff";
				}
				if (reason) setHandoffReason(reason);
				return "empty";
			} catch (error) {
				if (
					cancelledRef.current ||
					(error instanceof Error && error.name === "AbortError")
				) {
					return "cancelled";
				}
				return "empty";
			} finally {
				abortRef.current = null;
			}
		},
		[commitDraftBody, conversationId],
	);

	// Apply a chain outcome to the terminal hook state.
	const settle = useCallback((outcome: StreamAttemptOutcome) => {
		switch (outcome) {
			case "draft":
				setStatus("final");
				setPhase("ready");
				return;
			case "handoff":
				setStatus("final");
				setPhase("failed");
				return;
			case "cancelled":
				setStatus("cancelled");
				setPhase("cancelled");
				return;
			default:
				setStatus("error");
				setPhase("failed");
		}
	}, []);

	const start = useCallback(
		async ({ inboundMessageId: inbound, operatorInstructions }: StartArgs) => {
			reset();
			setInboundMessageId(inbound);
			// A fresh per-run session id used to dedupe artifact persistence.
			setSessionId(
				typeof crypto !== "undefined" && "randomUUID" in crypto
					? crypto.randomUUID()
					: `dwm-${Date.now()}-${Math.random().toString(36).slice(2)}`,
			);
			setStatus("streaming");
			setPhase("thinking");

			const args = { inboundMessageId: inbound, operatorInstructions };

			// Leg 1: first stream attempt.
			let outcome = await runStreamAttempt(args);
			if (
				outcome === "draft" ||
				outcome === "handoff" ||
				outcome === "cancelled"
			) {
				settle(outcome);
				return;
			}

			// Leg 2: retry the stream ONCE, after a short jittered backoff. The most
			// common transient failure under campaign burst is GBCA's rate limiter
			// (429) — an immediate retry would likely land in the same 1-minute
			// window. A 1.5-4.5s jittered wait lets the burst drain and de-syncs many
			// workers retrying at once (thundering-herd avoidance).
			setPhase("retrying");
			setStatus("streaming");
			await new Promise((resolve) =>
				setTimeout(resolve, 1500 + Math.floor(Math.random() * 3000)),
			);
			if (cancelledRef.current) {
				settle("cancelled");
				return;
			}
			outcome = await runStreamAttempt(args);
			if (
				outcome === "draft" ||
				outcome === "handoff" ||
				outcome === "cancelled"
			) {
				settle(outcome);
				return;
			}

			// Leg 3: deterministic non-stream fallback.
			setPhase("falling_back");
			setStatus("streaming");
			outcome = await runNonStreamFallback(args);
			if (outcome === "draft") setUsedFallback(true);
			settle(outcome);
		},
		[reset, runNonStreamFallback, runStreamAttempt, settle],
	);

	// Reset everything when the operator switches conversations; abort in-flight.
	useEffect(() => {
		return () => {
			// Mark cancelled FIRST so the orchestrator's post-backoff guard
			// (and the attempt loops) bail instead of firing a fresh stream attempt
			// or the expensive non-stream generation fallback for an abandoned panel.
			// During the inter-leg backoff sleep abortRef is already null, so abort()
			// alone would be a no-op and the chain would continue post-unmount.
			cancelledRef.current = true;
			abortRef.current?.abort();
		};
	}, []);

	return {
		status,
		phase,
		usedFallback,
		traceEvents,
		finalDraftText,
		handoffReason,
		inboundMessageId,
		sessionId,
>>>>>>> bord-818-proactive-draft
		start,
		cancel,
		dropIntoComposer,
	};
};
