import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	type ConnectorDraftPreview,
	type ConnectorDraftSource,
	extractConnectorDraftPreview,
} from "../../lib/connector-draft-preview";
import messages from "../../messages/en.json";
import { GbAgentHandoffPreviewCard } from "./gb-agent-handoff-preview-card";

const renderWithIntl = (children: ReactNode) =>
	render(
		<NextIntlClientProvider locale="en" messages={messages}>
			{children}
		</NextIntlClientProvider>,
	);

const buildPreview = (
	overrides: Partial<ConnectorDraftPreview> = {},
): ConnectorDraftPreview => ({
	kind: "human_review",
	connectorId: "gb-customer-agent",
	handoffPreview: {
		handoffType: "payment_document_followup",
		recommendedQueue: "finance-ops",
		openTasks: ["verify invoice", "ping client"],
		requiredVerification: ["check VAT"],
		dryRunBoundary: ["no autosend", "no CRM writes"],
	},
	trip: null,
	proposedActions: [
		{ type: "mark_unread", label: "Mark unread" },
		{ type: "create_operator_task", label: "Create operator task" },
	],
	evidence: [
		{ type: "message", id: "msg-1" },
		{ type: "message", id: "msg-2" },
		{
			type: "connector",
			id: "evidence-3",
			url: "https://safe.example/path",
		},
		{ type: "connector", id: "evidence-4" },
		{ type: "external_reference", id: "ext-5", quote: "external doc" },
		{ type: "message", id: "msg-6" },
		{ type: "message", id: "msg-7" },
	],
	...overrides,
});

afterEach(() => {
	cleanup();
	vi.unstubAllEnvs();
});

