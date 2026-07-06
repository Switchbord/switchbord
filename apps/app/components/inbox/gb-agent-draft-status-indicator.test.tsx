import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	IDLE_RUN,
	useGbAgentDraftRunsStore,
} from "@/stores/gb-agent-draft-runs-store";
import { GbAgentDraftStatusIndicator } from "./gb-agent-draft-status-indicator";

const setRun = (conversationId: string, patch: Record<string, unknown>) =>
	useGbAgentDraftRunsStore.getState().setRun(conversationId, patch as never);

describe("GbAgentDraftStatusIndicator", () => {
	beforeEach(() => {
		useGbAgentDraftRunsStore.setState({ runs: {} });
	});
	afterEach(cleanup);

	it("renders nothing when there is no run for the conversation", () => {
		const { queryByTestId } = render(
			<GbAgentDraftStatusIndicator conversationId="conv-1" />,
		);
		expect(queryByTestId("gb-agent-draft-status-indicator")).toBeNull();
	});

	it("renders nothing for an idle or cancelled run", () => {
		setRun("conv-1", IDLE_RUN);
		const { queryByTestId, rerender } = render(
			<GbAgentDraftStatusIndicator conversationId="conv-1" />,
		);
		expect(queryByTestId("gb-agent-draft-status-indicator")).toBeNull();
		setRun("conv-1", { status: "cancelled", phase: "cancelled" });
		rerender(<GbAgentDraftStatusIndicator conversationId="conv-1" />);
		expect(queryByTestId("gb-agent-draft-status-indicator")).toBeNull();
	});

	it("shows a spinning violet bot icon (60 rpm) while streaming", () => {
		setRun("conv-1", { status: "streaming", phase: "thinking" });
		const { getByTestId } = render(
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
		const { getByTestId } = render(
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
		const { getByTestId } = render(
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
		const { getByTestId } = render(
			<GbAgentDraftStatusIndicator conversationId="conv-1" />,
		);
		const svg = getByTestId("gb-agent-draft-status-indicator").querySelector(
			"svg",
		);
		expect(svg?.getAttribute("class")).toContain("text-amber-500");
	});

	it("shows a red bot icon when generation failed", () => {
		setRun("conv-1", { status: "error", phase: "failed" });
		const { getByTestId } = render(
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
		const a = render(<GbAgentDraftStatusIndicator conversationId="conv-1" />);
		expect(
			a
				.getByTestId("gb-agent-draft-status-indicator")
				.querySelector("svg")
				?.getAttribute("class"),
		).toContain("text-violet-500");
		cleanup();
		const b = render(<GbAgentDraftStatusIndicator conversationId="conv-2" />);
		expect(
			b
				.getByTestId("gb-agent-draft-status-indicator")
				.querySelector("svg")
				?.getAttribute("class"),
		).toContain("text-emerald-500");
	});
});
