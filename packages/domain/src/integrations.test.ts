import { describe, expect, it } from "vitest";
import {
	connectorActionIdSchema,
	connectorDraftRunRequestV1Schema,
	connectorDraftRunResponseV1Schema,
	connectorManifestV1Schema,
	connectorResponseStopsAutonomousContinuation,
	connectorResponseSuppressesFollowups,
} from "./integrations";

const gbAgentManifest = {
	version: "connector_manifest_v1",
	id: "gb-customer-agent",
	name: "GB customer agent",
	kind: "external_agent",
	description: "Draft-only GB/Travio customer-support and booking reasoning.",
	capabilities: [
		{
			id: "draft.run",
			label: "Draft a customer reply",
			type: "draft_run",
			draftOnly: true,
			requiresHumanApproval: true,
		},
	],
	actions: [
		{
			id: "draft.run",
			label: "Run draft agent",
			capabilityId: "draft.run",
			draftOnly: true,
			requiresHumanApproval: true,
			inputSchema: {
				type: "object",
				properties: { text: { type: "string" } },
				required: ["text"],
			},
		},
	],
	events: [
		{
			id: "draft.created",
			label: "Draft created",
			direction: "inbound",
		},
	],
	auth: { type: "bearer_token", secretKind: "gb-agent-tool-surface-token" },
	endpoints: {
		draftRunUrl: "https://gb-customer-agent.example.com/api/agent/draft-run",
	},
} as const;

const draftRunRequest = {
	version: "connector_draft_run_request_v1",
	connectorId: "gb-customer-agent",
	actionId: "draft.run",
	runId: "gb-run-1",
	workspaceId: "workspace-1",
	conversation: {
		id: "conversation-1",
		channel: { provider: "whatsapp", id: "channel-1" },
		locale: "it",
	},
	contact: {
		id: "contact-1",
		phoneE164Redacted: "***2222",
		displayName: "Maria",
	},
	messages: [
		{
			id: "message-1",
			direction: "inbound",
			body: "Vorrei un preventivo per luglio in Calabria",
			createdAt: "2026-05-19T03:00:00.000Z",
		},
	],
	context: {
		campaignId: "campaign-1",
		campaignRecipientId: "recipient-1",
		campaignSummary: {
			source: "ad",
			campaignName: "Estate Calabria",
			adName: "Porto Rhoca family ad",
			headline: "Mare in Calabria per famiglie",
			body: "Porto Rhoca, giugno, bimbi gratis",
		},
		allowedActions: ["draft_reply", "human_review"],
	},
} as const;

