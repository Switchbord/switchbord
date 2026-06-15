import { beforeEach, describe, expect, it, vi } from "vitest";

const setDraftMock = vi.hoisted(() => vi.fn());

vi.mock("@/stores/inbox-store", () => ({
	useInboxStore: {
		getState: () => ({ setDraft: setDraftMock }),
	},
}));

import { act, renderHook, waitFor } from "@testing-library/react";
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

const stubFetchOnce = (stream: ReadableStream<Uint8Array>) => {
	const fetchMock = vi.fn().mockResolvedValue({
		ok: true,
		status: 200,
		body: stream,
	});
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
};

describe("useGbAgentDraftStream", () => {
	beforeEach(() => {
		setDraftMock.mockReset();
		vi.unstubAllGlobals();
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
		expect(setDraftMock).not.toHaveBeenCalled();
	});

	it("transitions to error on an error frame without touching the composer", async () => {
		stubFetchOnce(
			sseStream([
				frame({ type: "error", message: "upstream_failed", recoverable: true }),
				frame({ type: "done" }),
			]),
		);

		const { result } = renderHook(() =>
			useGbAgentDraftStream({ conversationId: "conv-1" }),
		);

		await act(async () => {
			await result.current.start({ inboundMessageId: "msg-1" });
		});

		await waitFor(() => expect(result.current.status).toBe("error"));
		expect(setDraftMock).not.toHaveBeenCalled();
	});

	it("does not report ready when the stream closes without a final draft", async () => {
		stubFetchOnce(
			sseStream([
				frame({
					type: "trace",
					label: "Reading the conversation",
					detailType: "event",
				}),
				frame({ type: "draft_delta", text: "partial draft" }),
				frame({ type: "done" }),
			]),
		);

		const { result } = renderHook(() =>
			useGbAgentDraftStream({ conversationId: "conv-1" }),
		);

		await act(async () => {
			await result.current.start({ inboundMessageId: "msg-1" });
		});

		await waitFor(() => expect(result.current.status).toBe("error"));
		expect(result.current.finalDraftText).toBe("partial draft");
		expect(setDraftMock).not.toHaveBeenCalled();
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
});
