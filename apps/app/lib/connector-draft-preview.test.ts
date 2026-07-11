import { describe, expect, it } from "vitest";
import {
	type ConnectorDraftSource,
	extractConnectorDraftPreview,
	shouldRenderHandoffPreview,
} from "./connector-draft-preview";

const baseConnectorMetadata = (overrides: Record<string, unknown> = {}) => ({
	finalizerVersion: "v1",
	connectorResponseVersion: "connector_draft_run_response_v1",
	connector: { id: "gb-customer-agent", runId: "run-abc", version: "1" },
	status: "draft_created",
	evidence: [{ type: "message", id: "msg-1" }],
	proposedActions: [],
	policyDecisions: {
		draftOnly: true,
		externalSendQueued: false,
		requiresHumanApproval: true,
		blockedBy: [],
		idempotency: "unique_index",
	},
	...overrides,
});

const draftReply = (
	overrides: Partial<ConnectorDraftSource> = {},
): ConnectorDraftSource => ({
	source: "ai_agent",
	content: "Hi there!",
	route: "draft_reply",
	metadata: baseConnectorMetadata(),
	...overrides,
});

const humanReview = (
	metaOverrides: Record<string, unknown> = {},
): ConnectorDraftSource => ({
	source: "ai_agent",
	content: null,
	route: "human_review",
	metadata: baseConnectorMetadata({
		status: "human_review",
		...metaOverrides,
	}),
});