describe("GbAgentHandoffPreviewCard", () => {
	it("renders the human-review subtitle and connector badge", () => {
		renderWithIntl(
			<GbAgentHandoffPreviewCard
				preview={buildPreview()}
				proposedAtLabel="just now"
				onDismiss={() => {}}
			/>,
		);
		expect(screen.getByText("🧭 Agent handoff preview")).toBeTruthy();
		expect(screen.getByText("Human review")).toBeTruthy();
		expect(screen.getByText("gb-customer-agent")).toBeTruthy();
		expect(screen.getByText("payment_document_followup")).toBeTruthy();
	});

	it("renders handoff packet sections only when each is non-empty", () => {
		renderWithIntl(
			<GbAgentHandoffPreviewCard
				preview={buildPreview({
					handoffPreview: {
						handoffType: "booking_admin",
						recommendedQueue: undefined,
						openTasks: ["task A"],
						requiredVerification: [],
						dryRunBoundary: [],
					},
				})}
				proposedAtLabel="now"
				onDismiss={() => {}}
			/>,
		);
		expect(screen.getByText("Open tasks")).toBeTruthy();
		expect(screen.queryByText("Recommended queue")).toBeNull();
		expect(screen.queryByText("Required verification")).toBeNull();
		expect(screen.queryByText("Dry-run boundary")).toBeNull();
	});

	it("renders proposed actions with a Review-only sub-label", () => {
		renderWithIntl(
			<GbAgentHandoffPreviewCard
				preview={buildPreview()}
				proposedAtLabel="now"
				onDismiss={() => {}}
			/>,
		);
		expect(screen.getByText("Proposed review actions")).toBeTruthy();
		expect(screen.getByText("Mark unread")).toBeTruthy();
		// Multiple chips show Review-only — count >= 2.
		expect(screen.getAllByText("Review-only").length).toBeGreaterThanOrEqual(2);
	});

	it("does not render a proposed-actions section when there are no actions", () => {
		renderWithIntl(
			<GbAgentHandoffPreviewCard
				preview={buildPreview({ proposedActions: [] })}
				proposedAtLabel="now"
				onDismiss={() => {}}
			/>,
		);
		expect(screen.queryByText("Proposed review actions")).toBeNull();
	});

	it("renders mono message ids and truncates evidence beyond 5 entries", () => {
		renderWithIntl(
			<GbAgentHandoffPreviewCard
				preview={buildPreview()}
				proposedAtLabel="now"
				onDismiss={() => {}}
			/>,
		);
		expect(screen.getByText("msg-1")).toBeTruthy();
		expect(screen.getByText("msg-2")).toBeTruthy();
		// Only the first 5 visible: msg-1, msg-2, evidence-3, evidence-4, ext-5
		expect(screen.queryByText("msg-6")).toBeNull();
		expect(screen.queryByText("msg-7")).toBeNull();
		// 7 total - 5 visible = 2 hidden
		expect(screen.getByText("+2 more")).toBeTruthy();
	});

	it("only renders connector evidence as a link when the URL is safe https", () => {
		renderWithIntl(
			<GbAgentHandoffPreviewCard
				preview={buildPreview()}
				proposedAtLabel="now"
				onDismiss={() => {}}
			/>,
		);
		const safeLink = screen.getByRole("link", {
			name: /Connector evidence: evidence-3/,
		});
		expect(safeLink.getAttribute("href")).toBe("https://safe.example/path");
		// evidence-4 has no url — should not render as a link
		const unsafeLabel = screen.getByText("Connector evidence: evidence-4");
		expect(unsafeLabel.tagName).not.toBe("A");
	});

	it("renders checkout-link external_reference evidence as an operator-only link", () => {
		const checkoutUrl =
			"https://www.gbviaggi.it/book/porto-rhoca-12-19-7-26-2ad";
		renderWithIntl(
			<GbAgentHandoffPreviewCard
				preview={buildPreview({
					evidence: [
						{
							type: "external_reference",
							id: "checkout_link:porto-rhoca-12-19-7-26-2ad",
							url: checkoutUrl,
							quote:
								"Checkout link for Villaggio Porto Rhoca, 2026-07-12 to 2026-07-19, 2 adults.",
						},
					],
				})}
				proposedAtLabel="now"
				onDismiss={() => {}}
			/>,
		);

		const checkoutLink = screen.getByRole("link", {
			name: /Checkout link for Villaggio Porto Rhoca/,
		});
		expect(checkoutLink.getAttribute("href")).toBe(checkoutUrl);
		expect(screen.queryByText(/sourceRowPlan/i)).toBeNull();
	});

	it("calls onDismiss when the Dismiss button is clicked", () => {
		const onDismiss = vi.fn();
		renderWithIntl(
			<GbAgentHandoffPreviewCard
				preview={buildPreview()}
				proposedAtLabel="now"
				onDismiss={onDismiss}
			/>,
		);
		fireEvent.click(screen.getByTestId("gb-agent-handoff-preview-dismiss"));
		expect(onDismiss).toHaveBeenCalledTimes(1);
	});

	it("does not render an Accept/Send button", () => {
		renderWithIntl(
			<GbAgentHandoffPreviewCard
				preview={buildPreview()}
				proposedAtLabel="now"
				onDismiss={() => {}}
			/>,
		);
		expect(screen.queryByRole("button", { name: /accept/i })).toBeNull();
		expect(screen.queryByRole("button", { name: /send/i })).toBeNull();
		expect(screen.queryByRole("button", { name: /accept & send/i })).toBeNull();
	});

	it("never renders a sendable draft body for human_review drafts", () => {
		// The card has no `content` prop. The closest path is `agentNote`,
		// which is rendered inside a subdued block — but it must be the
		// "Agent note" block, never positioned/styled as a customer-visible
		// body.
		const customerBody = "PII customer body — should never render here";
		renderWithIntl(
			<GbAgentHandoffPreviewCard
				preview={buildPreview()}
				proposedAtLabel="now"
				onDismiss={() => {}}
			/>,
		);
		expect(screen.queryByText(customerBody)).toBeNull();
		cleanup();
		// Even if a defensive caller leaks content into `agentNote`, the heading
		// must be the subdued "Agent note" label, not framed as a draft body.
		renderWithIntl(
			<GbAgentHandoffPreviewCard
				preview={buildPreview()}
				proposedAtLabel="now"
				onDismiss={() => {}}
				agentNote="Agent reasoning, not for customer"
			/>,
		);
		expect(screen.getByText("Agent note")).toBeTruthy();
	});

	it("renders the 'Why this needs human review' trip section when trip is present", () => {
		renderWithIntl(
			<GbAgentHandoffPreviewCard
				preview={buildPreview({
					trip: {
						id: "draft-stream-safety:unsafe_active_inquiry_context",
						reason: "unsafe_active_inquiry_context",
						boundary: "operator_review_required",
						trippedCheck: "pii_boundary_active_inquiry",
						blockedActions: [],
					},
				})}
				proposedAtLabel="now"
				onDismiss={() => {}}
			/>,
		);
		expect(screen.getByTestId("gb-agent-handoff-trip")).toBeTruthy();
		expect(screen.getByText("Why this needs human review")).toBeTruthy();
		expect(
			screen.getByText("draft-stream-safety:unsafe_active_inquiry_context"),
		).toBeTruthy();
		expect(screen.getByText("unsafe_active_inquiry_context")).toBeTruthy();
		expect(screen.getByText("operator_review_required")).toBeTruthy();
		expect(
			screen.getByText("pii_boundary_active_inquiry", { exact: false }),
		).toBeTruthy();
	});

	it("renders blockedActions for the unsafe_customer_context trip shape (no trippedCheck)", () => {
		renderWithIntl(
			<GbAgentHandoffPreviewCard
				preview={buildPreview({
					trip: {
						id: "draft-run-safety:unsafe_customer_context",
						reason: "unsafe_customer_visible_context_detected",
						boundary: "operator_review_required",
						blockedActions: [
							"no_customer_visible_echo",
							"no_fake_checkout_url",
							"no_secret_or_raw_phone_passthrough",
						],
					},
				})}
				proposedAtLabel="now"
				onDismiss={() => {}}
			/>,
		);
		expect(screen.getByTestId("gb-agent-handoff-trip")).toBeTruthy();
		expect(
			screen.getByText(
				"no_customer_visible_echo, no_fake_checkout_url, no_secret_or_raw_phone_passthrough",
			),
		).toBeTruthy();
	});

	it("does not render the trip section when trip is null", () => {
		renderWithIntl(
			<GbAgentHandoffPreviewCard
				preview={buildPreview({ trip: null })}
				proposedAtLabel="now"
				onDismiss={() => {}}
			/>,
		);
		expect(screen.queryByTestId("gb-agent-handoff-trip")).toBeNull();
		expect(screen.queryByText("Why this needs human review")).toBeNull();
	});

	it("renders an id-only trip section without reason/check/boundary rows", () => {
		renderWithIntl(
			<GbAgentHandoffPreviewCard
				preview={buildPreview({
					trip: {
						id: "draft-stream-safety:unsafe_model_output",
						blockedActions: [],
					},
				})}
				proposedAtLabel="now"
				onDismiss={() => {}}
			/>,
		);
		expect(screen.getByTestId("gb-agent-handoff-trip")).toBeTruthy();
		expect(
			screen.getByText("draft-stream-safety:unsafe_model_output"),
		).toBeTruthy();
		// No reason label when the trip carries only an id.
		expect(screen.queryByText("Reason:")).toBeNull();
	});
});

