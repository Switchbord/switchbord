import { beforeEach, describe, expect, it, vi } from "vitest";

type AdminRow = Record<string, unknown>;

const createOutboxAwareAdmin = (
	status: "running" | "cancelled" = "running",
) => {
	const state = { status } as { status: "running" | "cancelled" };
	const admin = {
		setStatus: (next: "running" | "cancelled") => {
			state.status = next;
		},
		from: (table: string) => {
			const query = {
				select: vi.fn(() => query),
				update: vi.fn(() => query),
				eq: vi.fn(() => query),
				maybeSingle: vi.fn(async () => ({
					data:
						table === "outbox_jobs"
							? ({ id: "job-2", status: state.status } satisfies AdminRow)
							: null,
					error: null,
				})),
				// biome-ignore lint/suspicious/noThenProperty: fake Supabase update builders are awaitable in worker tests.
				then: vi.fn((resolve) =>
					Promise.resolve({ data: [], error: null }).then(resolve),
				),
			};
			return query;
		},
	};
	return admin;
};

const runFuturaResponderExecutorMock = vi.hoisted(() => vi.fn());
const classifyFuturaReplyMock = vi.hoisted(() => vi.fn());
const readWorkspaceSecretMock = vi.hoisted(() => vi.fn());
const runCampaignResponderDraftInSupabaseMock = vi.hoisted(() => vi.fn());
const queueOutboxJobMock = vi.hoisted(() => vi.fn());
const persistResponseAiOptOutInSupabaseMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/ai", () => ({
	runFuturaResponderExecutor: runFuturaResponderExecutorMock,
}));

vi.mock("@repo/domain", () => ({
	classifyFuturaReply: classifyFuturaReplyMock,
}));

vi.mock("@repo/database", () => ({
	readWorkspaceSecret: readWorkspaceSecretMock,
	runCampaignResponderDraftInSupabase: runCampaignResponderDraftInSupabaseMock,
	queueOutboxJob: queueOutboxJobMock,
	persistResponseAiOptOutInSupabase: persistResponseAiOptOutInSupabaseMock,
}));