describe("extractConnectorDraftPreview", () => {
	it("returns null for legacy non-connector drafts", () => {
		const result = extractConnectorDraftPreview({
			source: "operator",
			content: "manual draft",
			route: "draft_reply",
			metadata: null,
		});
		expect(result).toBeNull();
	});

	it("returns null when metadata has neither connector.id nor connectorResponse", () => {
		const result = extractConnectorDraftPreview({
			source: "ai_agent",
			content: "x",
			route: "draft_reply",
			metadata: { status: "draft_created" },
		});
		expect(result).toBeNull();
	});

	it("returns human_review kind when route is human_review even with missing draft content", () => {
		const result = extractConnectorDraftPreview(humanReview());
		expect(result).not.toBeNull();
		expect(result?.kind).toBe("human_review");
	});

	it("returns human_review kind when metadata.status is human_review and route is not set", () => {
		const result = extractConnectorDraftPreview({
			source: "ai_agent",
			content: null,
			route: null,
			metadata: baseConnectorMetadata({ status: "human_review" }),
		});
		expect(result?.kind).toBe("human_review");
	});

	it("returns draft_reply kind by default", () => {
		const result = extractConnectorDraftPreview(draftReply());
		expect(result?.kind).toBe("draft_reply");
	});

	it("exposes the connector id", () => {
		const result = extractConnectorDraftPreview(draftReply());
		expect(result?.connectorId).toBe("gb-customer-agent");
	});

	it("parses a JSON-quote handoff packet from a connector-type evidence entry", () => {
		const packet = {
			handoffType: "payment_document_followup",
			recommendedQueue: "finance-ops",
			openTasks: ["verify invoice", "ping client"],
			requiredVerification: ["check VAT"],
			dryRunBoundary: ["no autosend", "no CRM writes"],
		};
		const result = extractConnectorDraftPreview(
			humanReview({
				evidence: [
					{ type: "message", id: "msg-1" },
					{
						type: "connector",
						id: "handoff-1",
						quote: JSON.stringify(packet),
					},
				],
			}),
		);
		expect(result?.handoffPreview).not.toBeNull();
		expect(result?.handoffPreview?.handoffType).toBe(
			"payment_document_followup",
		);
		expect(result?.handoffPreview?.recommendedQueue).toBe("finance-ops");
		expect(result?.handoffPreview?.openTasks).toEqual([
			"verify invoice",
			"ping client",
		]);
		expect(result?.handoffPreview?.dryRunBoundary).toEqual([
			"no autosend",
			"no CRM writes",
		]);
	});

	it("parses the GBCA safety trip from connector-type evidence quote", () => {
		const result = extractConnectorDraftPreview(
			humanReview({
				evidence: [
					{ id: "conv-1", type: "conversation" },
					{
						id: "draft-stream-safety:unsafe_active_inquiry_context",
						type: "connector",
						quote: JSON.stringify({
							reason: "unsafe_active_inquiry_context",
							boundary: "operator_review_required",
							trippedCheck: "pii_boundary_active_inquiry",
							fragment: "some internal fragment we ignore",
						}),
					},
				],
			}),
		);
		expect(result?.trip).toEqual({
			id: "draft-stream-safety:unsafe_active_inquiry_context",
			reason: "unsafe_active_inquiry_context",
			boundary: "operator_review_required",
			trippedCheck: "pii_boundary_active_inquiry",
			blockedActions: [],
		});
	});

	it("parses blockedActions from the unsafe_customer_context trip shape (no trippedCheck)", () => {
		const result = extractConnectorDraftPreview(
			humanReview({
				evidence: [
					{ id: "msg-1", type: "message" },
					{
						id: "draft-run-safety:unsafe_customer_context",
						type: "connector",
						quote: JSON.stringify({
							reason: "unsafe_customer_visible_context_detected",
							boundary: "operator_review_required",
							blockedActions: [
								"no_customer_visible_echo",
								"no_fake_checkout_url",
								"no_secret_or_raw_phone_passthrough",
							],
						}),
					},
				],
			}),
		);
		expect(result?.trip).toEqual({
			id: "draft-run-safety:unsafe_customer_context",
			reason: "unsafe_customer_visible_context_detected",
			boundary: "operator_review_required",
			blockedActions: [
				"no_customer_visible_echo",
				"no_fake_checkout_url",
				"no_secret_or_raw_phone_passthrough",
			],
		});
	});

	it("returns an id-only trip when the connector evidence has no quote", () => {
		const result = extractConnectorDraftPreview(
			humanReview({
				evidence: [
					{ id: "conv-1", type: "conversation" },
					{
						id: "draft-stream-safety:unsafe_active_inquiry_context",
						type: "connector",
					},
				],
			}),
		);
		expect(result?.trip).toEqual({
			id: "draft-stream-safety:unsafe_active_inquiry_context",
			blockedActions: [],
		});
		expect(result?.trip?.reason).toBeUndefined();
		expect(result?.trip?.boundary).toBeUndefined();
		expect(result?.trip?.trippedCheck).toBeUndefined();
	});

	it("returns a null trip when there is no connector-type evidence", () => {
		const result = extractConnectorDraftPreview(
			humanReview({
				evidence: [{ id: "conv-1", type: "conversation" }],
			}),
		);
		expect(result?.trip).toBeNull();
	});

	it("returns an id-only trip when the connector evidence quote is malformed JSON", () => {
		const result = extractConnectorDraftPreview(
			humanReview({
				evidence: [
					{
						id: "draft-stream-safety:unsafe_model_output",
						type: "connector",
						quote: "{not valid json",
					},
				],
			}),
		);
		expect(result?.trip).toEqual({
			id: "draft-stream-safety:unsafe_model_output",
			blockedActions: [],
		});
	});

	it("clamps oversized handoff packet arrays to a safe maximum", () => {
		const huge = Array.from({ length: 30 }, (_, i) => `task ${i + 1}`);
		const result = extractConnectorDraftPreview(
			humanReview({
				evidence: [
					{
						type: "connector",
						id: "h-1",
						quote: JSON.stringify({
							handoffType: "x",
							openTasks: huge,
						}),
					},
				],
			}),
		);
		expect(result?.handoffPreview?.openTasks.length).toBeLessThanOrEqual(12);
		expect(result?.handoffPreview?.openTasks.length).toBeGreaterThan(0);
	});

	it("drops evidence URLs that are not https", () => {
		const result = extractConnectorDraftPreview(
			humanReview({
				evidence: [
					{
						type: "connector",
						id: "c-1",
						url: "http://example.com/insecure",
					},
				],
			}),
		);
		expect(result?.evidence[0]?.url).toBeUndefined();
	});

	it("drops evidence URLs containing userinfo, query, or fragment", () => {
		const result = extractConnectorDraftPreview(
			humanReview({
				evidence: [
					{ type: "connector", id: "a", url: "https://user:pw@x.test/" },
					{ type: "connector", id: "b", url: "https://x.test/?token=abc" },
					{ type: "connector", id: "c", url: "https://x.test/#frag" },
					{ type: "connector", id: "d", url: "https://x.test/path" },
				],
			}),
		);
		expect(result?.evidence[0]?.url).toBeUndefined();
		expect(result?.evidence[1]?.url).toBeUndefined();
		expect(result?.evidence[2]?.url).toBeUndefined();
		expect(result?.evidence[3]?.url).toBe("https://x.test/path");
	});

	it("keeps safe GBViaggi checkout-link evidence URLs for operator-only preview", () => {
		const checkoutUrl =
			"https://www.gbviaggi.it/book/porto-rhoca-12-19-7-26-2ad";
		const result = extractConnectorDraftPreview(
			draftReply({
				metadata: baseConnectorMetadata({
					evidence: [
						{
							type: "external_reference",
							id: "checkout_link:porto-rhoca-12-19-7-26-2ad",
							url: checkoutUrl,
							quote:
								"Checkout link for Villaggio Porto Rhoca, 2026-07-12 to 2026-07-19, 2 adults.",
						},
					],
				}),
			}),
		);

		expect(result?.kind).toBe("draft_reply");
		expect(result?.evidence).toEqual([
			{
				type: "external_reference",
				id: "checkout_link:porto-rhoca-12-19-7-26-2ad",
				url: checkoutUrl,
				quote:
					"Checkout link for Villaggio Porto Rhoca, 2026-07-12 to 2026-07-19, 2 adults.",
			},
		]);
	});

	it("filters proposed actions whose requiresHumanApproval is not literal true", () => {
		const result = extractConnectorDraftPreview(
			humanReview({
				proposedActions: [
					{
						type: "mark_unread",
						label: "Mark unread",
						requiresHumanApproval: true,
					},
					{
						type: "assign_queue",
						label: "Assign",
						requiresHumanApproval: false,
					},
					{ type: "auto_send", label: "Auto-send" },
					{ type: "do_thing", requiresHumanApproval: "true" },
				],
			}),
		);
		expect(result?.proposedActions.map((a) => a.type)).toEqual(["mark_unread"]);
	});

	it("does not expose tagLabel or journeyKey on proposed actions", () => {
		const result = extractConnectorDraftPreview(
			humanReview({
				proposedActions: [
					{
						type: "add_tag",
						label: "Add tag",
						tagLabel: "vip",
						journeyKey: "premium",
						requiresHumanApproval: true,
					},
				],
			}),
		);
		const action = result?.proposedActions[0];
		expect(action?.label).toBe("Add tag");
		expect(action as unknown as Record<string, unknown>).not.toHaveProperty(
			"tagLabel",
		);
		expect(action as unknown as Record<string, unknown>).not.toHaveProperty(
			"journeyKey",
		);
	});

	it("caps evidence at 8 entries", () => {
		const big = Array.from({ length: 20 }, (_, i) => ({
			type: "message" as const,
			id: `msg-${i}`,
		}));
		const result = extractConnectorDraftPreview(humanReview({ evidence: big }));
		expect(result?.evidence.length).toBe(8);
	});

	it("never throws on totally malformed metadata", () => {
		const seeds: unknown[] = [
			{ metadata: { connector: { id: "x" }, evidence: 42 } },
			{
				metadata: {
					connector: { id: "x" },
					evidence: [null, 1, "string", { type: "message" }],
				},
			},
			{
				metadata: {
					connector: { id: "x" },
					proposedActions: [null, 5, { type: 1 }],
				},
			},
			{
				metadata: {
					connector: { id: "x" },
					evidence: [{ type: "connector", id: "h", quote: "{not json" }],
				},
			},
		];
		for (const seed of seeds) {
			expect(() =>
				extractConnectorDraftPreview({
					source: "ai_agent",
					...(seed as ConnectorDraftSource),
				}),
			).not.toThrow();
		}
	});

	it("does not surface secret-sensitive fields even when present in metadata", () => {
		const result = extractConnectorDraftPreview(
			humanReview({
				connector: {
					id: "gb-customer-agent",
					runId: "sensitive-run-id",
					version: "1",
					"gb-agent-tool-surface-token": "SECRET",
				},
				endpoint: "https://internal/agent",
			}),
		);
		const serialized = JSON.stringify(result);
		expect(serialized).not.toContain("SECRET");
		expect(serialized).not.toContain("sensitive-run-id");
		expect(serialized).not.toContain("internal/agent");
	});
});

