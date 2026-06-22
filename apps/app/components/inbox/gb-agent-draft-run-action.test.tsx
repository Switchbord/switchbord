import type { Message } from "@repo/domain";
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import messages from "../../messages/en.json";
import {
	GbAgentDraftRunAction,
	getLatestInboundMessageId,
} from "./gb-agent-draft-run-action";

const message = (overrides: Partial<Message> & { id: string }): Message => {
	const { id, ...rest } = overrides;
	return {
		id,
		direction: "inbound",
		deliveryStatus: "delivered",
		authorLabel: "Customer",
		body: "Vorrei un preventivo",
		createdAt: "2026-05-19T10:00:00.000Z",
		...rest,
	};
};

const renderWithIntl = (ui: React.ReactNode) =>
	render(
		<NextIntlClientProvider locale="en" messages={messages}>
			{ui}
		</NextIntlClientProvider>,
	);

const accessResponse = () => ({
	ok: true,
	status: 200,
	json: async () => ({
		connectorConfigured: true,
		modes: {
			draft_reply: { allowed: true, reason: null },
			draft_with_me: { allowed: false, reason: "mode_disabled" },
			human_review_preview: { allowed: false, reason: "mode_disabled" },
		},
	}),
});

const ACTION_LABEL = "Draft reply with GB-Agent";

describe("getLatestInboundMessageId", () => {
	it("returns the newest inbound message even when the latest thread row is outbound", () => {
		expect(
			getLatestInboundMessageId([
				message({
					id: "inbound-old",
					createdAt: "2026-05-19T09:00:00.000Z",
				}),
				message({
					id: "outbound-newer",
					direction: "outbound",
					createdAt: "2026-05-19T10:00:00.000Z",
				}),
				message({
					id: "inbound-new",
					createdAt: "2026-05-19T09:30:00.000Z",
				}),
			]),
		).toBe("inbound-new");
	});

	it("ignores outbound and internal messages", () => {
		expect(
			getLatestInboundMessageId([
				message({ id: "out", direction: "outbound" }),
				message({ id: "internal", direction: "internal" }),
			]),
		).toBeNull();
	});
});

