"use client";
import { useCallback, useEffect, useRef, useState } from "react";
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
// ─────────────────────────────────────────────────────────────────────────────

export type GbAgentDraftStreamStatus =
	| "idle"
	| "streaming"
	| "final"
	| "error"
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
};

type ErrorFrame = {
	readonly type: "error";
	readonly message?: unknown;
	readonly recoverable?: unknown;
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
	const [status, setStatus] = useState<GbAgentDraftStreamStatus>("idle");
	const [traceEvents, setTraceEvents] = useState<GbAgentTraceEvent[]>([]);
	const [finalDraftText, setFinalDraftText] = useState("");
	const [handoffReason, setHandoffReason] = useState<string | null>(null);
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

	const reset = useCallback(() => {
		setTraceEvents([]);
		setFinalDraftText("");
		setHandoffReason(null);
		draftTextRef.current = "";
		cancelledRef.current = false;
		droppedRef.current = false;
	}, []);

	const cancel = useCallback(() => {
		cancelledRef.current = true;
		abortRef.current?.abort();
	}, []);

	// BORD-740 (Mode B): explicit "Drop into composer". Idempotent — once the
	// body is in the composer we never write it again. Preserves the BORD-737
	// composer write path (setDraft) so the amber/never-overwrite invariants the
	// store enforces still apply.
	const dropIntoComposer = useCallback(() => {
		if (droppedRef.current) return false;
		const body = asString(draftTextRef.current) ?? asString(finalDraftText);
		if (!body) return false;
		droppedRef.current = true;
		useInboxStore.getState().setDraft(conversationId, body);
		return true;
	}, [conversationId, finalDraftText]);

	const commitFinal = useCallback(
		(frame: FinalFrame) => {
			const draftBody = asString(frame.response?.draft?.body);
			const usableBody = draftBody ?? asString(draftTextRef.current);
			if (frame.status === "draft_created" && usableBody) {
				// The authoritative final draft body wins over any partial/stale
				// deltas and never includes trace text.
				setFinalDraftText(usableBody);
				draftTextRef.current = usableBody;
				// COMPOSER write is gated by autoInsert. Mode A (autoInsert=true)
				// keeps the historical behaviour; Mode B (autoInsert=false) leaves
				// the body in the panel until the operator clicks "Drop into
				// composer", which calls dropIntoComposer().
				if (autoInsert) {
					droppedRef.current = true;
					useInboxStore.getState().setDraft(conversationId, usableBody);
				}
				setStatus("final");
				return;
			}
			// human_review / no_reply / error / no usable draft → handoff, no composer.
			const reason =
				asString(frame.handoffReason) ??
				(typeof frame.status === "string" ? frame.status : null);
			setHandoffReason(reason);
			setStatus("final");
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
					commitFinal(frame);
					return false;
				}
				case "error": {
					setStatus("error");
					return false;
				}
				case "done": {
					return true;
				}
				default:
					return false;
			}
		},
		[commitFinal],
	);

	const start = useCallback(
		async ({ inboundMessageId, operatorInstructions }: StartArgs) => {
			reset();
			setInboundMessageId(inboundMessageId);
			// A fresh per-run session id used to dedupe artifact persistence.
			setSessionId(
				typeof crypto !== "undefined" && "randomUUID" in crypto
					? crypto.randomUUID()
					: `dwm-${Date.now()}-${Math.random().toString(36).slice(2)}`,
			);
			setStatus("streaming");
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
							inboundMessageId,
							mode: "draft_with_me",
							...(operatorInstructions ? { operatorInstructions } : {}),
						}),
					},
				);

				if (!response.ok || !response.body) {
					setStatus("error");
					return;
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
				// The UI may only claim "ready in composer" after an explicit
				// final/draft_created frame has committed a body. A closed stream with
				// only trace/delta/done frames is an upstream/proxy failure, not a ready
				// draft — otherwise operators see "Draft ready in composer" while the
				// composer stays empty.
				setStatus((prev) =>
					prev === "streaming" || prev === "idle" ? "error" : prev,
				);
			} catch (error) {
				if (
					cancelledRef.current ||
					(error instanceof Error && error.name === "AbortError")
				) {
					setStatus("cancelled");
					return;
				}
				setStatus("error");
			} finally {
				abortRef.current = null;
			}
		},
		[conversationId, handleFrame, reset],
	);

	// Reset everything when the operator switches conversations; abort in-flight.
	useEffect(() => {
		return () => {
			abortRef.current?.abort();
		};
	}, []);

	return {
		status,
		traceEvents,
		finalDraftText,
		handoffReason,
		inboundMessageId,
		sessionId,
		start,
		cancel,
		dropIntoComposer,
	};
};
