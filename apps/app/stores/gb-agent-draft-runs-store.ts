"use client";
import { create } from "zustand";
import type {
	GbAgentDraftPhase,
	GbAgentDraftStreamStatus,
	GbAgentTraceEvent,
} from "@/hooks/use-gb-agent-draft-stream";

// ─────────────────────────────────────────────────────────────────────────────
// gb-agent-draft-runs-store
//
// A runtime-only (NO persist) Zustand store holding the GB-Agent "Draft with
// me" run state KEYED BY conversationId. The streaming hook writes its run
// state here so a run SURVIVES the operator switching conversations (the
// trigger component is mounted per-selected-conversation and would otherwise
// abort the in-flight generation on unmount). Other components can subscribe to
// a conversation's slice to render its status/phase/draft independently — like
// a playground where each chat generates on its own track.
// ─────────────────────────────────────────────────────────────────────────────

// Re-export the lifecycle types so consumers have a single source of truth and
// don't need to reach back into the hook module.
export type GbAgentDraftRunStatus = GbAgentDraftStreamStatus;
export type { GbAgentDraftPhase, GbAgentTraceEvent };

// The last error surfaced during a run — captured so operators can copy debug
// info off a failed draft (error message / recoverable flag / when it fired)
// without digging through devtools. `recoverable` mirrors the stream error
// frame's flag (true → the chain retried/fell back; false → hard failure).
export type GbAgentDraftRunError = {
	readonly message: string;
	readonly recoverable?: boolean;
	// Content-free upstream failure class (e.g. "AI_APICallError status=429"),
	// forwarded from GBCA's error frame for on-the-fly debugging.
	readonly detail?: string;
	readonly at: string;
};

export type GbAgentDraftRunState = {
	readonly status: GbAgentDraftRunStatus;
	readonly phase: GbAgentDraftPhase;
	readonly usedFallback: boolean;
	readonly traceEvents: GbAgentTraceEvent[];
	readonly finalDraftText: string;
	readonly handoffReason: string | null;
	/**
	 * Soft-end (PR B): the EXPLICIT terminal disposition of the run, so consumers
	 * stop inferring "something went wrong" from the mere presence of
	 * `handoffReason`.
	 *
	 *   - "draft"        → a usable draft is staged (green)
	 *   - "human_review" → operator handoff required (amber, `handoffReason` set)
	 *   - "no_reply"     → GBCA decided no reply is needed (QUIET success; no
	 *                      badge, no error callback, no composer write)
	 *   - "failed"       → generation genuinely failed (red)
	 *   - null           → idle / in-flight / cancelled
	 */
	readonly terminalDisposition:
		| "draft"
		| "human_review"
		| "no_reply"
		| "failed"
		| null;
	/** Closed-enum soft-end reason when GBCA supplied one (else null). */
	readonly noReplyReason: string | null;
	readonly inboundMessageId: string | null;
	readonly sessionId: string | null;
	/**
	 * BORD-922: ISO timestamp captured when the worker broadcast the
	 * `connector_draft_run_started` event for this run.  Used by the
	 * client-side self-timeout (see inbox-workspace) to flip the cell red if
	 * the worker's `failed` broadcast is missed (e.g. realtime drop, app tab
	 * backgrounded).  Null on idle / manual-draft-only states.
	 */
	readonly startedAt: string | null;
	/**
	 * BORD-922: per-call GBCA generation timeout (ms) the WORKER used for this
	 * run.  Carried in the store so the self-timeout knows exactly when to
	 * flip the cell red — it would otherwise need a separate settings fetch.
	 * Null for manual draft-with-me runs (which use the legacy 60s
	 * DRAFT_RUN_TIMEOUT_MS ceiling in the GbAgentDraftRunAction component).
	 */
	readonly timeoutMs: number | null;
	// Most recent error observed on this run (null until one fires). Persisted
	// so the Copy-chat export can carry it for on-the-fly issue review.
	readonly lastError: GbAgentDraftRunError | null;
	// Dedup guards for the trigger component's onDraftReady /
	// onDraftError callbacks, keyed by sessionId. MUST live here (the
	// persistent, module-level, per-conversation store) rather than a
	// component-local useRef: the trigger component unmounts whenever the
	// operator switches away from this conversation's tab (or closes the
	// panel) and remounts fresh when they switch back, which reset a
	// useRef-based guard to null while the run itself (status/finalDraftText/
	// sessionId) was untouched in this store — so a "final" run the operator
	// already dropped into the composer, sent, and cleared re-fired
	// onDraftReady on remount and silently re-wrote the sent text back into
	// the (now-empty) composer, causing accidental double-sends. Set once per
	// sessionId; a NEW run gets a fresh sessionId so it is never blocked.
	readonly readyNotifiedSessionId: string | null;
	readonly errorNotifiedSessionId: string | null;
};

// The idle defaults a run starts (and resets) to.
export const IDLE_RUN: GbAgentDraftRunState = {
	status: "idle",
	phase: "idle",
	usedFallback: false,
	traceEvents: [],
	finalDraftText: "",
	handoffReason: null,
	terminalDisposition: null,
	noReplyReason: null,
	inboundMessageId: null,
	sessionId: null,
	startedAt: null,
	timeoutMs: null,
	lastError: null,
	readyNotifiedSessionId: null,
	errorNotifiedSessionId: null,
};

type GbAgentDraftRunsStore = {
	runs: Record<string, GbAgentDraftRunState>;
	getRun: (conversationId: string) => GbAgentDraftRunState | undefined;
	setRun: (
		conversationId: string,
		patch: Partial<GbAgentDraftRunState>,
	) => void;
	resetRun: (conversationId: string) => void;
};

export const useGbAgentDraftRunsStore = create<GbAgentDraftRunsStore>(
	(set, get) => ({
		runs: {},
		getRun: (conversationId) => get().runs[conversationId],
		setRun: (conversationId, patch) =>
			set((state) => {
				const prev = state.runs[conversationId] ?? IDLE_RUN;
				return {
					runs: { ...state.runs, [conversationId]: { ...prev, ...patch } },
				};
			}),
		resetRun: (conversationId) =>
			set((state) => ({
				runs: { ...state.runs, [conversationId]: IDLE_RUN },
			})),
	}),
);

// Selector helper for consumers that prefer a stable selector fn over an inline
// closure: `useGbAgentDraftRunsStore(selectRun(conversationId))`.
export const selectRun =
	(conversationId: string) =>
	(state: GbAgentDraftRunsStore): GbAgentDraftRunState | undefined =>
		state.runs[conversationId];