describe("GbAgentDraftRunAction", () => {
	beforeEach(() => {
		cleanup();
		vi.unstubAllGlobals();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("acknowledges the click immediately and shows animated thinking dots", async () => {
		const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
			if (!init && input.toString() === "/api/inbox/gb-agent/access") {
				return Promise.resolve(accessResponse());
			}
			return Promise.resolve({
				ok: true,
				status: 201,
				json: async () => ({ ok: true, jobId: "job-1" }),
			});
		});
		vi.stubGlobal("fetch", fetchMock);
		const onQueued = vi.fn();

		renderWithIntl(
			<GbAgentDraftRunAction
				conversationId="conv-1"
				messages={[
					message({ id: "inbound-1" }),
					message({
						id: "outbound-1",
						direction: "outbound",
						createdAt: "2026-05-19T10:10:00.000Z",
					}),
				]}
				onQueued={onQueued}
			/>,
		);

		fireEvent.click(await screen.findByRole("button", { name: ACTION_LABEL }));

		await waitFor(() => expect(onQueued).toHaveBeenCalledWith("job-1"));
		expect(fetchMock).toHaveBeenCalledWith(
			"/api/inbox/conversations/conv-1/connector-drafts/gb-agent",
			expect.objectContaining({
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					inboundMessageId: "inbound-1",
					mode: "draft_reply",
				}),
			}),
		);
		// Immediate ack -> in-flight "thinking" state with animated dots.
		expect(screen.getByTestId("gb-agent-draft-thinking")).toBeTruthy();
		expect(screen.getByText("GB-Agent is drafting…")).toBeTruthy();
		expect(screen.getByTestId("gb-agent-draft-thinking-dot-0")).toBeTruthy();
		expect(screen.getByTestId("gb-agent-draft-thinking-dot-1")).toBeTruthy();
		expect(screen.getByTestId("gb-agent-draft-thinking-dot-2")).toBeTruthy();
		const actionButton = screen.getByRole("button", { name: ACTION_LABEL });
		expect(actionButton.className).toContain("bg-violet-600");
		expect(actionButton.hasAttribute("disabled")).toBe(true);
	});

	it("does NOT overwrite operator text — blocks and surfaces a non-destructive note", async () => {
		const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
			if (!init && input.toString() === "/api/inbox/gb-agent/access") {
				return Promise.resolve(accessResponse());
			}
			return Promise.resolve({
				ok: true,
				status: 201,
				json: async () => ({ ok: true, jobId: "job-1" }),
			});
		});
		vi.stubGlobal("fetch", fetchMock);
		const onQueued = vi.fn();

		renderWithIntl(
			<GbAgentDraftRunAction
				composerHasText
				conversationId="conv-1"
				messages={[message({ id: "inbound-1" })]}
				onQueued={onQueued}
			/>,
		);

		fireEvent.click(await screen.findByRole("button", { name: ACTION_LABEL }));

		// Non-destructive affordance shown; no enqueue POST fired.
		await screen.findByTestId("gb-agent-draft-blocked-by-text");
		expect(onQueued).not.toHaveBeenCalled();
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(fetchMock).toHaveBeenCalledWith("/api/inbox/gb-agent/access");
		// The composer text is never touched and no thinking state begins.
		expect(screen.queryByTestId("gb-agent-draft-thinking")).toBeNull();
	});

	it("treats duplicate queue responses as a soft thinking state", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
				if (!init && input.toString() === "/api/inbox/gb-agent/access") {
					return Promise.resolve(accessResponse());
				}
				return Promise.resolve({
					ok: false,
					status: 409,
					json: async () => ({ error: "connector_draft_run_already_queued" }),
				});
			}),
		);

		renderWithIntl(
			<GbAgentDraftRunAction
				conversationId="conv-1"
				messages={[message({ id: "inbound-1" })]}
			/>,
		);

		fireEvent.click(await screen.findByRole("button", { name: ACTION_LABEL }));

		await screen.findByText("GB-Agent is drafting…");
		expect(
			screen
				.getByRole("button", { name: ACTION_LABEL })
				.hasAttribute("disabled"),
		).toBe(true);
	});

	it("disables the trigger when no inbound message is available", async () => {
		vi.stubGlobal("fetch", vi.fn().mockResolvedValue(accessResponse()));
		renderWithIntl(
			<GbAgentDraftRunAction
				conversationId="conv-1"
				messages={[message({ id: "out", direction: "outbound" })]}
			/>,
		);

		expect(
			(
				await screen.findByRole("button", { name: "No inbound message" })
			).hasAttribute("disabled"),
		).toBe(true);
	});

	it("does not trigger while a pending draft is already visible", async () => {
		const fetchMock = vi.fn().mockResolvedValue(accessResponse());
		vi.stubGlobal("fetch", fetchMock);
		renderWithIntl(
			<GbAgentDraftRunAction
				conversationId="conv-1"
				messages={[message({ id: "inbound-1" })]}
				pendingDraftCount={1}
			/>,
		);

		const button = await screen.findByRole("button", { name: "Draft pending" });
		expect(button.hasAttribute("disabled")).toBe(true);
		fireEvent.click(button);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(fetchMock).toHaveBeenCalledWith("/api/inbox/gb-agent/access");
	});

	it("hides the trigger when GB-Agent draft-reply access is denied", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: true,
				status: 200,
				json: async () => ({
					connectorConfigured: true,
					modes: { draft_reply: { allowed: false, reason: "not_allowlisted" } },
				}),
			}),
		);

		renderWithIntl(
			<GbAgentDraftRunAction
				conversationId="conv-1"
				messages={[message({ id: "inbound-1" })]}
			/>,
		);

		await waitFor(() =>
			expect(screen.queryByRole("button", { name: ACTION_LABEL })).toBeNull(),
		);
	});

	it("warns about stale context when a newer inbound arrives mid-flight without dropping the run", async () => {
		const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
			if (!init && input.toString() === "/api/inbox/gb-agent/access") {
				return Promise.resolve(accessResponse());
			}
			return Promise.resolve({
				ok: true,
				status: 201,
				json: async () => ({ ok: true, jobId: "job-1" }),
			});
		});
		vi.stubGlobal("fetch", fetchMock);

		const { rerender } = renderWithIntl(
			<GbAgentDraftRunAction
				conversationId="conv-1"
				messages={[message({ id: "inbound-1" })]}
			/>,
		);

		fireEvent.click(await screen.findByRole("button", { name: ACTION_LABEL }));
		await screen.findByText("GB-Agent is drafting…");

		// A newer inbound message arrives while the run is in flight.
		rerender(
			<NextIntlClientProvider locale="en" messages={messages}>
				<GbAgentDraftRunAction
					conversationId="conv-1"
					messages={[
						message({ id: "inbound-1" }),
						message({
							id: "inbound-2",
							createdAt: "2026-05-19T10:30:00.000Z",
						}),
					]}
				/>
			</NextIntlClientProvider>,
		);

		// Stale-context banner shows near the composer; the in-flight signal is
		// NOT silently wiped.
		await screen.findByTestId("gb-agent-draft-stale-context");
		expect(
			screen.getByText("A newer message arrived — draft may be stale."),
		).toBeTruthy();
		expect(screen.getByText("GB-Agent is drafting…")).toBeTruthy();
	});

	it("surfaces a timeout when no draft lands within the deadline", async () => {
		vi.useFakeTimers();
		const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
			if (!init && input.toString() === "/api/inbox/gb-agent/access") {
				return Promise.resolve(accessResponse());
			}
			return Promise.resolve({
				ok: true,
				status: 201,
				json: async () => ({ ok: true, jobId: "job-1" }),
			});
		});
		vi.stubGlobal("fetch", fetchMock);

		renderWithIntl(
			<GbAgentDraftRunAction
				conversationId="conv-1"
				messages={[message({ id: "inbound-1" })]}
			/>,
		);

		const button = await vi.waitFor(() =>
			screen.getByRole("button", { name: ACTION_LABEL }),
		);
		fireEvent.click(button);
		await vi.waitFor(() => screen.getByText("GB-Agent is drafting…"));

		await act(async () => {
			vi.advanceTimersByTime(60_000);
		});

		await vi.waitFor(() =>
			screen.getByText("GB-Agent draft timed out — try again."),
		);
		// Button is usable again after timeout so the operator can re-run.
		expect(
			screen
				.getByRole("button", { name: ACTION_LABEL })
				.hasAttribute("disabled"),
		).toBe(false);
	});

	it("clears the in-flight state when a pending draft lands", async () => {
		const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
			if (!init && input.toString() === "/api/inbox/gb-agent/access") {
				return Promise.resolve(accessResponse());
			}
			return Promise.resolve({
				ok: true,
				status: 201,
				json: async () => ({ ok: true, jobId: "job-1" }),
			});
		});
		vi.stubGlobal("fetch", fetchMock);

		const { rerender } = renderWithIntl(
			<GbAgentDraftRunAction
				conversationId="conv-1"
				messages={[message({ id: "inbound-1" })]}
				pendingDraftCount={0}
			/>,
		);

		fireEvent.click(await screen.findByRole("button", { name: ACTION_LABEL }));
		await screen.findByText("GB-Agent is drafting…");

		// Draft lands -> parent bumps pendingDraftCount.
		rerender(
			<NextIntlClientProvider locale="en" messages={messages}>
				<GbAgentDraftRunAction
					conversationId="conv-1"
					messages={[message({ id: "inbound-1" })]}
					pendingDraftCount={1}
				/>
			</NextIntlClientProvider>,
		);

		await waitFor(() =>
			expect(screen.queryByText("GB-Agent is drafting…")).toBeNull(),
		);
		// Now reflects the pending-draft surface, button disabled.
		expect(
			screen
				.getByRole("button", { name: "Draft pending" })
				.hasAttribute("disabled"),
		).toBe(true);
	});

	it("surfaces a failed state from a terminal failure broadcast and offers retry without duplicate enqueue [BORD-738]", async () => {
		const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
			if (!init && input.toString() === "/api/inbox/gb-agent/access") {
				return Promise.resolve(accessResponse());
			}
			return Promise.resolve({
				ok: true,
				status: 201,
				json: async () => ({ ok: true, jobId: "job-1" }),
			});
		});
		vi.stubGlobal("fetch", fetchMock);

		const { rerender } = renderWithIntl(
			<GbAgentDraftRunAction
				conversationId="conv-1"
				messages={[message({ id: "inbound-1" })]}
				outcomeSignal={null}
			/>,
		);

		fireEvent.click(await screen.findByRole("button", { name: ACTION_LABEL }));
		await screen.findByText("GB-Agent is drafting…");

		// Worker broadcasts a terminal FAILED outcome for this conversation.
		rerender(
			<NextIntlClientProvider locale="en" messages={messages}>
				<GbAgentDraftRunAction
					conversationId="conv-1"
					messages={[message({ id: "inbound-1" })]}
					outcomeSignal={{
						seq: 1,
						conversationId: "conv-1",
						status: "failed",
						runId: "gb-run-1",
						reason: "connector responded 502",
					}}
				/>
			</NextIntlClientProvider>,
		);

		// The in-flight spinner is retired and a failed + retry affordance shows.
		await screen.findByText("GB-Agent draft failed — try again.");
		expect(screen.queryByText("GB-Agent is drafting…")).toBeNull();

		const enqueueCallsBeforeRetry = fetchMock.mock.calls.filter(
			([url]) =>
				url === "/api/inbox/conversations/conv-1/connector-drafts/gb-agent",
		).length;
		expect(enqueueCallsBeforeRetry).toBe(1);

		// Retry re-enqueues through the SAME dedupe-guarded endpoint. A still
		// in-flight run returns a soft 409 already-queued; the second enqueue can
		// never create a duplicate job.
		fetchMock.mockImplementation(
			(input: RequestInfo | URL, init?: RequestInit) => {
				if (!init && input.toString() === "/api/inbox/gb-agent/access") {
					return Promise.resolve(accessResponse());
				}
				return Promise.resolve({
					ok: false,
					status: 409,
					json: async () => ({ error: "connector_draft_run_already_queued" }),
				} as unknown as Awaited<ReturnType<typeof accessResponse>>);
			},
		);

		fireEvent.click(screen.getByRole("button", { name: "Retry" }));

		// Soft 409 folds back into the in-flight affordance (no error, no dup).
		await screen.findByText("GB-Agent is drafting…");
		const enqueueCallsAfterRetry = fetchMock.mock.calls.filter(
			([url]) =>
				url === "/api/inbox/conversations/conv-1/connector-drafts/gb-agent",
		).length;
		expect(enqueueCallsAfterRetry).toBe(2);
		expect(screen.queryByText("Unable to queue GB agent draft")).toBeNull();
	});

	it("retires the in-flight state immediately on a completed broadcast [BORD-738]", async () => {
		const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
			if (!init && input.toString() === "/api/inbox/gb-agent/access") {
				return Promise.resolve(accessResponse());
			}
			return Promise.resolve({
				ok: true,
				status: 201,
				json: async () => ({ ok: true, jobId: "job-1" }),
			});
		});
		vi.stubGlobal("fetch", fetchMock);

		const { rerender } = renderWithIntl(
			<GbAgentDraftRunAction
				conversationId="conv-1"
				messages={[message({ id: "inbound-1" })]}
				outcomeSignal={null}
			/>,
		);

		fireEvent.click(await screen.findByRole("button", { name: ACTION_LABEL }));
		await screen.findByText("GB-Agent is drafting…");

		rerender(
			<NextIntlClientProvider locale="en" messages={messages}>
				<GbAgentDraftRunAction
					conversationId="conv-1"
					messages={[message({ id: "inbound-1" })]}
					outcomeSignal={{
						seq: 1,
						conversationId: "conv-1",
						status: "completed",
						runId: "gb-run-1",
					}}
				/>
			</NextIntlClientProvider>,
		);

		// Thinking is retired; no failed/timeout surface — the pending-draft
		// banner (driven by the parent) takes over for the created draft.
		await waitFor(() =>
			expect(screen.queryByText("GB-Agent is drafting…")).toBeNull(),
		);
		expect(screen.queryByText("GB-Agent draft failed — try again.")).toBeNull();
		expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
	});

	it("ignores terminal broadcasts for other conversations [BORD-738]", async () => {
		const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
			if (!init && input.toString() === "/api/inbox/gb-agent/access") {
				return Promise.resolve(accessResponse());
			}
			return Promise.resolve({
				ok: true,
				status: 201,
				json: async () => ({ ok: true, jobId: "job-1" }),
			});
		});
		vi.stubGlobal("fetch", fetchMock);

		const { rerender } = renderWithIntl(
			<GbAgentDraftRunAction
				conversationId="conv-1"
				messages={[message({ id: "inbound-1" })]}
				outcomeSignal={null}
			/>,
		);

		fireEvent.click(await screen.findByRole("button", { name: ACTION_LABEL }));
		await screen.findByText("GB-Agent is drafting…");

		rerender(
			<NextIntlClientProvider locale="en" messages={messages}>
				<GbAgentDraftRunAction
					conversationId="conv-1"
					messages={[message({ id: "inbound-1" })]}
					outcomeSignal={{
						seq: 1,
						conversationId: "conv-OTHER",
						status: "failed",
					}}
				/>
			</NextIntlClientProvider>,
		);

		// Outcome was for a different conversation — our run stays in flight.
		expect(screen.getByText("GB-Agent is drafting…")).toBeTruthy();
		expect(screen.queryByText("GB-Agent draft failed — try again.")).toBeNull();
	});
});
