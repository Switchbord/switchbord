import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const setDraftMock = vi.hoisted(() => vi.fn());

vi.mock("@/stores/inbox-store", () => ({
	useInboxStore: {
		getState: () => ({ setDraft: setDraftMock }),
	},
}));

import { act, renderHook, waitFor } from "@testing-library/react";
import {
	IDLE_RUN,
	useGbAgentDraftRunsStore,
} from "@/stores/gb-agent-draft-runs-store";
import {
	cancelGbAgentDraftRun,
	draftStreamTiming,
	useGbAgentDraftStream,
} from "./use-gb-agent-draft-stream";

// The orchestrator waits a real 1.5-4.5 s jittered backoff before its retry
// leg. Tests skip it; the production default is covered at the end of the file.
const defaultRetryBackoffMs = draftStreamTiming.retryBackoffMs;
const retryBackoffMs = vi.fn(() => 0);
beforeEach(() => {
	retryBackoffMs.mockClear();
	draftStreamTiming.retryBackoffMs = retryBackoffMs;
});
afterEach(() => {
	draftStreamTiming.retryBackoffMs = defaultRetryBackoffMs;
});

// Build a ReadableStream that emits the given SSE text chunks then closes.
const sseStream = (chunks: readonly string[]) => {
	const encoder = new TextEncoder();
	let index = 0;
	return new ReadableStream<Uint8Array>({
		pull(controller) {
			if (index < chunks.length) {
				controller.enqueue(encoder.encode(chunks[index]));
				index += 1;
			} else {
				controller.close();
			}
		},
	});
};

const frame = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;

// A stream that emits the given chunks and then FAILS mid-read with a non-abort
// transport error. Models the real-world "terminal frame delivered, then the
// connection dies" case that must not erase an already-observed outcome.
const sseStreamThenError = (chunks: readonly string[]) => {
	const encoder = new TextEncoder();
	let index = 0;
	return new ReadableStream<Uint8Array>({
		pull(controller) {
			if (index < chunks.length) {
				controller.enqueue(encoder.encode(chunks[index]));
				index += 1;
				return;
			}
			controller.error(new Error("network reset mid-stream"));
		},
	});
};

const draftCreatedFinal = (body: string) =>
	frame({
		type: "final",
		status: "draft_created",
		requiresHumanApproval: true,
		response: {
			version: "connector:draft-run-response:v1",
			connectorId: "gb-customer-agent",
			runId: "run-1",
			status: "draft_created",
			draft: {
				body,
				safeToAutoSend: false,
				requiresHumanApproval: true,
			},
			evidence: [{ type: "message", id: "msg-1" }],
		},
	});

const streamResponse = (stream: ReadableStream<Uint8Array>) => ({
	ok: true,
	status: 200,
	body: stream,
});

const stubFetchOnce = (stream: ReadableStream<Uint8Array>) => {
	const fetchMock = vi.fn().mockResolvedValue(streamResponse(stream));
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
};

// A fetch mock that dispatches by URL: the streaming proxy gets the queued
// stream responses (one per attempt), the non-stream draft-run proxy gets the
// queued JSON response. This models the belt-and-suspenders fallback chain.
const stubFallbackFetch = ({
	streamResponses,
	draftRun,
}: {
	streamResponses: ReadableStream<Uint8Array>[];
	draftRun?: { ok: boolean; status?: number; json: unknown };
}) => {
	let streamCall = 0;
	const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
		const url = typeof input === "string" ? input : input.toString();
		if (url.includes("/draft-run")) {
			if (!draftRun) return { ok: false, status: 502, json: async () => ({}) };
			return {
				ok: draftRun.ok,
				status: draftRun.status ?? (draftRun.ok ? 200 : 502),
				json: async () => draftRun.json,
			};
		}
		// draft-stream
		const stream =
			streamResponses[Math.min(streamCall, streamResponses.length - 1)];
		streamCall += 1;
		return streamResponse(stream);
	});
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
};