// ─────────────────────────────────────────────────────────────────────────────
// Feature-flag-off integration test
//
// The spec requires that with `inbox.gbAgentHandoffPreview` OFF, a draft with
// `route === "human_review"` and full GBCA metadata renders the legacy thin
// "Human review" badge — NOT Variant B. We mount a thin shim around the
// render site that mirrors the parent's branch logic from `inbox-workspace.tsx`.
// ─────────────────────────────────────────────────────────────────────────────

import { useFeatureFlag } from "@repo/design-system/components/ui/feature-flags";

import { shouldRenderHandoffPreview } from "../../lib/connector-draft-preview";

interface PendingDraftShim {
	readonly route: string | null;
	readonly content: string;
	readonly metadata: Record<string, unknown>;
}

function PendingDraftShim({ draft }: { draft: PendingDraftShim }) {
	const source: ConnectorDraftSource = {
		source: "ai_agent",
		content: draft.content,
		route: draft.route,
		metadata: draft.metadata,
	};
	const preview = extractConnectorDraftPreview(source);
	const handoffPreviewEnabled = useFeatureFlag("inbox.gbAgentHandoffPreview");
	// IMPORTANT: use the same `shouldRenderHandoffPreview` predicate that
	// inbox-workspace.tsx uses, so this integration test fails (rather than
	// silently passing) if someone later changes the gating logic in the
	// parent without updating the helper.
	if (shouldRenderHandoffPreview(handoffPreviewEnabled, preview)) {
		return (
			<GbAgentHandoffPreviewCard
				preview={preview}
				proposedAtLabel="now"
				onDismiss={() => {}}
			/>
		);
	}
	// Legacy thin "Human review" badge fallback (matches the existing inbox path).
	return (
		<div data-testid="legacy-pending-draft-card">
			<span data-testid="legacy-human-review-badge">Human review</span>
			<div className="whitespace-pre-wrap">{draft.content}</div>
		</div>
	);
}