describe("runCampaignResponderDraftJob", () => {
	beforeEach(() => {
		runFuturaResponderExecutorMock.mockReset();
		classifyFuturaReplyMock.mockReset();
		readWorkspaceSecretMock.mockReset();
		runCampaignResponderDraftInSupabaseMock.mockReset();
		queueOutboxJobMock.mockReset();
		persistResponseAiOptOutInSupabaseMock.mockReset();
		persistResponseAiOptOutInSupabaseMock.mockResolvedValue({
			persisted: true,
			contactId: "contact-1",
		});
	});

	it("is disabled by default before resolving secrets, calling AI, or writing drafts", async () => {
		const {
			parseCampaignResponderDraftJobPayload,
			runCampaignResponderDraftJob,
		} = await import("./campaign-responder-runtime");

		const result = await runCampaignResponderDraftJob({
			admin: createOutboxAwareAdmin() as never,
			job: {
				id: "job-1",
				workspaceId: "workspace-1",
				jobType: "campaign.responder.draft",
				status: "running",
				priority: 25,
				createdAt: "2026-01-01T00:00:00.000Z",
				scheduledAt: "2026-01-01T00:00:00.000Z",
				attemptCount: 1,
				maxAttempts: 5,
				payloadSummary: "campaign.responder.draft",
			},
			payload: parseCampaignResponderDraftJobPayload({
				inboundMessageId: "inbound-1",
			}),
		});

		expect(result.summary).toContain("disabled");
		expect(readWorkspaceSecretMock).not.toHaveBeenCalled();
		expect(runFuturaResponderExecutorMock).not.toHaveBeenCalled();
		expect(runCampaignResponderDraftInSupabaseMock).not.toHaveBeenCalled();
		expect(queueOutboxJobMock).not.toHaveBeenCalled();
	});
	it("runs the enabled bridge through classifier, AI executor, and DB finalizer without queueing dispatch", async () => {
		readWorkspaceSecretMock.mockResolvedValueOnce("test-key");
		classifyFuturaReplyMock.mockReturnValueOnce({
			resolved: false,
			intent: "high_intent_ideas",
		});
		runFuturaResponderExecutorMock.mockResolvedValueOnce({
			version: "responder_output_v1",
			route: "draft_reply",
			intent: "high_intent_ideas",
			confidence: 0.92,
			replyDraft: "Certo, ti preparo due idee.",
			qualification: {
				status: "qualified",
				interestLevel: "high",
				bookingStatus: "unknown",
				requestedFollowUp: true,
				reasons: [],
			},
			handoff: { required: false, reason: "none" },
			evidenceRefs: [{ type: "message", id: "inbound-1" }],
		});
		runCampaignResponderDraftInSupabaseMock.mockImplementationOnce(
			async (_admin, input) => {
				const output = await input.executeResponder({
					campaignContext: {
						campaign: { id: "campaign-1" },
						campaignRecipient: { id: "recipient-1" },
						inbound: {
							id: "inbound-1",
							body: "Sì, idee",
							buttonId: "FUT14_SEND_2_IDEAS",
							conversationId: "conversation-1",
						},
						contact: { subscriberStatus: "subscribed" },
					},
				});
				expect(output).toMatchObject({ route: "draft_reply" });
				return {
					action: "created_draft",
					draftId: "draft-1",
					idempotencyKey: "key-1",
					executionId: "execution-1",
				};
			},
		);

		const {
			parseCampaignResponderDraftJobPayload,
			runCampaignResponderDraftJob,
		} = await import("./campaign-responder-runtime");

		const result = await runCampaignResponderDraftJob({
			admin: createOutboxAwareAdmin() as never,
			job: {
				id: "job-2",
				workspaceId: "workspace-1",
				jobType: "campaign.responder.draft",
				status: "running",
				priority: 25,
				createdAt: "2026-01-01T00:00:00.000Z",
				scheduledAt: "2026-01-01T00:00:00.000Z",
				attemptCount: 1,
				maxAttempts: 5,
				payloadSummary: "campaign.responder.draft",
			},
			payload: parseCampaignResponderDraftJobPayload({
				enabled: true,
				inboundMessageId: "inbound-1",
				campaignId: "campaign-1",
				campaignRecipientId: "recipient-1",
				agentId: "agent-1",
				modelProvider: "anthropic",
				modelId: "claude-3-5-haiku-20241022",
			}),
		});

		expect(result.summary).toContain("created_draft");
		expect(readWorkspaceSecretMock).toHaveBeenCalledWith(
			expect.objectContaining({
				workspaceId: "workspace-1",
				kind: "anthropic-api-key",
			}),
		);
		expect(classifyFuturaReplyMock).toHaveBeenCalledWith({
			replyText: "Sì, idee",
			buttonPayload: "FUT14_SEND_2_IDEAS",
			isOptedOut: false,
		});
		expect(runFuturaResponderExecutorMock).toHaveBeenCalledWith(
			expect.objectContaining({
				inboundMessageId: "inbound-1",
				inboundText: "Sì, idee",
				model: expect.objectContaining({
					provider: "anthropic",
					apiKey: "test-key",
				}),
			}),
		);
		expect(runCampaignResponderDraftInSupabaseMock).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				workspaceId: "workspace-1",
				inboundMessageId: "inbound-1",
				agentId: "agent-1",
			}),
		);
		expect(queueOutboxJobMock).not.toHaveBeenCalled();
	});

	it("throws before DB draft finalization when a campaign responder job is cancelled after model execution", async () => {
		readWorkspaceSecretMock.mockResolvedValueOnce("test-key");
		classifyFuturaReplyMock.mockReturnValueOnce({
			resolved: false,
			intent: "high_intent_ideas",
		});
		const admin = createOutboxAwareAdmin();
		runFuturaResponderExecutorMock.mockImplementationOnce(async () => {
			admin.setStatus("cancelled");
			return {
				version: "responder_output_v1",
				route: "draft_reply",
				intent: "high_intent_ideas",
				confidence: 0.92,
				replyDraft: "Certo, ti preparo due idee.",
				qualification: {
					status: "qualified",
					interestLevel: "high",
					bookingStatus: "unknown",
					requestedFollowUp: true,
					reasons: [],
				},
				handoff: { required: false, reason: "none" },
				evidenceRefs: [{ type: "message", id: "inbound-1" }],
			};
		});
		runCampaignResponderDraftInSupabaseMock.mockImplementationOnce(
			async (_admin, input) => {
				await input.executeResponder({
					campaignContext: {
						campaign: { id: "campaign-1" },
						campaignRecipient: { id: "recipient-1" },
						inbound: {
							id: "inbound-1",
							body: "Sì, idee",
							buttonId: "FUT14_SEND_2_IDEAS",
							conversationId: "conversation-1",
						},
						contact: { subscriberStatus: "subscribed" },
					},
				});
				throw new Error("finalizer should not continue after cancellation");
			},
		);
		const {
			parseCampaignResponderDraftJobPayload,
			runCampaignResponderDraftJob,
		} = await import("./campaign-responder-runtime");

		await expect(
			runCampaignResponderDraftJob({
				admin: admin as never,
				job: {
					id: "job-2",
					workspaceId: "workspace-1",
					jobType: "campaign.responder.draft",
					status: "running",
					priority: 25,
					createdAt: "2026-01-01T00:00:00.000Z",
					scheduledAt: "2026-01-01T00:00:00.000Z",
					attemptCount: 1,
					maxAttempts: 5,
					payloadSummary: "campaign.responder.draft",
				},
				payload: parseCampaignResponderDraftJobPayload({
					enabled: true,
					inboundMessageId: "inbound-1",
					campaignId: "campaign-1",
					campaignRecipientId: "recipient-1",
					agentId: "agent-1",
					modelProvider: "anthropic",
					modelId: "claude-3-5-haiku-20241022",
				}),
			}),
		).rejects.toThrow("cancelled after model execution");
		expect(runFuturaResponderExecutorMock).toHaveBeenCalled();
	});

	it("skips model execution when a campaign responder job is cancelled before model call", async () => {
		const {
			parseCampaignResponderDraftJobPayload,
			runCampaignResponderDraftJob,
		} = await import("./campaign-responder-runtime");

		const result = await runCampaignResponderDraftJob({
			admin: createOutboxAwareAdmin("cancelled") as never,
			job: {
				id: "job-2",
				workspaceId: "workspace-1",
				jobType: "campaign.responder.draft",
				status: "running",
				priority: 25,
				createdAt: "2026-01-01T00:00:00.000Z",
				scheduledAt: "2026-01-01T00:00:00.000Z",
				attemptCount: 1,
				maxAttempts: 5,
				payloadSummary: "campaign.responder.draft",
			},
			payload: parseCampaignResponderDraftJobPayload({
				enabled: true,
				inboundMessageId: "inbound-1",
				campaignId: "campaign-1",
				campaignRecipientId: "recipient-1",
				agentId: "agent-1",
				modelProvider: "anthropic",
				modelId: "claude-3-5-haiku-20241022",
			}),
		});

		expect(result.summary).toContain("cancelled before model call");
		expect(readWorkspaceSecretMock).not.toHaveBeenCalled();
		expect(runFuturaResponderExecutorMock).not.toHaveBeenCalled();
		expect(runCampaignResponderDraftInSupabaseMock).not.toHaveBeenCalled();
	});

	it("persists classifier-resolved free-text opt-outs before secrets or AI", async () => {
		classifyFuturaReplyMock.mockReturnValueOnce({
			resolved: true,
			route: "opt_out",
			intent: "opt_out_stop",
			confidence: 1,
		});
		runCampaignResponderDraftInSupabaseMock.mockImplementationOnce(
			async (_admin, input) => {
				const output = await input.executeResponder({
					campaignContext: {
						campaign: { id: "campaign-1" },
						campaignRecipient: { id: "recipient-1" },
						inbound: {
							id: "inbound-1",
							providerMessageId: "wamid.inbound-1",
							body: "Cancellami per favore",
							buttonId: null,
							channelId: "channel-1",
							conversationId: "conversation-1",
							contactId: "contact-1",
						},
						contact: { subscriberStatus: "subscribed" },
					},
				});
				expect(output).toMatchObject({
					route: "opt_out",
					intent: "opt_out_stop",
				});
				return {
					action: "skipped_no_draft",
					draftId: null,
					idempotencyKey: "key-optout",
					executionId: "execution-optout",
					route: "opt_out",
					blockedBy: ["route_opt_out", "missing_reply_draft"],
				};
			},
		);
		const {
			parseCampaignResponderDraftJobPayload,
			runCampaignResponderDraftJob,
		} = await import("./campaign-responder-runtime");

		const result = await runCampaignResponderDraftJob({
			admin: createOutboxAwareAdmin() as never,
			job: {
				id: "job-optout",
				workspaceId: "workspace-1",
				jobType: "campaign.responder.draft",
				status: "running",
				priority: 25,
				createdAt: "2026-01-01T00:00:00.000Z",
				scheduledAt: "2026-01-01T00:00:00.000Z",
				attemptCount: 1,
				maxAttempts: 5,
				payloadSummary: "campaign.responder.draft",
			},
			payload: parseCampaignResponderDraftJobPayload({
				enabled: true,
				inboundMessageId: "inbound-1",
				campaignId: "campaign-1",
				campaignRecipientId: "recipient-1",
			}),
		});

		expect(result.summary).toContain("skipped_no_draft");
		expect(classifyFuturaReplyMock).toHaveBeenCalledWith({
			replyText: "Cancellami per favore",
			buttonPayload: null,
			isOptedOut: false,
		});
		expect(persistResponseAiOptOutInSupabaseMock).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				workspaceId: "workspace-1",
				contactId: "contact-1",
				channelId: "channel-1",
				conversationId: "conversation-1",
				inboundMessageId: "inbound-1",
				providerMessageId: "wamid.inbound-1",
				reason: "futura_classifier_opt_out",
				rawText: "Cancellami per favore",
			}),
		);
		expect(readWorkspaceSecretMock).not.toHaveBeenCalled();
		expect(runFuturaResponderExecutorMock).not.toHaveBeenCalled();
		expect(queueOutboxJobMock).not.toHaveBeenCalled();
	});

	it("does not read secrets or call AI when the DB finalizer skips before executeResponder", async () => {
		runCampaignResponderDraftInSupabaseMock.mockResolvedValueOnce({
			action: "skipped_no_draft",
			draftId: null,
			idempotencyKey: "key-1",
			executionId: "execution-1",
			blockedBy: ["consent_not_ok"],
		});
		const {
			parseCampaignResponderDraftJobPayload,
			runCampaignResponderDraftJob,
		} = await import("./campaign-responder-runtime");

		const result = await runCampaignResponderDraftJob({
			admin: createOutboxAwareAdmin() as never,
			job: {
				id: "job-skip",
				workspaceId: "workspace-1",
				jobType: "campaign.responder.draft",
				status: "running",
				priority: 25,
				createdAt: "2026-01-01T00:00:00.000Z",
				scheduledAt: "2026-01-01T00:00:00.000Z",
				attemptCount: 1,
				maxAttempts: 5,
				payloadSummary: "campaign.responder.draft",
			},
			payload: parseCampaignResponderDraftJobPayload({
				enabled: true,
				inboundMessageId: "inbound-1",
				campaignId: "campaign-1",
				campaignRecipientId: "recipient-1",
			}),
		});

		expect(result.summary).toContain("skipped_no_draft");
		expect(readWorkspaceSecretMock).not.toHaveBeenCalled();
		expect(runFuturaResponderExecutorMock).not.toHaveBeenCalled();
		expect(queueOutboxJobMock).not.toHaveBeenCalled();
	});

	it("fails closed when payload campaign attribution does not match DB-resolved context", async () => {
		runCampaignResponderDraftInSupabaseMock.mockImplementationOnce(
			async (_admin, input) => {
				await input.executeResponder({
					campaignContext: {
						campaign: { id: "campaign-other" },
						campaignRecipient: { id: "recipient-1" },
						inbound: { body: "Sì, idee", buttonId: "FUT14_SEND_2_IDEAS" },
						contact: { subscriberStatus: "subscribed" },
					},
				});
				return {
					action: "created_draft",
					draftId: "draft-1",
					idempotencyKey: "key-1",
					executionId: "execution-1",
				};
			},
		);
		const {
			parseCampaignResponderDraftJobPayload,
			runCampaignResponderDraftJob,
		} = await import("./campaign-responder-runtime");

		await expect(
			runCampaignResponderDraftJob({
				admin: createOutboxAwareAdmin() as never,
				job: {
					id: "job-mismatch",
					workspaceId: "workspace-1",
					jobType: "campaign.responder.draft",
					status: "running",
					priority: 25,
					createdAt: "2026-01-01T00:00:00.000Z",
					scheduledAt: "2026-01-01T00:00:00.000Z",
					attemptCount: 1,
					maxAttempts: 5,
					payloadSummary: "campaign.responder.draft",
				},
				payload: parseCampaignResponderDraftJobPayload({
					enabled: true,
					inboundMessageId: "inbound-1",
					campaignId: "campaign-1",
					campaignRecipientId: "recipient-1",
				}),
			}),
		).rejects.toThrow("campaign mismatch");
		expect(readWorkspaceSecretMock).not.toHaveBeenCalled();
		expect(runFuturaResponderExecutorMock).not.toHaveBeenCalled();
	});

	it("throws before calling AI when enabled payload is missing campaign attribution", async () => {
		const {
			parseCampaignResponderDraftJobPayload,
			runCampaignResponderDraftJob,
		} = await import("./campaign-responder-runtime");

		await expect(
			runCampaignResponderDraftJob({
				admin: createOutboxAwareAdmin() as never,
				job: {
					id: "job-missing-attribution",
					workspaceId: "workspace-1",
					jobType: "campaign.responder.draft",
					status: "running",
					priority: 25,
					createdAt: "2026-01-01T00:00:00.000Z",
					scheduledAt: "2026-01-01T00:00:00.000Z",
					attemptCount: 1,
					maxAttempts: 5,
					payloadSummary: "campaign.responder.draft",
				},
				payload: parseCampaignResponderDraftJobPayload({
					enabled: true,
					inboundMessageId: "inbound-1",
				}),
			}),
		).rejects.toThrow("missing campaign attribution");
		expect(readWorkspaceSecretMock).not.toHaveBeenCalled();
		expect(runFuturaResponderExecutorMock).not.toHaveBeenCalled();
		expect(runCampaignResponderDraftInSupabaseMock).not.toHaveBeenCalled();
		expect(queueOutboxJobMock).not.toHaveBeenCalled();
	});

	it("throws before calling AI when enabled payload is missing inboundMessageId", async () => {
		const {
			parseCampaignResponderDraftJobPayload,
			runCampaignResponderDraftJob,
		} = await import("./campaign-responder-runtime");

		await expect(
			runCampaignResponderDraftJob({
				admin: createOutboxAwareAdmin() as never,
				job: {
					id: "job-missing-inbound",
					workspaceId: "workspace-1",
					jobType: "campaign.responder.draft",
					status: "running",
					priority: 25,
					createdAt: "2026-01-01T00:00:00.000Z",
					scheduledAt: "2026-01-01T00:00:00.000Z",
					attemptCount: 1,
					maxAttempts: 5,
					payloadSummary: "campaign.responder.draft",
				},
				payload: parseCampaignResponderDraftJobPayload({ enabled: true }),
			}),
		).rejects.toThrow("missing inboundMessageId");
		expect(readWorkspaceSecretMock).not.toHaveBeenCalled();
		expect(runFuturaResponderExecutorMock).not.toHaveBeenCalled();
		expect(runCampaignResponderDraftInSupabaseMock).not.toHaveBeenCalled();
		expect(queueOutboxJobMock).not.toHaveBeenCalled();
	});
});