describe("useGbAgentDraftStream", () => {
	beforeEach(() => {
		setDraftMock.mockReset();
		vi.unstubAllGlobals();
		useGbAgentDraftRunsStore.setState({ runs: {} });
	});

	it("appends draft deltas and sets the composer only on a draft_created final", async () => {
		const stubbed = stubFetchOnce(
			sseStream([
				frame({
					type: "trace",
					label: "Reading conversation",
					detailType: "event",
				}),
				frame({ type: "draft_delta", text: "Hello " }),
				frame({ type: "draft_delta", text: "there" }),
				draftCreatedFinal("Hello there"),
				frame({ type: "done" }),
			]),
		);

		const { result } = renderHook(() =>
			useGbAgentDraftStream({ conversationId: "conv-1" }),
		);

		await act(async () => {
			await result.current.start({ inboundMessageId: "msg-1" });
		});

		await waitFor(() => expect(result.current.status).toBe("final"));
		expect(result.current.phase).toBe("ready");
		expect(result.current.usedFallback).toBe(false);
		expect(result.current.finalDraftText).toBe("Hello there");
		expect(result.current.traceEvents).toHaveLength(1);
		expect(result.current.traceEvents[0]?.label).toBe("Reading conversation");
		// Composer is set exactly once, with the customer-facing reply text.
		expect(setDraftMock).toHaveBeenCalledTimes(1);
		expect(setDraftMock).toHaveBeenCalledWith("conv-1", "Hello there");
		// The proxy endpoint was called, no bearer is constructed client-side.
		expect(stubbed).toHaveBeenCalledWith(
			"/api/inbox/conversations/conv-1/gb-agent/draft-stream",
			expect.objectContaining({ method: "POST" }),
		);
		const init = stubbed.mock.calls[0][1] as RequestInit;
		expect(JSON.stringify(init.headers ?? {})).not.toContain("Authorization");
	});

	it("never writes trace/reasoning frames into the composer and uses the final draft body", async () => {
		stubFetchOnce(
			sseStream([
				frame({
					type: "trace",
					label: "step-start",
					detailType: "decision",
					status: "ok",
				}),
				frame({
					type: "reasoning",
					text: "Ragionamento: Non posso generare direttamente un link...",
				}),
				frame({ type: "draft_delta", text: "Customer reply with stale delta" }),
				draftCreatedFinal("Customer reply"),
				frame({ type: "done" }),
			]),
		);

		const { result } = renderHook(() =>
			useGbAgentDraftStream({ conversationId: "conv-1" }),
		);

		await act(async () => {
			await result.current.start({ inboundMessageId: "msg-1" });
		});

		await waitFor(() => expect(result.current.status).toBe("final"));
		expect(setDraftMock).toHaveBeenCalledTimes(1);
		expect(setDraftMock).toHaveBeenCalledWith("conv-1", "Customer reply");
		expect(result.current.finalDraftText).toBe("Customer reply");
		expect(result.current.finalDraftText).not.toContain("Ragionamento");
		expect(result.current.finalDraftText).not.toContain("Non posso generare");
		expect(result.current.finalDraftText).not.toContain("step-start");
		expect(result.current.traceEvents).toEqual([
			expect.objectContaining({ label: "step-start" }),
		]);
	});

	it("sets a handoffReason and does NOT touch the composer on human_review", async () => {
		stubFetchOnce(
			sseStream([
				frame({ type: "draft_delta", text: "partial" }),
				frame({
					type: "final",
					status: "human_review",
					requiresHumanApproval: true,
					handoffReason: "needs_pricing_confirmation",
					response: {
						version: "connector:draft-run-response:v1",
						connectorId: "gb-customer-agent",
						runId: "run-1",
						status: "human_review",
						evidence: [{ type: "message", id: "msg-1" }],
					},
				}),
				frame({ type: "done" }),
			]),
		);

		const { result } = renderHook(() =>
			useGbAgentDraftStream({ conversationId: "conv-1" }),
		);

		await act(async () => {
			await result.current.start({ inboundMessageId: "msg-1" });
		});

		await waitFor(() => expect(result.current.status).toBe("final"));
		expect(result.current.handoffReason).toBe("needs_pricing_confirmation");
		expect(result.current.phase).toBe("failed");
		expect(setDraftMock).not.toHaveBeenCalled();
	});

	// ── BORD-740 belt-and-suspenders fallback chain ──────────────────────────

	it("retries the stream once and recovers when the first attempt errors", async () => {
		const fetchMock = stubFallbackFetch({
			streamResponses: [
				// Leg 1: terminal error frame, no draft.
				sseStream([
					frame({
						type: "error",
						message: "draft-stream empty response",
						recoverable: true,
					}),
					frame({ type: "done" }),
				]),
				// Leg 2 (retry): succeeds with a usable draft.
				sseStream([
					frame({ type: "draft_delta", text: "Recovered " }),
					draftCreatedFinal("Recovered reply"),
					frame({ type: "done" }),
				]),
			],
		});

		const { result } = renderHook(() =>
			useGbAgentDraftStream({ conversationId: "conv-1" }),
		);

		await act(async () => {
			await result.current.start({ inboundMessageId: "msg-1" });
		});

		await waitFor(() => expect(result.current.status).toBe("final"));
		expect(result.current.phase).toBe("ready");
		expect(result.current.usedFallback).toBe(false);
		expect(result.current.finalDraftText).toBe("Recovered reply");
		expect(setDraftMock).toHaveBeenCalledTimes(1);
		expect(setDraftMock).toHaveBeenCalledWith("conv-1", "Recovered reply");
		// Two stream attempts were made, with one backoff between them.
		const streamCalls = fetchMock.mock.calls.filter((c) =>
			String(c[0]).includes("/draft-stream"),
		);
		expect(streamCalls).toHaveLength(2);
		expect(retryBackoffMs).toHaveBeenCalledTimes(1);
	});

	it("falls back to the non-stream draft-run when both stream attempts come up empty", async () => {
		const fetchMock = stubFallbackFetch({
			streamResponses: [
				sseStream([
					frame({ type: "error", message: "empty", recoverable: true }),
					frame({ type: "done" }),
				]),
				sseStream([
					frame({ type: "error", message: "empty", recoverable: true }),
					frame({ type: "done" }),
				]),
			],
			draftRun: {
				ok: true,
				json: {
					status: "draft_created",
					draft: {
						body: "Deterministic fallback reply",
						safeToAutoSend: false,
						requiresHumanApproval: true,
					},
					requiresHumanApproval: true,
				},
			},
		});

		const { result } = renderHook(() =>
			useGbAgentDraftStream({ conversationId: "conv-1" }),
		);

		await act(async () => {
			await result.current.start({ inboundMessageId: "msg-1" });
		});

		await waitFor(() => expect(result.current.status).toBe("final"));
		expect(result.current.phase).toBe("ready");
		expect(result.current.usedFallback).toBe(true);
		expect(result.current.finalDraftText).toBe("Deterministic fallback reply");
		expect(setDraftMock).toHaveBeenCalledTimes(1);
		expect(setDraftMock).toHaveBeenCalledWith(
			"conv-1",
			"Deterministic fallback reply",
		);
		// Two stream attempts + one non-stream draft-run call.
		expect(
			fetchMock.mock.calls.filter((c) =>
				String(c[0]).includes("/draft-stream"),
			),
		).toHaveLength(2);
		expect(
			fetchMock.mock.calls.filter(
				(c) =>
					String(c[0]).includes("/draft-run") &&
					!String(c[0]).includes("draft-stream"),
			),
		).toHaveLength(1);
	});

	it("ends in a friendly failed state when the whole chain produces no draft", async () => {
		stubFallbackFetch({
			streamResponses: [
				sseStream([
					frame({ type: "error", message: "empty", recoverable: true }),
					frame({ type: "done" }),
				]),
				sseStream([
					frame({ type: "error", message: "empty", recoverable: true }),
					frame({ type: "done" }),
				]),
			],
			draftRun: {
				ok: true,
				// Soft-end (PR B): this used to be `status: "no_reply"`, which was a
				// stand-in for "produced nothing". `no_reply` is now an intentional
				// SUCCESS, so this case must use a genuinely empty response — a 200
				// with an unusable/unknown status and no draft body.
				json: { status: "error", requiresHumanApproval: true },
			},
		});

		const { result } = renderHook(() =>
			useGbAgentDraftStream({ conversationId: "conv-1" }),
		);

		await act(async () => {
			await result.current.start({ inboundMessageId: "msg-1" });
		});

		await waitFor(() => expect(result.current.status).toBe("error"));
		expect(result.current.phase).toBe("failed");
		expect(result.current.terminalDisposition).toBe("failed");
		expect(result.current.usedFallback).toBe(false);
		expect(setDraftMock).not.toHaveBeenCalled();
		// The error frame's message is captured into the run store so the
		// Copy-chat export can carry it for on-the-fly debugging.
		const run = useGbAgentDraftRunsStore.getState().runs["conv-1"];
		expect(run?.lastError?.message).toBe("empty");
		expect(run?.lastError?.recoverable).toBe(true);
		expect(typeof run?.lastError?.at).toBe("string");
	});

	// ── Soft-end (PR B): no_reply is a QUIET terminal success ─────────────────

	it("settles a stream no_reply as a quiet terminal success without retry or fallback", async () => {
		const fetchMock = stubFallbackFetch({
			streamResponses: [
				sseStream([
					frame({
						type: "trace",
						label: "checking thread",
						detailType: "event",
					}),
					frame({
						type: "final",
						status: "no_reply",
						noReply: {
							reason: "soft_close",
							confidence: 0.94,
							source: "deterministic",
						},
					}),
					frame({ type: "done" }),
				]),
			],
			draftRun: { ok: true, json: { status: "draft_created" } },
		});

		const { result } = renderHook(() =>
			useGbAgentDraftStream({ conversationId: "conv-1" }),
		);

		await act(async () => {
			await result.current.start({ inboundMessageId: "msg-1" });
		});

		// Terminal SUCCESS, not error/handoff.
		expect(result.current.status).toBe("final");
		expect(result.current.phase).toBe("no_reply");
		expect(result.current.terminalDisposition).toBe("no_reply");
		expect(result.current.noReplyReason).toBe("soft_close");
		// Never painted as a human handoff.
		expect(result.current.handoffReason).toBeNull();
		// No composer mutation.
		expect(setDraftMock).not.toHaveBeenCalled();
		expect(result.current.finalDraftText).toBe("");
		// Exactly ONE fetch: no stream retry and no non-stream fallback leg.
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(retryBackoffMs).not.toHaveBeenCalled();
		expect(result.current.usedFallback).toBe(false);
	});

	it("tolerates a bare no_reply final frame with no noReply metadata", async () => {
		stubFetchOnce(
			sseStream([
				frame({ type: "final", status: "no_reply" }),
				frame({ type: "done" }),
			]),
		);

		const { result } = renderHook(() =>
			useGbAgentDraftStream({ conversationId: "conv-1" }),
		);

		await act(async () => {
			await result.current.start({ inboundMessageId: "msg-1" });
		});

		expect(result.current.status).toBe("final");
		expect(result.current.phase).toBe("no_reply");
		expect(result.current.terminalDisposition).toBe("no_reply");
		expect(result.current.noReplyReason).toBeNull();
		expect(result.current.handoffReason).toBeNull();
		expect(setDraftMock).not.toHaveBeenCalled();
	});

	it("treats a non-stream fallback no_reply as intentional success, not empty", async () => {
		stubFallbackFetch({
			streamResponses: [
				sseStream([
					frame({ type: "error", message: "upstream 429", recoverable: true }),
					frame({ type: "done" }),
				]),
				sseStream([
					frame({ type: "error", message: "upstream 429", recoverable: true }),
					frame({ type: "done" }),
				]),
			],
			draftRun: {
				ok: true,
				json: {
					status: "no_reply",
					noReply: {
						reason: "not_interested",
						confidence: 0.9,
						source: "deterministic",
					},
				},
			},
		});

		const { result } = renderHook(() =>
			useGbAgentDraftStream({ conversationId: "conv-1" }),
		);

		await act(async () => {
			await result.current.start({ inboundMessageId: "msg-1" });
		});

		await waitFor(() => expect(result.current.status).toBe("final"));
		expect(result.current.phase).toBe("no_reply");
		expect(result.current.terminalDisposition).toBe("no_reply");
		expect(result.current.noReplyReason).toBe("not_interested");
		expect(result.current.handoffReason).toBeNull();
		expect(setDraftMock).not.toHaveBeenCalled();
		// usedFallback is only stamped for a draft outcome — a soft ending staged
		// no draft, so nothing claims the fallback produced one.
		expect(result.current.usedFallback).toBe(false);
	});

	it("keeps human_review distinct from no_reply (still an amber handoff)", async () => {
		stubFetchOnce(
			sseStream([
				frame({
					type: "final",
					status: "human_review",
					handoffReason: "needs_human",
				}),
				frame({ type: "done" }),
			]),
		);

		const { result } = renderHook(() =>
			useGbAgentDraftStream({ conversationId: "conv-1" }),
		);

		await act(async () => {
			await result.current.start({ inboundMessageId: "msg-1" });
		});

		expect(result.current.status).toBe("final");
		expect(result.current.phase).toBe("failed");
		expect(result.current.terminalDisposition).toBe("human_review");
		expect(result.current.handoffReason).toBe("needs_human");
		expect(setDraftMock).not.toHaveBeenCalled();
	});

	it("prefers human_review when a malformed stream sends BOTH a handoff and a no_reply final", async () => {
		// Defensive ordering: escalating to an operator is always the safe side, and
		// the handoff's reason must survive (a soft-end frame must not blank it).
		stubFetchOnce(
			sseStream([
				frame({
					type: "final",
					status: "human_review",
					handoffReason: "needs_pricing_confirmation",
				}),
				frame({
					type: "final",
					status: "no_reply",
					noReply: {
						reason: "soft_close",
						confidence: 0.9,
						source: "deterministic",
					},
				}),
				frame({ type: "done" }),
			]),
		);

		const { result } = renderHook(() =>
			useGbAgentDraftStream({ conversationId: "conv-1" }),
		);

		await act(async () => {
			await result.current.start({ inboundMessageId: "msg-1" });
		});

		expect(result.current.status).toBe("final");
		expect(result.current.terminalDisposition).toBe("human_review");
		expect(result.current.handoffReason).toBe("needs_pricing_confirmation");
		expect(result.current.noReplyReason).toBeNull();
		expect(setDraftMock).not.toHaveBeenCalled();
	});

	// ── Adversarial-review HIGH: a terminal frame must survive a late transport
	// failure. Before the fix, the catch block returned "empty" unconditionally,
	// so these three cases walked the retry + non-stream fallback legs.

	it("keeps a no_reply terminal when the stream dies AFTER the final frame", async () => {
		const fetchMock = stubFallbackFetch({
			streamResponses: [
				sseStreamThenError([
					frame({
						type: "final",
						status: "no_reply",
						noReply: {
							reason: "soft_close",
							confidence: 0.95,
							source: "deterministic",
						},
					}),
				]),
			],
			// If the chain wrongly continued, the fallback would stage THIS draft —
			// manufacturing a reply after GBCA deliberately declined to write one.
			draftRun: {
				ok: true,
				json: {
					status: "draft_created",
					draft: { body: "Grazie a te, buona giornata!" },
				},
			},
		});

		const { result } = renderHook(() =>
			useGbAgentDraftStream({ conversationId: "conv-1" }),
		);

		await act(async () => {
			await result.current.start({ inboundMessageId: "msg-1" });
		});

		expect(result.current.status).toBe("final");
		expect(result.current.phase).toBe("no_reply");
		expect(result.current.terminalDisposition).toBe("no_reply");
		expect(result.current.noReplyReason).toBe("soft_close");
		// Exactly one fetch: no retry leg, no fallback leg.
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(setDraftMock).not.toHaveBeenCalled();
		expect(result.current.usedFallback).toBe(false);
	});

	it("keeps a human_review terminal when the stream dies AFTER the final frame", async () => {
		const fetchMock = stubFallbackFetch({
			streamResponses: [
				sseStreamThenError([
					frame({
						type: "final",
						status: "human_review",
						handoffReason: "needs_pricing_confirmation",
					}),
				]),
			],
			draftRun: {
				ok: true,
				json: { status: "draft_created", draft: { body: "auto draft" } },
			},
		});

		const { result } = renderHook(() =>
			useGbAgentDraftStream({ conversationId: "conv-1" }),
		);

		await act(async () => {
			await result.current.start({ inboundMessageId: "msg-1" });
		});

		expect(result.current.terminalDisposition).toBe("human_review");
		expect(result.current.handoffReason).toBe("needs_pricing_confirmation");
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(setDraftMock).not.toHaveBeenCalled();
	});

	it("keeps a committed draft when the stream dies AFTER the final frame", async () => {
		const fetchMock = stubFallbackFetch({
			streamResponses: [
				sseStreamThenError([
					draftCreatedFinal("Ciao Maria, ecco il preventivo"),
				]),
			],
			draftRun: {
				ok: true,
				json: { status: "draft_created", draft: { body: "DIFFERENT body" } },
			},
		});

		const { result } = renderHook(() =>
			useGbAgentDraftStream({ conversationId: "conv-1" }),
		);

		await act(async () => {
			await result.current.start({ inboundMessageId: "msg-1" });
		});

		expect(result.current.terminalDisposition).toBe("draft");
		expect(result.current.phase).toBe("ready");
		expect(fetchMock).toHaveBeenCalledTimes(1);
		// The stream's body won; the fallback never ran to overwrite it.
		expect(setDraftMock).toHaveBeenCalledWith(
			"conv-1",
			"Ciao Maria, ecco il preventivo",
		);
	});

	it("still retries/falls back when the stream dies with NO terminal frame", async () => {
		// The fix must not suppress the legitimate fallback chain: an attempt that
		// observed nothing terminal is still "empty".
		const fetchMock = stubFallbackFetch({
			streamResponses: [
				sseStreamThenError([
					frame({ type: "trace", label: "thinking", detailType: "event" }),
				]),
				sseStreamThenError([
					frame({ type: "trace", label: "thinking", detailType: "event" }),
				]),
			],
			draftRun: {
				ok: true,
				json: {
					status: "draft_created",
					draft: { body: "fallback rescued this" },
				},
			},
		});

		const { result } = renderHook(() =>
			useGbAgentDraftStream({ conversationId: "conv-1" }),
		);

		await act(async () => {
			await result.current.start({ inboundMessageId: "msg-1" });
		});

		await waitFor(() => expect(result.current.status).toBe("final"));
		expect(result.current.terminalDisposition).toBe("draft");
		expect(result.current.usedFallback).toBe(true);
		// 2 stream attempts + 1 non-stream fallback.
		expect(fetchMock).toHaveBeenCalledTimes(3);
		expect(setDraftMock).toHaveBeenCalledWith(
			"conv-1",
			"fallback rescued this",
		);
	});

	it("does not fall back over an explicit human_review handoff (no retry/fallback)", async () => {
		const fetchMock = stubFallbackFetch({
			streamResponses: [
				sseStream([
					frame({
						type: "final",
						status: "human_review",
						requiresHumanApproval: true,
						handoffReason: "needs_human",
						response: {
							version: "connector:draft-run-response:v1",
							connectorId: "gb-customer-agent",
							runId: "run-1",
							status: "human_review",
							evidence: [{ type: "message", id: "msg-1" }],
						},
					}),
					frame({ type: "done" }),
				]),
			],
			draftRun: {
				ok: true,
				json: {
					status: "draft_created",
					draft: { body: "should-not-be-used" },
				},
			},
		});

		const { result } = renderHook(() =>
			useGbAgentDraftStream({ conversationId: "conv-1" }),
		);

		await act(async () => {
			await result.current.start({ inboundMessageId: "msg-1" });
		});

		await waitFor(() => expect(result.current.status).toBe("final"));
		expect(result.current.handoffReason).toBe("needs_human");
		expect(result.current.phase).toBe("failed");
		expect(setDraftMock).not.toHaveBeenCalled();
		// Exactly one stream attempt, no retry, no fallback.
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("aborting yields a cancelled status and leaves the composer untouched", async () => {
		const encoder = new TextEncoder();
		const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
			const signal = init?.signal;
			// Model the real fetch/ReadableStream contract: after the first frame
			// the reader hangs until the abort signal fires, at which point read()
			// rejects with an AbortError (as a streaming fetch body does).
			let sentFirst = false;
			const stream = new ReadableStream<Uint8Array>({
				pull(controller) {
					if (!sentFirst) {
						sentFirst = true;
						controller.enqueue(
							encoder.encode(
								frame({
									type: "trace",
									label: "Thinking",
									detailType: "event",
								}),
							),
						);
						return;
					}
					return new Promise<void>((_resolve, reject) => {
						signal?.addEventListener("abort", () => {
							reject(
								Object.assign(new Error("aborted"), { name: "AbortError" }),
							);
						});
					});
				},
			});
			return Promise.resolve({ ok: true, status: 200, body: stream });
		});
		vi.stubGlobal("fetch", fetchMock);

		const { result } = renderHook(() =>
			useGbAgentDraftStream({ conversationId: "conv-1" }),
		);

		let startPromise: Promise<void> = Promise.resolve();
		act(() => {
			startPromise = result.current.start({ inboundMessageId: "msg-1" });
		});
		await waitFor(() => expect(result.current.status).toBe("streaming"));

		await act(async () => {
			result.current.cancel();
			await startPromise;
		});

		await waitFor(() => expect(result.current.status).toBe("cancelled"));
		expect(result.current.phase).toBe("cancelled");
		expect(setDraftMock).not.toHaveBeenCalled();
	});

	// BORD-740 (Mode B): with autoInsert=false, a draft_created final keeps the
	// body in finalDraftText and does NOT touch the composer until the caller
	// explicitly calls dropIntoComposer().
	it("leaves the composer empty until dropIntoComposer is called when autoInsert is false", async () => {
		stubFetchOnce(
			sseStream([
				frame({ type: "draft_delta", text: "Ciao " }),
				frame({ type: "draft_delta", text: "Marco" }),
				draftCreatedFinal("Ciao Marco"),
				frame({ type: "done" }),
			]),
		);

		const { result } = renderHook(() =>
			useGbAgentDraftStream({ conversationId: "conv-1", autoInsert: false }),
		);

		await act(async () => {
			await result.current.start({ inboundMessageId: "msg-1" });
		});

		await waitFor(() => expect(result.current.status).toBe("final"));
		// The streamed answer is available in the panel state…
		expect(result.current.finalDraftText).toBe("Ciao Marco");
		// …but the composer was NOT auto-written (Mode B).
		expect(setDraftMock).not.toHaveBeenCalled();

		// Explicit drop moves it into the composer exactly once.
		let dropped = false;
		act(() => {
			dropped = result.current.dropIntoComposer();
		});
		expect(dropped).toBe(true);
		expect(setDraftMock).toHaveBeenCalledTimes(1);
		expect(setDraftMock).toHaveBeenCalledWith("conv-1", "Ciao Marco");

		// A second drop is a no-op (idempotent — never double-inserts).
		act(() => {
			result.current.dropIntoComposer();
		});
		expect(setDraftMock).toHaveBeenCalledTimes(1);
	});

	// BORD-740 (Mode B) + fallback: with autoInsert=false the non-stream fallback
	// must ALSO respect the never-auto-write invariant — it stages the body in
	// finalDraftText only, surfacing it for an explicit drop.
	it("non-stream fallback respects autoInsert=false and stages the body for an explicit drop", async () => {
		stubFallbackFetch({
			streamResponses: [
				sseStream([
					frame({ type: "error", message: "empty", recoverable: true }),
					frame({ type: "done" }),
				]),
				sseStream([
					frame({ type: "error", message: "empty", recoverable: true }),
					frame({ type: "done" }),
				]),
			],
			draftRun: {
				ok: true,
				json: {
					status: "draft_created",
					draft: { body: "Fallback body", safeToAutoSend: false },
				},
			},
		});

		const { result } = renderHook(() =>
			useGbAgentDraftStream({ conversationId: "conv-1", autoInsert: false }),
		);

		await act(async () => {
			await result.current.start({ inboundMessageId: "msg-1" });
		});

		await waitFor(() => expect(result.current.status).toBe("final"));
		expect(result.current.usedFallback).toBe(true);
		expect(result.current.finalDraftText).toBe("Fallback body");
		expect(setDraftMock).not.toHaveBeenCalled();

		act(() => {
			result.current.dropIntoComposer();
		});
		expect(setDraftMock).toHaveBeenCalledTimes(1);
		expect(setDraftMock).toHaveBeenCalledWith("conv-1", "Fallback body");
	});
});