const humanReviewDraftWithFullMetadata = (): PendingDraftShim => ({
	route: "human_review",
	content: "",
	metadata: {
		finalizerVersion: "v1",
		connectorResponseVersion: "connector_draft_run_response_v1",
		connector: {
			id: "gb-customer-agent",
			runId: "run-abc",
			version: "1",
		},
		status: "human_review",
		evidence: [
			{ type: "message", id: "msg-1" },
			{
				type: "connector",
				id: "h-1",
				quote: JSON.stringify({
					handoffType: "payment_document_followup",
					recommendedQueue: "finance-ops",
					openTasks: ["verify invoice"],
					requiredVerification: ["check VAT"],
					dryRunBoundary: ["no autosend"],
				}),
			},
		],
		proposedActions: [
			{
				type: "mark_unread",
				label: "Mark unread",
				requiresHumanApproval: true,
			},
		],
	},
});

describe("PendingDraftShim feature-flag gating", () => {
	it("does NOT render Variant B when inbox.gbAgentHandoffPreview is OFF (default)", () => {
		// Default OFF — no env var set.
		vi.stubEnv("NEXT_PUBLIC_FLAG_INBOX_GB_AGENT_HANDOFF_PREVIEW", "");
		renderWithIntl(
			<PendingDraftShim draft={humanReviewDraftWithFullMetadata()} />,
		);
		// Variant B's title text must be absent.
		expect(screen.queryByText("🧭 Agent handoff preview")).toBeNull();
		expect(screen.queryByTestId("gb-agent-handoff-preview-card")).toBeNull();
		// Legacy thin badge must still be present.
		expect(screen.getByTestId("legacy-human-review-badge")).toBeTruthy();
	});

	it("renders Variant B only when inbox.gbAgentHandoffPreview is ON", () => {
		vi.stubEnv("NEXT_PUBLIC_FLAG_INBOX_GB_AGENT_HANDOFF_PREVIEW", "true");
		renderWithIntl(
			<PendingDraftShim draft={humanReviewDraftWithFullMetadata()} />,
		);
		expect(screen.getByText("🧭 Agent handoff preview")).toBeTruthy();
		expect(screen.getByTestId("gb-agent-handoff-preview-card")).toBeTruthy();
	});
});