describe("connector integration contracts", () => {
	it("accepts a generic draft-only gb-agent manifest without GB-specific core fields", () => {
		expect(connectorManifestV1Schema.parse(gbAgentManifest)).toEqual(
			gbAgentManifest,
		);
	});

	it("rejects connector action ids that look like arbitrary instructions", () => {
		expect(connectorActionIdSchema.parse("draft.run")).toBe("draft.run");
		expect(() => connectorActionIdSchema.parse("Send WhatsApp now")).toThrow();
		expect(() =>
			connectorActionIdSchema.parse("draft run; delete consent"),
		).toThrow();
	});

	it("enforces the Switchbord side-effect boundary for external agents", () => {
		expect(() =>
			connectorManifestV1Schema.parse({
				...gbAgentManifest,
				capabilities: [
					{
						id: "message.send",
						label: "Send message",
						type: "customer_message_send",
						draftOnly: false,
						requiresHumanApproval: false,
					},
				],
			}),
		).toThrow(/External agent connectors must be draft-only/);
	});

	it("rejects external agents that expose generic tool or webhook execution surfaces", () => {
		for (const type of ["tool_call", "webhook_trigger"] as const) {
			expect(() =>
				connectorManifestV1Schema.parse({
					...gbAgentManifest,
					capabilities: [
						gbAgentManifest.capabilities[0],
						{
							id: `${type}.run`,
							label: "Unsafe external execution",
							type,
							draftOnly: true,
							requiresHumanApproval: true,
						},
					],
				}),
			).toThrow(/External agent connectors must be draft-only/);
		}
	});

	it("rejects duplicate connector capability, action, and event ids", () => {
		expect(() =>
			connectorManifestV1Schema.parse({
				...gbAgentManifest,
				capabilities: [
					gbAgentManifest.capabilities[0],
					{ ...gbAgentManifest.capabilities[0], label: "Duplicate" },
				],
			}),
		).toThrow(/duplicate capability id/);

		expect(() =>
			connectorManifestV1Schema.parse({
				...gbAgentManifest,
				actions: [
					gbAgentManifest.actions[0],
					{ ...gbAgentManifest.actions[0], label: "Duplicate" },
				],
			}),
		).toThrow(/duplicate action id/);

		expect(() =>
			connectorManifestV1Schema.parse({
				...gbAgentManifest,
				events: [
					gbAgentManifest.events[0],
					{ ...gbAgentManifest.events[0], label: "Duplicate" },
				],
			}),
		).toThrow(/duplicate event id/);
	});

	it("rejects external-agent manifest schemas that advertise unsafe payload fields", () => {
		for (const unsafeField of [
			"rawPayload",
			"phone_e164",
			"auto-send",
		] as const) {
			expect(() =>
				connectorManifestV1Schema.parse({
					...gbAgentManifest,
					actions: [
						{
							...gbAgentManifest.actions[0],
							inputSchema: {
								type: "object",
								properties: { [unsafeField]: { type: "string" } },
							},
						},
					],
				}),
			).toThrow(/unsafe external-agent schema field/);

			expect(() =>
				connectorManifestV1Schema.parse({
					...gbAgentManifest,
					events: [
						{
							...gbAgentManifest.events[0],
							payloadSchema: {
								type: "object",
								properties: { [unsafeField]: { type: "string" } },
							},
						},
					],
				}),
			).toThrow(/unsafe external-agent schema field/);
		}
	});

	it("accepts a redaction-safe draft-run request from Switchbord", () => {
		expect(connectorDraftRunRequestV1Schema.parse(draftRunRequest)).toEqual(
			draftRunRequest,
		);
	});

	it("accepts full active-inquiry context for GB-Agent playground parity", () => {
		const parsed = connectorDraftRunRequestV1Schema.parse({
			...draftRunRequest,
			context: {
				...draftRunRequest.context,
				activeInquiry: {
					version: "switchbord_active_inquiry_v1",
					latestInboundMessageId: "message-1",
					startedAtMessageId: "message-1",
					transcriptText:
						"Source 1: meta_ad · Estate Calabria · Porto Rhoca family ad\nConversation:\nINBOUND Vorrei un preventivo per luglio in Calabria",
					messages: [
						{
							...draftRunRequest.messages[0],
							senderLabel: "Maria",
							flowResponseText:
								"Flow Response:\nDomanda: Date\nRisposta: 12-19 luglio",
						},
					],
					sourceCards: [
						{
							type: "meta_ad",
							headline: "Mare in Calabria per famiglie",
							body: "Porto Rhoca, luglio, bimbi gratis",
							sourceUrl: "https://fb.me/porto-rhoca",
							campaignName: "Estate Calabria",
							adName: "Porto Rhoca family ad",
							utmCampaign: "estate-calabria",
						},
					],
				},
			},
		});

		expect(parsed.context.activeInquiry?.messages?.[0]).toMatchObject({
			id: "message-1",
			senderLabel: "Maria",
		});
		expect(parsed.context.activeInquiry?.sourceCards?.[0]).toMatchObject({
			type: "meta_ad",
			campaignName: "Estate Calabria",
			adName: "Porto Rhoca family ad",
		});
		expect(() =>
			connectorDraftRunRequestV1Schema.parse({
				...draftRunRequest,
				context: {
					...draftRunRequest.context,
					activeInquiry: {
						version: "switchbord_active_inquiry_v1",
						messages: [{ ...draftRunRequest.messages[0], rawPayload: {} }],
					},
				},
			}),
		).toThrow();
	});

	it("accepts approved raw contact email metadata and opt-out state", () => {
		expect(
			connectorDraftRunRequestV1Schema.parse({
				...draftRunRequest,
				contact: {
					...draftRunRequest.contact,
					email: "maria.rossi@example.com",
					emailSource: "contact_profile",
				},
			}).contact,
		).toMatchObject({
			email: "maria.rossi@example.com",
			emailSource: "contact_profile",
		});

		expect(
			connectorDraftRunRequestV1Schema.parse({
				...draftRunRequest,
				contact: {
					...draftRunRequest.contact,
					emailOptOut: true,
				},
			}).contact,
		).toMatchObject({ emailOptOut: true });
	});

	it("rejects draft-run request messages that include raw provider payloads", () => {
		expect(() =>
			connectorDraftRunRequestV1Schema.parse({
				...draftRunRequest,
				messages: [
					{
						...draftRunRequest.messages[0],
						rawPayload: { contacts: [{ profile: { name: "Maria" } }] },
					},
				],
			}),
		).toThrow();
	});

	it("rejects unmasked or over-exposed phone numbers in draft-run contact context", () => {
		for (const phoneE164Redacted of ["12345678", "+393331234567x"] as const) {
			expect(() =>
				connectorDraftRunRequestV1Schema.parse({
					...draftRunRequest,
					contact: {
						...draftRunRequest.contact,
						phoneE164Redacted,
					},
				}),
			).toThrow(/phoneE164Redacted must/);
		}
	});

	it("requires draft-run responses to stay draft-only and cite evidence", () => {
		const response = {
			version: "connector_draft_run_response_v1",
			connectorId: "gb-customer-agent",
			runId: "run-1",
			status: "draft_created",
			draft: {
				body: "Certo Maria, ti preparo due proposte in Calabria per luglio.",
				language: "it",
				safeToAutoSend: false,
				requiresHumanApproval: true,
			},
			evidence: [
				{
					type: "message",
					id: "message-1",
					quote: "preventivo per luglio in Calabria",
				},
			],
			proposedActions: [
				{
					type: "tag_conversation",
					label: "needs-quote",
					requiresHumanApproval: true,
				},
			],
		} as const;

		expect(connectorDraftRunResponseV1Schema.parse(response)).toEqual(response);
		expect(() =>
			connectorDraftRunResponseV1Schema.parse({
				...response,
				draft: { ...response.draft, safeToAutoSend: true },
			}),
		).toThrow(/safeToAutoSend must be false/);
		expect(() =>
			connectorDraftRunResponseV1Schema.parse({ ...response, evidence: [] }),
		).toThrow();
	});

	it("accepts a long GBCA draft answer above the WhatsApp 4096 send limit", () => {
		// GBCA answers are for operator REVIEW and are intentionally NOT bound by
		// Meta's 4096-char WhatsApp text-body limit (that is enforced separately on
		// the outbound send route). A long multi-proposal reply must survive draft
		// validation so the operator can read/edit the full draft in the composer.
		const longBody = "A".repeat(8000); // ~2x the old 4096 cap
		const response = {
			version: "connector_draft_run_response_v1",
			connectorId: "gb-customer-agent",
			runId: "run-long",
			status: "draft_created",
			draft: {
				body: longBody,
				language: "it",
				safeToAutoSend: false,
				requiresHumanApproval: true,
			},
			evidence: [{ type: "message", id: "message-1", quote: "preventivo" }],
		} as const;

		const parsed = connectorDraftRunResponseV1Schema.parse(response);
		expect(parsed.draft?.body.length).toBe(8000);

		// The generous 32000 safety ceiling still fails closed on a runaway body.
		expect(() =>
			connectorDraftRunResponseV1Schema.parse({
				...response,
				draft: { ...response.draft, body: "A".repeat(32001) },
			}),
		).toThrow();
	});

	it("accepts reviewRecommended and passes through additive envelope fields", () => {
		const response = {
			version: "connector_draft_run_response_v1",
			connectorId: "gb-customer-agent",
			runId: "run-review-recommended",
			status: "draft_created",
			draft: {
				body: "Certo Maria, ti preparo due proposte in Calabria per luglio.",
				language: "it",
				safeToAutoSend: false,
				requiresHumanApproval: true,
			},
			evidence: [
				{
					type: "message",
					id: "message-1",
					quote: "preventivo per luglio in Calabria",
				},
			],
			reviewRecommended: true,
		} as const;

		const parsed = connectorDraftRunResponseV1Schema.parse(response);
		expect(parsed.reviewRecommended).toBe(true);

		// A genuinely-unknown additive envelope key must no longer hard-fail (passthrough).
		expect(() =>
			connectorDraftRunResponseV1Schema.parse({
				...response,
				someFutureEnvelopeField: "ok",
			}),
		).not.toThrow();
	});

	it("accepts a bounded customerTravelContext on the draft-run request", () => {
		const parsed = connectorDraftRunRequestV1Schema.parse({
			...draftRunRequest,
			context: {
				...draftRunRequest.context,
				customerTravelContext: {
					version: "gb_travel_context_v1",
					promptSummary:
						"Family of 2 adults + 2 children (7, 11). Prior confirmed: Calabria.",
					operatorHighlights: [
						"Famiglia: 2 adulti + 2 bambini (7, 11)",
						"Storico budget: ~€900-1.200/pax",
					],
					party: {
						typicalPaxCount: 4,
						adultsCount: 2,
						childrenCount: 2,
						childrenAges: [7, 11],
					},
					preferences: {
						flowDestinations: ["Puglia", "Sicilia"],
						flowNotes: "date flessibili, due bambini",
						confirmedDestinations: ["Calabria"],
						quotedDestinations: ["Sardegna"],
						preferredMonths: [7, 8],
						seasonality: ["estate"],
					},
					history: {
						lastConfirmedTrip: {
							destination: "Calabria",
							departureDate: "2025-08-10",
							returnDate: "2025-08-17",
							paxCount: 4,
							pricePerPax: 1050,
							services: ["Villaggio Porto Rhoca"],
						},
						recentQuotes: [
							{
								destination: "Sardegna",
								paxCount: 4,
								statusName: "Preventivo",
							},
						],
					},
					commercial: {
						avgConfirmedPerPax: 1000,
						lastPerPax: 1050,
						budgetSignals: ["historical_per_pax_900_1200"],
					},
				},
			},
		});
		expect(parsed.context.customerTravelContext?.party?.childrenAges).toEqual([
			7, 11,
		]);
	});

	it("rejects customerTravelContext with an unknown key (no PII leak surface)", () => {
		expect(() =>
			connectorDraftRunRequestV1Schema.parse({
				...draftRunRequest,
				context: {
					...draftRunRequest.context,
					customerTravelContext: {
						version: "gb_travel_context_v1",
						// surname / document / address style fields must never be accepted
						familyMembers: [{ firstName: "Mario", lastName: "Rossi" }],
					},
				},
			}),
		).toThrow();
	});

	it("rejects an overlong customerTravelContext promptSummary", () => {
		expect(() =>
			connectorDraftRunRequestV1Schema.parse({
				...draftRunRequest,
				context: {
					...draftRunRequest.context,
					customerTravelContext: {
						version: "gb_travel_context_v1",
						promptSummary: "x".repeat(1501),
					},
				},
			}),
		).toThrow();
	});

	it.each([
		"token=leak",
		"2025-13-99",
	])("rejects invalid customerTravelContext trip date %s", (departureDate) => {
		expect(() =>
			connectorDraftRunRequestV1Schema.parse({
				...draftRunRequest,
				context: {
					...draftRunRequest.context,
					customerTravelContext: {
						version: "gb_travel_context_v1",
						history: {
							lastConfirmedTrip: {
								destination: "Calabria",
								departureDate,
							},
						},
					},
				},
			}),
		).toThrow();
	});

	it("rejects a customerTravelContext with the wrong version literal", () => {
		expect(() =>
			connectorDraftRunRequestV1Schema.parse({
				...draftRunRequest,
				context: {
					...draftRunRequest.context,
					customerTravelContext: {
						version: "gb_travel_context_v2",
					},
				},
			}),
		).toThrow();
	});

	// ── Soft-end (PR B): request-side automation metadata ─────────────────────

	it.each([
		"all_inbound",
		"flow_completion",
		"keyword",
		"continuation",
		"website_widget",
	])("accepts automation triggerReason %s", (triggerReason) => {
		const parsed = connectorDraftRunRequestV1Schema.parse({
			...draftRunRequest,
			context: {
				...draftRunRequest.context,
				automation: {
					triggerReason,
					autonomousContinuation: triggerReason === "continuation",
				},
			},
		});
		expect(parsed.context.automation).toEqual({
			triggerReason,
			autonomousContinuation: triggerReason === "continuation",
		});
	});

	it("keeps a request without automation metadata valid (manual Draft-with-me)", () => {
		const parsed = connectorDraftRunRequestV1Schema.parse(draftRunRequest);
		expect(parsed.context.automation).toBeUndefined();
	});

	it("rejects an unknown automation triggerReason", () => {
		expect(() =>
			connectorDraftRunRequestV1Schema.parse({
				...draftRunRequest,
				context: {
					...draftRunRequest.context,
					automation: {
						triggerReason: "operator_hunch",
						autonomousContinuation: false,
					},
				},
			}),
		).toThrow();
	});

	it("rejects unknown fields inside automation", () => {
		expect(() =>
			connectorDraftRunRequestV1Schema.parse({
				...draftRunRequest,
				context: {
					...draftRunRequest.context,
					automation: {
						triggerReason: "continuation",
						autonomousContinuation: true,
						// Free-form leakage must never ride along in automation metadata.
						customerNote: "vuole chiudere",
					},
				},
			}),
		).toThrow();
	});

	it("requires a boolean autonomousContinuation when automation is present", () => {
		for (const autonomousContinuation of ["true", 1, null, undefined]) {
			expect(() =>
				connectorDraftRunRequestV1Schema.parse({
					...draftRunRequest,
					context: {
						...draftRunRequest.context,
						automation: {
							triggerReason: "continuation",
							autonomousContinuation,
						},
					},
				}),
			).toThrow();
		}
	});

	// ── Soft-end (PR B): response-side no_reply receiver ──────────────────────

	const noReplyResponse = {
		version: "connector_draft_run_response_v1",
		connectorId: "gb-customer-agent",
		runId: "run-no-reply",
		status: "no_reply",
		evidence: [{ type: "message", id: "message-1", quote: "ok grazie" }],
	} as const;

	it("accepts a bare no_reply response with no draft (rolling deploy shape)", () => {
		const parsed = connectorDraftRunResponseV1Schema.parse(noReplyResponse);
		expect(parsed.status).toBe("no_reply");
		expect(parsed.draft).toBeUndefined();
		expect(parsed.noReply).toBeUndefined();
	});

	it("accepts typed noReply metadata with stop/suppress flags", () => {
		const parsed = connectorDraftRunResponseV1Schema.parse({
			...noReplyResponse,
			noReply: {
				reason: "soft_close",
				confidence: 0.94,
				source: "deterministic",
			},
			suppressFollowups: true,
			stopAutonomousContinuation: true,
		});
		expect(parsed.noReply).toEqual({
			reason: "soft_close",
			confidence: 0.94,
			source: "deterministic",
		});
		expect(parsed.suppressFollowups).toBe(true);
		expect(parsed.stopAutonomousContinuation).toBe(true);
	});

	it("rejects an unknown noReply reason, source, or out-of-range confidence", () => {
		for (const noReply of [
			{ reason: "bored", confidence: 0.9, source: "deterministic" },
			{ reason: "soft_close", confidence: 0.9, source: "vibes" },
			{ reason: "soft_close", confidence: 1.4, source: "deterministic" },
			{ reason: "soft_close", source: "deterministic" },
			{
				reason: "soft_close",
				confidence: 0.9,
				source: "deterministic",
				evidenceQuote: "ok grazie",
			},
		]) {
			expect(() =>
				connectorDraftRunResponseV1Schema.parse({
					...noReplyResponse,
					noReply,
				}),
			).toThrow();
		}
	});

	it("rejects noReply metadata attached to a non-no_reply status", () => {
		expect(() =>
			connectorDraftRunResponseV1Schema.parse({
				...noReplyResponse,
				status: "human_review",
				noReply: {
					reason: "soft_close",
					confidence: 0.9,
					source: "deterministic",
				},
			}),
		).toThrow(/only valid for status no_reply/);
	});

	it("defaults no_reply to stopping continuation and suppressing follow-ups", () => {
		const parsed = connectorDraftRunResponseV1Schema.parse(noReplyResponse);
		expect(connectorResponseStopsAutonomousContinuation(parsed)).toBe(true);
		expect(connectorResponseSuppressesFollowups(parsed)).toBe(true);
	});

	it("honours explicit false flags on a no_reply response", () => {
		const parsed = connectorDraftRunResponseV1Schema.parse({
			...noReplyResponse,
			suppressFollowups: false,
			stopAutonomousContinuation: false,
		});
		expect(connectorResponseStopsAutonomousContinuation(parsed)).toBe(false);
		expect(connectorResponseSuppressesFollowups(parsed)).toBe(false);
	});

	it("does not stop continuation or suppress follow-ups for ordinary drafts", () => {
		expect(
			connectorResponseStopsAutonomousContinuation({
				status: "draft_created",
			}),
		).toBe(false);
		expect(
			connectorResponseSuppressesFollowups({ status: "human_review" }),
		).toBe(false);
		// …but an explicit flag still wins, even on a draft outcome.
		expect(
			connectorResponseStopsAutonomousContinuation({
				status: "draft_created",
				stopAutonomousContinuation: true,
			}),
		).toBe(true);
	});
});
