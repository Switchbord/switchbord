import { beforeEach, describe, expect, it, vi } from "vitest";

const setDraftMock = vi.hoisted(() => vi.fn());

vi.mock("@/stores/inbox-store", () => ({
	useInboxStore: {
		getState: () => ({ setDraft: setDraftMock }),
	},
}));

import { act, renderHook, waitFor } from "@testing-library/react";
import { useGbAgentDraftRunsStore } from "@/stores/gb-agent-draft-runs-store";
import { useGbAgentDraftStream } from "./use-gb-agent-draft-stream";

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

<<<<<<< HEAD
=======
const humanReviewWithDraft = (body: string, handoffReason?: string) =>
	frame({
		type: "final",
		status: "human_review",
		requiresHumanApproval: true,
		...(handoffReason ? { handoffReason } : {}),
		response: {
			version: "connector:draft-run-response:v1",
			connectorId: "gb-customer-agent",
			runId: "run-1",
			status: "human_review",
			draft: {
				body,
				safeToAutoSend: false,
				requiresHumanApproval: true,
			},
			evidence: [{ type: "message", id: "msg-1" }],
		},
	});

>>>>>>> bord-818-proactive-draft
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

<<<<<<< HEAD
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
=======
	it("writes draft body to composer on human_review when the response includes one", async () => {
		stubFetchOnce(
			sseStream([
				humanReviewWithDraft(
					"Ho preparato un preventivo per te.",
					"needs_pricing_confirmation",
				),
				frame({ type: "done" }),
			]),
>>>>>>> bord-818-proactive-draft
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
		// Two stream attempts were made.
		const streamCalls = fetchMock.mock.calls.filter((c) =>
			String(c[0]).includes("/draft-stream"),
		);
		expect(streamCalls).toHaveLength(2);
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
				json: { status: "no_reply", requiresHumanApproval: true },
			},
		});

		const { result } = renderHook(() =>
			useGbAgentDraftStream({ conversationId: "conv-1" }),
		);

		await act(async () => {
			await result.current.start({ inboundMessageId: "msg-1" });
		});

<<<<<<< HEAD
		await waitFor(() => expect(result.current.status).toBe("error"));
		expect(result.current.phase).toBe("failed");
		expect(result.current.usedFallback).toBe(false);
		expect(setDraftMock).not.toHaveBeenCalled();
		// The error frame's message is captured into the run store so the
		// Copy-chat export can carry it for on-the-fly debugging.
		const run = useGbAgentDraftRunsStore.getState().runs["conv-1"];
		expect(run?.lastError?.message).toBe("empty");
		expect(run?.lastError?.recoverable).toBe(true);
		expect(typeof run?.lastError?.at).toBe("string");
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
=======
		await waitFor(() => expect(result.current.status).toBe("final"));
		expect(result.current.phase).toBe("failed");
		expect(result.current.handoffReason).toBe("needs_pricing_confirmation");
		// Draft body IS written to composer so operator can edit it.
		expect(setDraftMock).toHaveBeenCalledTimes(1);
		expect(setDraftMock).toHaveBeenCalledWith(
			"conv-1",
			"Ho preparato un preventivo per te.",
		);
		expect(result.current.finalDraftText).toBe(
			"Ho preparato un preventivo per te.",
		);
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
>>>>>>> bord-818-proactive-draft

		await act(async () => {
			await result.current.start({ inboundMessageId: "msg-1" });
		});

		await waitFor(() => expect(result.current.status).toBe("final"));
		expect(result.current.phase).toBe("ready");
		expect(result.current.usedFallback).toBe(false);
		expect(result.current.finalDraftText).toBe("Recovered reply");
		expect(setDraftMock).toHaveBeenCalledTimes(1);
		expect(setDraftMock).toHaveBeenCalledWith("conv-1", "Recovered reply");
		// Two stream attempts were made.
		const streamCalls = fetchMock.mock.calls.filter((c) =>
			String(c[0]).includes("/draft-stream"),
		);
		expect(streamCalls).toHaveLength(2);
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
				json: { status: "no_reply", requiresHumanApproval: true },
			},
		});

		const { result } = renderHook(() =>
			useGbAgentDraftStream({ conversationId: "conv-1" }),
		);

		await act(async () => {
			await result.current.start({ inboundMessageId: "msg-1" });
		});

<<<<<<< HEAD
		await waitFor(() => expect(result.current.status).toBe("final"));
		expect(result.current.handoffReason).toBe("needs_human");
		expect(result.current.phase).toBe("failed");
=======
		await waitFor(() => expect(result.current.status).toBe("error"));
		expect(result.current.phase).toBe("failed");
		expect(result.current.usedFallback).toBe(false);
>>>>>>> bord-818-proactive-draft
		expect(setDraftMock).not.toHaveBeenCalled();
		// Exactly one stream attempt, no retry, no fallback.
		expect(fetchMock).toHaveBeenCalledTimes(1);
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
