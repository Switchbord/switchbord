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
}: {
	readonly conversationId: string;
}) => {
	const [status, setStatus] = useState<GbAgentDraftStreamStatus>("idle");
	const [traceEvents, setTraceEvents] = useState<GbAgentTraceEvent[]>([]);
	const [finalDraftText, setFinalDraftText] = useState("");
	const [handoffReason, setHandoffReason] = useState<string | null>(null);
	const abortRef = useRef<AbortController | null>(null);
	// Accumulate deltas in a ref so the final handler reads a coherent value
	// regardless of React state batching.
	const draftTextRef = useRef("");
	const cancelledRef = useRef(false);
	// Tracks whether any trace frame arrived — used to distinguish a mid-flight close
	// (recoverable → handoff) from a truly empty stream (hard error) on close-without-final.
	const traceSeenRef = useRef(false);

	const reset = useCallback(() => {
		setTraceEvents([]);
		setFinalDraftText("");
		setHandoffReason(null);
		draftTextRef.current = "";
		cancelledRef.current = false;
		traceSeenRef.current = false;
	}, []);

	const cancel = useCallback(() => {
		cancelledRef.current = true;
		abortRef.current?.abort();
	}, []);

	const commitFinal = useCallback(
		(frame: FinalFrame) => {
			const draftBody = asString(frame.response?.draft?.body);
			const usableBody = draftBody ?? asString(draftTextRef.current);
			if (frame.status === "draft_created" && usableBody) {
				// COMPOSER ONLY. The authoritative final draft body wins over
				// any partial/stale deltas and never includes trace text.
				useInboxStore.getState().setDraft(conversationId, usableBody);
				setFinalDraftText(usableBody);
				draftTextRef.current = usableBody;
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
		[conversationId],
	);

	const handleFrame = useCallback(
		(frame: StreamFrame): boolean => {
			switch (frame.type) {
				case "trace": {
					const trace = normalizeTrace(frame);
					if (trace) {
						traceSeenRef.current = true;
						setTraceEvents((prev) => [...prev, trace]);
					}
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
				// composer stays empty. Defense-in-depth: the proxy now synthesizes a
				// human_review handoff on close-without-final, so this branch should rarely
				// fire — but if a stream still closes mid-flight after we saw trace/delta
				// activity, surface it as a HANDOFF ("routed to you"), not a hard error,
				// rather than leaving the operator with a bare "failed" on a recoverable
				// timeout. A truly empty stream (no frames at all) stays an error.
				setStatus((prev) => {
					if (prev !== "streaming" && prev !== "idle") return prev;
					const sawActivity =
						traceSeenRef.current || draftTextRef.current.length > 0;
					if (sawActivity) {
						setHandoffReason((r) => r ?? "draft_stream_incomplete");
						return "final";
					}
					return "error";
				});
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
		start,
		cancel,
	};
};
