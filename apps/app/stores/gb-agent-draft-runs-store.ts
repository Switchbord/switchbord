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
	readonly inboundMessageId: string | null;
	readonly sessionId: string | null;
	// Most recent error observed on this run (null until one fires). Persisted
	// so the Copy-chat export can carry it for on-the-fly issue review.
	readonly lastError: GbAgentDraftRunError | null;
};

// The idle defaults a run starts (and resets) to.
export const IDLE_RUN: GbAgentDraftRunState = {
	status: "idle",
	phase: "idle",
	usedFallback: false,
	traceEvents: [],
	finalDraftText: "",
	handoffReason: null,
	inboundMessageId: null,
	sessionId: null,
	lastError: null,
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