// Split-brain guard (requirement a): the moment an operator types in the
// composer, any IN-FLIGHT GB-Agent draft generation for the open conversation
// must stop. cancelGbAgentDraftRun is the module-level entry point the composer
// onChange calls. It must ONLY cancel a run that is actively STREAMING — a run
// that has already settled (final/ready/error/cancelled/idle) must be left
// untouched so an operator editing a staged draft never wipes the run state.
describe("cancelGbAgentDraftRun", () => {
	const setRun = (conversationId: string, patch: Record<string, unknown>) =>
		useGbAgentDraftRunsStore.getState().setRun(conversationId, patch as never);

	beforeEach(() => {
		useGbAgentDraftRunsStore.setState({ runs: {} });
	});

	it("returns false and does nothing when there is no run", () => {
		expect(cancelGbAgentDraftRun("conv-x")).toBe(false);
		expect(useGbAgentDraftRunsStore.getState().runs["conv-x"]).toBeUndefined();
	});

	it("cancels an actively streaming run", () => {
		setRun("conv-x", { status: "streaming", phase: "thinking" });
		expect(cancelGbAgentDraftRun("conv-x")).toBe(true);
		const run = useGbAgentDraftRunsStore.getState().runs["conv-x"];
		expect(run?.status).toBe("cancelled");
		expect(run?.phase).toBe("cancelled");
	});

	it("leaves a settled (final/ready) run untouched", () => {
		setRun("conv-x", {
			status: "final",
			phase: "ready",
			finalDraftText: "Ciao, ecco il preventivo…",
		});
		expect(cancelGbAgentDraftRun("conv-x")).toBe(false);
		const run = useGbAgentDraftRunsStore.getState().runs["conv-x"];
		expect(run?.status).toBe("final");
		expect(run?.finalDraftText).toBe("Ciao, ecco il preventivo…");
	});

	it("leaves an idle run untouched", () => {
		setRun("conv-x", IDLE_RUN);
		expect(cancelGbAgentDraftRun("conv-x")).toBe(false);
		expect(useGbAgentDraftRunsStore.getState().runs["conv-x"]?.status).toBe(
			"idle",
		);
	});

	it("scopes cancellation to the given conversation only", () => {
		setRun("conv-x", { status: "streaming", phase: "thinking" });
		setRun("conv-y", { status: "streaming", phase: "thinking" });
		expect(cancelGbAgentDraftRun("conv-x")).toBe(true);
		expect(useGbAgentDraftRunsStore.getState().runs["conv-x"]?.status).toBe(
			"cancelled",
		);
		expect(useGbAgentDraftRunsStore.getState().runs["conv-y"]?.status).toBe(
			"streaming",
		);
	});

	// BORD-998: after Pause Robot / operator cancel, a late final must never
	// commit into the composer (fail-closed commitDraftBody). Model the race
	// where non-stream fallback already has a response body and resolves after
	// cancel marks the controller cancelled — setDraft must still not run.
	it("does not setDraft when a late final arrives after cancelGbAgentDraftRun", async () => {
		let resolveFallbackJson: ((value: unknown) => void) | null = null;
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = typeof input === "string" ? input : input.toString();
			if (url.includes("/draft-run")) {
				return {
					ok: true,
					status: 200,
					json: () =>
						new Promise((resolve) => {
							resolveFallbackJson = resolve;
						}),
				};
			}
			// Empty stream legs (no usable draft) so the orchestrator falls
			// through to non-stream after the retry backoff.
			return streamResponse(sseStream([frame({ type: "done" })]));
		});
		vi.stubGlobal("fetch", fetchMock);

		const { result } = renderHook(() =>
			useGbAgentDraftStream({ conversationId: "conv-pause-stop" }),
		);

		let startPromise: Promise<void> = Promise.resolve();
		act(() => {
			startPromise = result.current.start({ inboundMessageId: "msg-1" });
		});

		await waitFor(() => expect(result.current.phase).toBe("falling_back"));
		setDraftMock.mockClear();

		expect(cancelGbAgentDraftRun("conv-pause-stop")).toBe(true);
		await waitFor(() =>
			expect(
				useGbAgentDraftRunsStore.getState().runs["conv-pause-stop"]?.status,
			).toBe("cancelled"),
		);

		// Late body arrives after cancel — commitDraftBody must no-op.
		await act(async () => {
			resolveFallbackJson?.({
				status: "draft_created",
				draft: { body: "FLOOD" },
			});
			await startPromise;
		});

		expect(setDraftMock).not.toHaveBeenCalled();
		expect(
			useGbAgentDraftRunsStore.getState().runs["conv-pause-stop"]?.status,
		).toBe("cancelled");
		expect(
			useGbAgentDraftRunsStore.getState().runs["conv-pause-stop"]
				?.finalDraftText ?? "",
		).not.toBe("FLOOD");
	});
});

describe("draftStreamTiming", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("defaults to a 1.5-4.5 s jittered retry backoff", () => {
		const random = vi.spyOn(Math, "random");
		random.mockReturnValue(0);
		expect(defaultRetryBackoffMs()).toBe(1500);
		random.mockReturnValue(0.5);
		expect(defaultRetryBackoffMs()).toBe(3000);
		random.mockReturnValue(0.999_999);
		expect(defaultRetryBackoffMs()).toBe(4499);
	});
});
