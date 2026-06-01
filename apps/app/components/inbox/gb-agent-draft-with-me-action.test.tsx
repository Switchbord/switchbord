import type { Message } from "@repo/domain";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import messages from "../../messages/en.json";

const startMock = vi.hoisted(() => vi.fn());
const cancelMock = vi.hoisted(() => vi.fn());
const hookStateMock = vi.hoisted(() => ({
	status: "idle" as "idle" | "streaming" | "final" | "error" | "cancelled",
	traceEvents: [] as Array<{
		label: string;
		detailType: "event" | "decision";
		status?: "ok" | "warn";
	}>,
	finalDraftText: "",
	handoffReason: null as string | null,
}));

vi.mock("@/hooks/use-gb-agent-draft-stream", () => ({
	useGbAgentDraftStream: () => ({
		...hookStateMock,
		start: startMock,
		cancel: cancelMock,
	}),
}));

import { GbAgentDraftWithMeAction } from "./gb-agent-draft-with-me-action";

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

const accessResponse = (allowed: boolean) => ({
	ok: true,
	status: 200,
	json: async () => ({
		connectorConfigured: true,
		modes: {
			draft_reply: { allowed: true, reason: null },
			draft_with_me: {
				allowed,
				reason: allowed ? null : "mode_disabled",
			},
			human_review_preview: { allowed: false, reason: "mode_disabled" },
		},
	}),
});

const ACTION_LABEL = "Draft with me";

describe("GbAgentDraftWithMeAction", () => {
	beforeEach(() => {
		cleanup();
		vi.unstubAllGlobals();
		startMock.mockReset();
		cancelMock.mockReset();
		hookStateMock.status = "idle";
		hookStateMock.traceEvents = [];
		hookStateMock.finalDraftText = "";
		hookStateMock.handoffReason = null;
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("hides the trigger when draft_with_me access is denied", async () => {
		vi.stubGlobal("fetch", vi.fn().mockResolvedValue(accessResponse(false)));

		renderWithIntl(
			<GbAgentDraftWithMeAction
				conversationId="conv-1"
				messages={[message({ id: "inbound-1" })]}
			/>,
		);

		await waitFor(() =>
			expect(screen.queryByRole("button", { name: ACTION_LABEL })).toBeNull(),
		);
		expect(startMock).not.toHaveBeenCalled();
	});

	it("shows the trigger and starts the stream when access is allowed", async () => {
		vi.stubGlobal("fetch", vi.fn().mockResolvedValue(accessResponse(true)));

		renderWithIntl(
			<GbAgentDraftWithMeAction
				conversationId="conv-1"
				messages={[
					message({ id: "inbound-1" }),
					message({
						id: "outbound-1",
						direction: "outbound",
						createdAt: "2026-05-19T10:05:00.000Z",
					}),
				]}
			/>,
		);

		const button = await screen.findByRole("button", { name: ACTION_LABEL });
		expect(button.className).toContain("bg-violet-600");
		fireEvent.click(button);

		await waitFor(() =>
			expect(startMock).toHaveBeenCalledWith({
				inboundMessageId: "inbound-1",
			}),
		);
	});

	it("keeps trace/reasoning collapsed by default while streaming", async () => {
		vi.stubGlobal("fetch", vi.fn().mockResolvedValue(accessResponse(true)));
		hookStateMock.status = "streaming";
		hookStateMock.traceEvents = [
			{ label: "Reading the conversation", detailType: "event" },
		];

		renderWithIntl(
			<GbAgentDraftWithMeAction
				conversationId="conv-1"
				messages={[message({ id: "inbound-1" })]}
			/>,
		);

		await screen.findByRole("button", {
			name: /reasoning|trace/i,
		});
		// Trace text is NOT visible until the disclosure is expanded.
		expect(screen.queryByText("Reading the conversation")).toBeNull();
		// The trace disclosure toggle is present.
		const toggle = screen.getByRole("button", {
			name: /reasoning|trace/i,
		});
		fireEvent.click(toggle);
		await screen.findByText("Reading the conversation");
	});

	it("surfaces a handoff message and does not show a draft when handed off", async () => {
		vi.stubGlobal("fetch", vi.fn().mockResolvedValue(accessResponse(true)));
		hookStateMock.status = "final";
		hookStateMock.handoffReason = "needs_pricing_confirmation";

		renderWithIntl(
			<GbAgentDraftWithMeAction
				conversationId="conv-1"
				messages={[message({ id: "inbound-1" })]}
			/>,
		);

		await screen.findByRole("button", { name: ACTION_LABEL });
		expect(
			screen.getByText(/handed to a human|human review|handoff/i),
		).toBeTruthy();
	});
});
