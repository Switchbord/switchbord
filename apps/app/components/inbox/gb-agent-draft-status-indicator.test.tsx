import { cleanup, render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	IDLE_RUN,
	useGbAgentDraftRunsStore,
} from "@/stores/gb-agent-draft-runs-store";
import messages from "../../messages/en.json";
import { GbAgentDraftStatusIndicator } from "./gb-agent-draft-status-indicator";

const setRun = (conversationId: string, patch: Record<string, unknown>) =>
	useGbAgentDraftRunsStore.getState().setRun(conversationId, patch as never);

// The indicator now derives its tooltip via next-intl (useTranslations), so it
// must render inside an intl provider.
const renderWithIntl = (children: ReactNode) =>
	render(
		<NextIntlClientProvider locale="en" messages={messages}>
			{children}
		</NextIntlClientProvider>,
	);

describe("GbAgentDraftStatusIndicator", () => {
	beforeEach(() => {
		useGbAgentDraftRunsStore.setState({ runs: {} });
	});
	afterEach(cleanup);

	it("renders nothing when there is no run for the conversation", () => {
		const { queryByTestId } = renderWithIntl(
			<GbAgentDraftStatusIndicator conversationId="conv-1" />,
		);
		expect(queryByTestId("gb-agent-draft-status-indicator")).toBeNull();
	});

	it("renders nothing for an idle or cancelled run", () => {
		setRun("conv-1", IDLE_RUN);
		const { queryByTestId, rerender } = renderWithIntl(
			<GbAgentDraftStatusIndicator conversationId="conv-1" />,
		);
		expect(queryByTestId("gb-agent-draft-status-indicator")).toBeNull();
		setRun("conv-1", { status: "cancelled", phase: "cancelled" });
		rerender(
			<NextIntlClientProvider locale="en" messages={messages}>
				<GbAgentDraftStatusIndicator conversationId="conv-1" />
			</NextIntlClientProvider>,
		);
		expect(queryByTestId("gb-agent-draft-status-indicator")).toBeNull();
	});

	it("shows a spinning violet bot icon (60 rpm) while streaming", () => {
		setRun("conv-1", { status: "streaming", phase: "thinking" });
		const { getByTestId } = renderWithIntl(
			<GbAgentDraftStatusIndicator conversationId="conv-1" />,
		);
		const badge = getByTestId("gb-agent-draft-status-indicator");
		expect(badge.getAttribute("data-status")).toBe("streaming");
		const svg = badge.querySelector("svg");
		expect(svg?.getAttribute("class")).toContain("text-violet-500");
		// "A reply is being generated right now" affordance: the robot icon
		// SPINS at 60 rpm (one revolution/second) rather than pulsing.
		expect(svg?.getAttribute("class")).toContain("animate-spin-60rpm");
		expect(svg?.getAttribute("class")).not.toContain("animate-pulse");
	});

	it("shows a green bot icon when a draft is ready", () => {
		setRun("conv-1", {
			status: "final",
			phase: "ready",
			finalDraftText: "Ciao Marco, ecco il preventivo…",
		});
		const { getByTestId } = renderWithIntl(
			<GbAgentDraftStatusIndicator conversationId="conv-1" />,
		);
		const svg = getByTestId("gb-agent-draft-status-indicator").querySelector(
			"svg",
		);
		expect(svg?.getAttribute("class")).toContain("text-emerald-500");
		expect(svg?.getAttribute("class")).not.toContain("animate-pulse");
	});

	it("shows a green bot icon for server-staged ready drafts without mirroring text", () => {
		setRun("conv-1", {
			status: "final",
			phase: "ready",
			finalDraftText: "",
		});
		const { getByTestId } = renderWithIntl(
			<GbAgentDraftStatusIndicator conversationId="conv-1" />,
		);
		const svg = getByTestId("gb-agent-draft-status-indicator").querySelector(
			"svg",
		);
		expect(svg?.getAttribute("class")).toContain("text-emerald-500");
	});

	it("shows an amber bot icon on a human-review handoff", () => {
		setRun("conv-1", {
			status: "final",
			phase: "failed",
			handoffReason: "needs_pricing_confirmation",
		});
		const { getByTestId } = renderWithIntl(
			<GbAgentDraftStatusIndicator conversationId="conv-1" />,
		);
		const svg = getByTestId("gb-agent-draft-status-indicator").querySelector(
			"svg",
		);
		expect(svg?.getAttribute("class")).toContain("text-amber-500");
	});

	it("surfaces the handoff reason in the title attribute for amber cells", () => {
		setRun("conv-1", {
			status: "final",
			phase: "failed",
			handoffReason: "unsafe_active_inquiry_context",
		});
		const { getByTestId } = renderWithIntl(
			<GbAgentDraftStatusIndicator conversationId="conv-1" />,
		);
		const badge = getByTestId("gb-agent-draft-status-indicator");
		const title = badge.getAttribute("title") ?? "";
		expect(title).toContain("unsafe_active_inquiry_context");
		// The generic fallback must NOT be what the operator sees on hover.
		expect(title).not.toBe("GB-Agent draft");
		// aria-label mirrors the tooltip for screen readers.
		expect(badge.getAttribute("aria-label")).toContain(
			"unsafe_active_inquiry_context",
		);
	});

	it("lets the handoff reason override a caller-provided title on amber cells", () => {
		setRun("conv-1", {
			status: "final",
			phase: "failed",
			handoffReason: "unsafe_active_inquiry_context",
		});
		const { getByTestId } = renderWithIntl(
			<GbAgentDraftStatusIndicator
				conversationId="conv-1"
				title="Draft with me"
			/>,
		);
		const title =
			getByTestId("gb-agent-draft-status-indicator").getAttribute("title") ??
			"";
		expect(title).toContain("unsafe_active_inquiry_context");
	});

	it("keeps the caller-provided title on non-handoff (ready) cells", () => {
		setRun("conv-1", {
			status: "final",
			phase: "ready",
			finalDraftText: "ready text",
		});
		const { getByTestId } = renderWithIntl(
			<GbAgentDraftStatusIndicator
				conversationId="conv-1"
				title="Draft with me"
			/>,
		);
		expect(
			getByTestId("gb-agent-draft-status-indicator").getAttribute("title"),
		).toBe("Draft with me");
	});

	it("shows a red bot icon when generation failed", () => {
		setRun("conv-1", { status: "error", phase: "failed" });
		const { getByTestId } = renderWithIntl(
			<GbAgentDraftStatusIndicator conversationId="conv-1" />,
		);
		const svg = getByTestId("gb-agent-draft-status-indicator").querySelector(
			"svg",
		);
		expect(svg?.getAttribute("class")).toContain("text-destructive");
	});

	it("tracks each conversation independently", () => {
		setRun("conv-1", { status: "streaming", phase: "thinking" });
		setRun("conv-2", {
			status: "final",
			phase: "ready",
			finalDraftText: "ready text",
		});
		const a = renderWithIntl(
			<GbAgentDraftStatusIndicator conversationId="conv-1" />,
		);
		expect(
			a
				.getByTestId("gb-agent-draft-status-indicator")
				.querySelector("svg")
				?.getAttribute("class"),
		).toContain("text-violet-500");
		cleanup();
		const b = renderWithIntl(
			<GbAgentDraftStatusIndicator conversationId="conv-2" />,
		);
		expect(
			b
				.getByTestId("gb-agent-draft-status-indicator")
				.querySelector("svg")
				?.getAttribute("class"),
		).toContain("text-emerald-500");
	});

	// ── Soft-end (PR B): no_reply renders NOTHING ─────────────────────────────

	it("renders no badge for a no_reply terminal disposition", () => {
		setRun("conv-1", {
			status: "final",
			phase: "no_reply",
			terminalDisposition: "no_reply",
			noReplyReason: "soft_close",
		});
		const { queryByTestId } = renderWithIntl(
			<GbAgentDraftStatusIndicator conversationId="conv-1" />,
		);
		expect(queryByTestId("gb-agent-draft-status-indicator")).toBeNull();
	});

	it("never paints amber for a no_reply run even with a stale handoffReason", () => {
		// Regression guard for the pre-PR-B coercion: every non-draft final frame
		// set handoffReason, and any handoffReason painted amber "needs human".
		setRun("conv-1", {
			status: "final",
			phase: "no_reply",
			terminalDisposition: "no_reply",
			handoffReason: "no_reply",
		});
		const { queryByTestId } = renderWithIntl(
			<GbAgentDraftStatusIndicator conversationId="conv-1" />,
		);
		expect(queryByTestId("gb-agent-draft-status-indicator")).toBeNull();
	});

	it("still paints amber for a genuine human_review handoff", () => {
		setRun("conv-1", {
			status: "final",
			phase: "failed",
			terminalDisposition: "human_review",
			handoffReason: "needs_human",
		});
		const svg = renderWithIntl(
			<GbAgentDraftStatusIndicator conversationId="conv-1" />,
		)
			.getByTestId("gb-agent-draft-status-indicator")
			.querySelector("svg");
		expect(svg?.getAttribute("class")).toContain("text-amber-500");
	});

	it("falls back to a server-side human_review draft even when the run soft-ended", () => {
		// A quiet `no_reply` run must not HIDE a real pending non-sendable handoff
		// row for the same conversation: resolveVisual returns null for the run,
		// which lets the server-backed fallbackStatus paint amber as it should.
		setRun("conv-1", {
			status: "final",
			phase: "no_reply",
			terminalDisposition: "no_reply",
		});
		const badge = renderWithIntl(
			<GbAgentDraftStatusIndicator
				conversationId="conv-1"
				fallbackStatus="human_review"
			/>,
		).getByTestId("gb-agent-draft-status-indicator");
		expect(badge.querySelector("svg")?.getAttribute("class")).toContain(
			"text-amber-500",
		);
	});

	it("renders nothing for a soft-ended run with no server-side draft", () => {
		setRun("conv-1", {
			status: "final",
			phase: "no_reply",
			terminalDisposition: "no_reply",
		});
		const { queryByTestId } = renderWithIntl(
			<GbAgentDraftStatusIndicator
				conversationId="conv-1"
				fallbackStatus={null}
			/>,
		);
		expect(queryByTestId("gb-agent-draft-status-indicator")).toBeNull();
	});
});