describe("shouldRenderHandoffPreview", () => {
	const humanReviewPreview = extractConnectorDraftPreview({
		source: "ai_agent",
		route: "human_review",
		metadata: { connector: { id: "gb-customer-agent" } },
	});
	const draftReplyPreview = extractConnectorDraftPreview({
		source: "ai_agent",
		route: "draft_reply",
		metadata: { connector: { id: "gb-customer-agent" } },
	});

	it("returns false when the flag is OFF, regardless of the preview", () => {
		expect(shouldRenderHandoffPreview(false, humanReviewPreview)).toBe(false);
		expect(shouldRenderHandoffPreview(false, draftReplyPreview)).toBe(false);
		expect(shouldRenderHandoffPreview(false, null)).toBe(false);
	});

	it("returns false when the flag is ON but the preview is not human_review", () => {
		expect(shouldRenderHandoffPreview(true, draftReplyPreview)).toBe(false);
		expect(shouldRenderHandoffPreview(true, null)).toBe(false);
	});

	it("returns true only when the flag is ON and the preview is human_review", () => {
		expect(shouldRenderHandoffPreview(true, humanReviewPreview)).toBe(true);
	});

	it("treats non-true flag values as OFF (strict identity)", () => {
		// Deliberately probe runtime behavior with a non-boolean shape.
		const truthy: unknown = 1;
		expect(
			shouldRenderHandoffPreview(truthy as boolean, humanReviewPreview),
		).toBe(false);
	});
});
