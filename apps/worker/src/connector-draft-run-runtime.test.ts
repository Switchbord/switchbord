import { beforeEach, describe, expect, it, vi } from "vitest";

const readWorkspaceSecretMock = vi.hoisted(() => vi.fn());
const recordConnectorDraftRunInSupabaseMock = vi.hoisted(() => vi.fn());
const recordConnectorDraftRunFailureInSupabaseMock = vi.hoisted(() => vi.fn());
const broadcastEventMock = vi.hoisted(() => vi.fn());
const dnsLookupMock = vi.hoisted(() => vi.fn());

vi.mock("node:dns/promises", () => ({
	default: { lookup: dnsLookupMock },
	lookup: dnsLookupMock,
}));

vi.mock("@repo/database", () => ({
	readWorkspaceSecret: readWorkspaceSecretMock,
	recordConnectorDraftRunInSupabase: recordConnectorDraftRunInSupabaseMock,
	recordConnectorDraftRunFailureInSupabase:
		recordConnectorDraftRunFailureInSupabaseMock,
	broadcastEvent: broadcastEventMock,
	CONNECTOR_DRAFT_RUN_STARTED: "connector_draft_run_started",
	CONNECTOR_DRAFT_RUN_COMPLETED: "connector_draft_run_completed",
	CONNECTOR_DRAFT_RUN_FAILED: "connector_draft_run_failed",
}));

import {
	parseConnectorDraftRunJobPayload,
	runConnectorDraftRunJob,
} from "./connector-draft-run-runtime";

const admin = { from: vi.fn() } as never;

const job = {
	id: "job-1",
	workspaceId: "workspace-1",
	jobType: "connector.draft_run",
	status: "running",
	priority: 50,
	createdAt: "2026-05-19T07:00:00.000Z",
	scheduledAt: "2026-05-19T07:00:00.000Z",
	startedAt: "2026-05-19T07:00:01.000Z",
	attemptCount: 1,
	maxAttempts: 3,
	payloadSummary: "connector.draft_run",
	payload: {},
} as const;

const payload = {
	enabled: true,
	connectorId: "gb-customer-agent",
	connectorRunId: "gb-run-1",
	actionId: "draft.run",
	endpointUrl: "https://gb-agent.example.com/api/agent/draft-run",
	expectedEndpointHost: "gb-agent.example.com",
	conversationId: "conversation-1",
	inboundMessageId: "inbound-1",
	contact: {
		id: "contact-1",
		displayName: "Maria",
		phoneE164Redacted: "+39••••1234",
		email: "maria.rossi@example.com",
		emailSource: "contact_profile",
	},
	messages: [
		{
			id: "inbound-1",
			direction: "inbound",
			body: "Vorrei un preventivo per Futura",
			createdAt: "2026-05-19T07:00:00.000Z",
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
		activeInquiry: {
			version: "switchbord_active_inquiry_v1",
			latestInboundMessageId: "inbound-1",
			transcriptText:
				"Source 1: meta_ad · Estate Calabria · Porto Rhoca family ad · Mare in Calabria per famiglie\nConversation:\nINBOUND Vorrei un preventivo per Futura",
			messages: [
				{
					id: "inbound-1",
					direction: "inbound",
					body: "Vorrei un preventivo per Futura",
					createdAt: "2026-05-19T07:00:00.000Z",
					senderLabel: "Maria",
				},
			],
			sourceCards: [
				{
					type: "meta_ad",
					headline: "Mare in Calabria per famiglie",
					body: "Porto Rhoca, giugno, bimbi gratis",
					campaignName: "Estate Calabria",
					adName: "Porto Rhoca family ad",
				},
			],
		},
		allowedActions: ["draft_reply", "human_review"],
	},
} as const;

describe("connector draft-run runtime", () => {
	beforeEach(() => {
		readWorkspaceSecretMock.mockReset();
		recordConnectorDraftRunInSupabaseMock.mockReset();
		recordConnectorDraftRunFailureInSupabaseMock.mockReset();
		recordConnectorDraftRunFailureInSupabaseMock.mockResolvedValue({
			action: "recorded",
			runId: "responder-run-failed-1",
			idempotencyKey: "idem-failed-1",
			outcome: "failed",
		});
		broadcastEventMock.mockReset();
		broadcastEventMock.mockResolvedValue(undefined);
		dnsLookupMock.mockReset();
		dnsLookupMock.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
		vi.unstubAllGlobals();
	});

	it("parses only the trusted connector draft-run job payload shape", () => {
		expect(
			parseConnectorDraftRunJobPayload({
				...payload,
				context: {
					...payload.context,
					allowedActions: [
						"draft_reply",
						"human_review",
						"start_journey_review_only",
					],
				},
				rawProviderPayload: { unsafeRawPhone: "12345678" },
				sendNow: true,
			}),
		).toEqual(payload);
	});

	it("preserves the optional channelProvider field through payload parsing", () => {
		expect(
			parseConnectorDraftRunJobPayload({
				...payload,
				channelProvider: "website_widget",
			}),
		).toEqual({ ...payload, channelProvider: "website_widget" });
		// Absent field stays absent — legacy in-flight jobs keep the default.
		expect(parseConnectorDraftRunJobPayload(payload)).not.toHaveProperty(
			"channelProvider",
		);
	});

	it("maps channelProvider website_widget to channel.provider 'web' in the connector request", async () => {
		readWorkspaceSecretMock.mockResolvedValue("connector-token");
		const connectorResponse = {
			version: "connector_draft_run_response_v1",
			connectorId: "gb-customer-agent",
			runId: "gb-run-1",
			status: "draft_created",
			draft: {
				body: "Ciao! Ecco la proposta.",
				language: "it",
				safeToAutoSend: false,
				requiresHumanApproval: true,
			},
			evidence: [{ type: "message", id: "inbound-1" }],
		};
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			status: 200,
			json: async () => connectorResponse,
		});
		vi.stubGlobal("fetch", fetchMock);
		recordConnectorDraftRunInSupabaseMock.mockResolvedValue({
			action: "created_draft",
			draftId: "draft-web-1",
			idempotencyKey: "idem-web-1",
			route: "draft_reply",
		});

		await runConnectorDraftRunJob({
			admin,
			job,
			payload: {
				...payload,
				channelId: "channel-widget-1",
				channelProvider: "website_widget",
			},
		});

		const sentBody = JSON.parse(fetchMock.mock.calls[0][1].body);
		expect(sentBody.conversation.channel).toEqual({
			provider: "web",
			id: "channel-widget-1",
		});
	});

	it("keeps channel.provider 'whatsapp' when the payload carries no channelProvider", async () => {
		readWorkspaceSecretMock.mockResolvedValue("connector-token");
		const connectorResponse = {
			version: "connector_draft_run_response_v1",
			connectorId: "gb-customer-agent",
			runId: "gb-run-1",
			status: "draft_created",
			draft: {
				body: "Ciao!",
				language: "it",
				safeToAutoSend: false,
				requiresHumanApproval: true,
			},
			evidence: [{ type: "message", id: "inbound-1" }],
		};
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			status: 200,
			json: async () => connectorResponse,
		});
		vi.stubGlobal("fetch", fetchMock);
		recordConnectorDraftRunInSupabaseMock.mockResolvedValue({
			action: "created_draft",
			draftId: "draft-1",
			idempotencyKey: "idem-1",
			route: "draft_reply",
		});

		await runConnectorDraftRunJob({ admin, job, payload });

		const sentBody = JSON.parse(fetchMock.mock.calls[0][1].body);
		expect(sentBody.conversation.channel.provider).toBe("whatsapp");
	});

	it("calls gb-agent with schema-validated redacted context and persists the validated response", async () => {
		readWorkspaceSecretMock.mockResolvedValue("connector-token");
		const connectorResponse = {
			version: "connector_draft_run_response_v1",
			connectorId: "gb-customer-agent",
			runId: "gb-run-1",
			status: "draft_created",
			draft: {
				body: "Ciao Maria, ti preparo subito un preventivo.",
				language: "it",
				safeToAutoSend: false,
				requiresHumanApproval: true,
			},
			evidence: [{ type: "message", id: "inbound-1" }],
			proposedActions: [{ type: "draft_reply", requiresHumanApproval: true }],
		};
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			status: 200,
			json: async () => connectorResponse,
		});
		vi.stubGlobal("fetch", fetchMock);
		recordConnectorDraftRunInSupabaseMock.mockResolvedValue({
			action: "created_draft",
			draftId: "draft-1",
			idempotencyKey: "idem-1",
			route: "draft_reply",
		});

		const result = await runConnectorDraftRunJob({ admin, job, payload });

		expect(readWorkspaceSecretMock).toHaveBeenCalledWith({
			workspaceId: "workspace-1",
			kind: "gb-agent-tool-surface-token",
		});
		expect(fetchMock).toHaveBeenCalledWith(
			"https://gb-agent.example.com/api/agent/draft-run",
			expect.objectContaining({
				method: "POST",
				redirect: "error",
				headers: expect.objectContaining({
					Authorization: "Bearer connector-token",
					"Content-Type": "application/json",
				}),
			}),
		);
		const sentBody = JSON.parse(fetchMock.mock.calls[0][1].body);
		expect(sentBody).toMatchObject({
			version: "connector_draft_run_request_v1",
			connectorId: "gb-customer-agent",
			actionId: "draft.run",
			runId: "gb-run-1",
			workspaceId: "workspace-1",
			conversation: {
				id: "conversation-1",
				channel: { provider: "whatsapp" },
			},
			contact: {
				id: "contact-1",
				displayName: "Maria",
				phoneE164Redacted: "+39••••1234",
				email: "maria.rossi@example.com",
				emailSource: "contact_profile",
			},
		});
		expect(sentBody.context.campaignSummary).toMatchObject({
			source: "ad",
			body: "Porto Rhoca, giugno, bimbi gratis",
		});
		expect(sentBody.context.activeInquiry).toMatchObject({
			version: "switchbord_active_inquiry_v1",
			latestInboundMessageId: "inbound-1",
			messages: [{ id: "inbound-1", senderLabel: "Maria" }],
			sourceCards: [
				{
					type: "meta_ad",
					campaignName: "Estate Calabria",
					adName: "Porto Rhoca family ad",
				},
			],
		});
		expect(JSON.stringify(sentBody)).not.toContain("12345678");
		expect(JSON.stringify(sentBody)).not.toContain("rawProviderPayload");
		expect(recordConnectorDraftRunInSupabaseMock).toHaveBeenCalledWith(admin, {
			workspaceId: "workspace-1",
			conversationId: "conversation-1",
			inboundMessageId: "inbound-1",
			connectorId: "gb-customer-agent",
			connectorRunId: "gb-run-1",
			connectorVersion: "connector:draft-run:v1",
			latencyMs: expect.any(Number),
			response: connectorResponse,
		});
		expect(result.summary).toBe(
			"connector.draft_run created_draft connector=gb-customer-agent inbound=inbound-1 draft=draft-1",
		);
	});

	it("propagates latencyMs to the success-path record on the human_review path [A1]", async () => {
		// A1 regression guard: the amber (human_review) branch flows through the
		// SAME success-path `recordConnectorDraftRunInSupabase` call as
		// draft_created, so the worker-measured GBCA latency (responder_runs
		// .latency_ms) is populated for human_review rows too — not just
		// draft_reply. This lets us distinguish sub-second safety refusals from
		// multi-minute GBCA hangs on the 94%-of-amber trip.
		readWorkspaceSecretMock.mockResolvedValue("connector-token");
		const connectorResponse = {
			version: "connector_draft_run_response_v1",
			connectorId: "gb-customer-agent",
			runId: "gb-run-1",
			status: "human_review",
			evidence: [
				{ type: "message", id: "inbound-1" },
				{
					type: "connector",
					id: "draft-stream-safety:unsafe_active_inquiry_context",
					quote: JSON.stringify({
						reason: "unsafe_active_inquiry_context",
						boundary: "operator_review_required",
						trippedCheck: "pii_boundary_active_inquiry",
					}),
				},
			],
			proposedActions: [{ type: "human_review", requiresHumanApproval: true }],
		};
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			status: 200,
			json: async () => connectorResponse,
		});
		vi.stubGlobal("fetch", fetchMock);
		recordConnectorDraftRunInSupabaseMock.mockResolvedValue({
			action: "created_draft",
			draftId: "draft-hr-1",
			idempotencyKey: "idem-hr-1",
			route: "human_review",
		});

		await runConnectorDraftRunJob({ admin, job, payload });

		expect(recordConnectorDraftRunInSupabaseMock).toHaveBeenCalledWith(admin, {
			workspaceId: "workspace-1",
			conversationId: "conversation-1",
			inboundMessageId: "inbound-1",
			connectorId: "gb-customer-agent",
			connectorRunId: "gb-run-1",
			connectorVersion: "connector:draft-run:v1",
			latencyMs: expect.any(Number),
			response: connectorResponse,
		});
		const call = recordConnectorDraftRunInSupabaseMock.mock.calls[0][1];
		expect(call.latencyMs).toBeGreaterThanOrEqual(0);
		expect(call.response.status).toBe("human_review");
	});

	it("passes through URL-bearing checkout drafts and evidence without auto-send side effects", async () => {
		readWorkspaceSecretMock.mockResolvedValue("connector-token");
		const checkoutUrl =
			"https://www.gbviaggi.it/book/porto-rhoca-12-19-7-26-2ad";
		const connectorResponse = {
			version: "connector_draft_run_response_v1",
			connectorId: "gb-customer-agent",
			runId: "gb-run-1",
			status: "draft_created",
			draft: {
				body: `Perfetto, per il Villaggio Porto Rhoca dal 12-19 luglio per 2 adulti ti lascio qui il link:\n${checkoutUrl}\n\nSe vuoi puoi vedere tutto da lì, oppure resto qui e ti aiuto io su WhatsApp 😊`,
				language: "it",
				safeToAutoSend: false,
				requiresHumanApproval: true,
			},
			evidence: [
				{ type: "message", id: "inbound-1" },
				{
					type: "external_reference",
					id: "checkout_link:porto-rhoca-12-19-7-26-2ad",
					url: checkoutUrl,
					quote:
						"Checkout link for Villaggio Porto Rhoca, 2026-07-12 to 2026-07-19, 2 adults.",
				},
			],
			proposedActions: [{ type: "draft_reply", requiresHumanApproval: true }],
		};
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			status: 200,
			json: async () => connectorResponse,
		});
		vi.stubGlobal("fetch", fetchMock);
		recordConnectorDraftRunInSupabaseMock.mockResolvedValue({
			action: "created_draft",
			draftId: "draft-checkout-link",
			idempotencyKey: "idem-checkout-link",
			route: "draft_reply",
		});

		const result = await runConnectorDraftRunJob({ admin, job, payload });

		expect(recordConnectorDraftRunInSupabaseMock).toHaveBeenCalledWith(admin, {
			workspaceId: "workspace-1",
			conversationId: "conversation-1",
			inboundMessageId: "inbound-1",
			connectorId: "gb-customer-agent",
			connectorRunId: "gb-run-1",
			connectorVersion: "connector:draft-run:v1",
			latencyMs: expect.any(Number),
			response: connectorResponse,
		});
		expect(fetchMock).toHaveBeenCalledWith(
			"https://gb-agent.example.com/api/agent/draft-run",
			expect.objectContaining({
				method: "POST",
				redirect: "error",
				headers: expect.objectContaining({
					Authorization: "Bearer connector-token",
					"Content-Type": "application/json",
				}),
			}),
		);
		expect(connectorResponse.draft.safeToAutoSend).toBe(false);
		expect(connectorResponse.draft.requiresHumanApproval).toBe(true);
		expect(JSON.stringify(connectorResponse)).toContain(checkoutUrl);
		expect(JSON.stringify(connectorResponse)).not.toContain("sourceRowPlan");
		expect(result.summary).toBe(
			"connector.draft_run created_draft connector=gb-customer-agent inbound=inbound-1 draft=draft-checkout-link",
		);
	});

	it("preserves message-history email and organic post campaign summary in worker payloads", async () => {
		const parsed = parseConnectorDraftRunJobPayload({
			...payload,
			contact: {
				...payload.contact,
				email: "giovanna.facchino@libero.it",
				emailSource: "message_history",
			},
			messages: [
				{
					id: "m-quote-slots",
					direction: "inbound",
					body: "Nicotera beach village 18-25 luglio 2 adulti e bambine 4 e 9 anni",
					createdAt: "2026-06-03T19:15:00.000Z",
				},
				{
					id: "m-email",
					direction: "inbound",
					body: "[redacted-email]",
					createdAt: "2026-06-03T19:19:00.000Z",
				},
			],
			context: {
				...payload.context,
				campaignSummary: {
					source: "unknown",
					headline: "GB Viaggi",
					body: "Post Meta organico/post\nGH Baraka Village 4* Scoglitti soggiorni fino al 7 giugno",
					sourceUrl: "https://fb.me/1Yz1XV030z",
				},
			},
		});

		expect(parsed.contact).toMatchObject({
			email: "giovanna.facchino@libero.it",
			emailSource: "message_history",
		});
		expect(parsed.context.campaignSummary).toMatchObject({
			source: "unknown",
			headline: "GB Viaggi",
			sourceUrl: "https://fb.me/1Yz1XV030z",
		});
		expect(parsed.context.campaignSummary?.body).toContain(
			"Post Meta organico/post",
		);
		expect(parsed.context.campaignSummary?.body).toContain("GH Baraka Village");
		expect(parsed.context.activeInquiry).toMatchObject({
			version: "switchbord_active_inquiry_v1",
			latestInboundMessageId: "inbound-1",
		});
		expect(parsed.context.activeInquiry?.sourceCards?.[0]).toMatchObject({
			type: "meta_ad",
			campaignName: "Estate Calabria",
			adName: "Porto Rhoca family ad",
		});
	});

	it("BORD-944 Defect B: preserves canonical /book URLs (phone-shaped slug) in transcriptText while still redacting real phone numbers", () => {
		const bookUrl =
			"https://www.gbviaggi.it/book/porto-rhoca-19-26-7-26-2ad-946";
		const parsed = parseConnectorDraftRunJobPayload({
			...payload,
			context: {
				...payload.context,
				activeInquiry: {
					version: "switchbord_active_inquiry_v1",
					latestInboundMessageId: "inbound-1",
					transcriptText: `Conversation:\nOUTBOUND 2026-07-13T21:40:00.000Z (GB Agent) Ecco il preventivo:\n👉 ${bookUrl}\nChiamami al +39 333 1234567`,
					messages: [
						{
							id: "inbound-1",
							direction: "inbound",
							body: "Posso ricevere informazioni?",
							createdAt: "2026-07-13T21:39:00.000Z",
						},
					],
				},
			},
		});

		const transcript = parsed.context.activeInquiry?.transcriptText ?? "";
		// The canonical /book URL must survive the worker's redaction pass byte-for-byte.
		expect(transcript).toContain(bookUrl);
		// The slug's phone-shaped digit run must NOT be corrupted.
		expect(transcript).not.toContain("porto-rhoca-[redacted]");
		// A genuine phone number outside a /book URL must still be redacted.
		expect(transcript).not.toContain("+39 333 1234567");
		expect(transcript).toContain("[redacted]");
	});

	it("marks draft.generate requests as fullAgentMode for Draft-with-me/proactive parity", async () => {
		readWorkspaceSecretMock.mockResolvedValue("connector-token");
		const connectorResponse = {
			version: "connector_draft_run_response_v1",
			connectorId: "gb-customer-agent",
			runId: "gb-run-1",
			status: "draft_created",
			draft: {
				body: "Ciao, ti preparo una proposta completa.",
				language: "it",
				safeToAutoSend: false,
				requiresHumanApproval: true,
			},
			evidence: [{ type: "message", id: "inbound-1" }],
		};
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			status: 200,
			json: async () => connectorResponse,
		});
		vi.stubGlobal("fetch", fetchMock);
		recordConnectorDraftRunInSupabaseMock.mockResolvedValue({
			action: "created_draft",
			draftId: "draft-1",
			idempotencyKey: "idem-1",
			route: "draft_reply",
		});

		await runConnectorDraftRunJob({
			admin,
			job,
			payload: { ...payload, actionId: "draft.generate" },
		});

		const sentBody = JSON.parse(fetchMock.mock.calls[0][1].body);
		expect(sentBody.actionId).toBe("draft.generate");
		expect(sentBody.context.fullAgentMode).toBe(true);
	});

	it("rejects missing trusted host and host mismatches before reading the token", async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);

		await expect(
			runConnectorDraftRunJob({
				admin,
				job,
				payload: { ...payload, expectedEndpointHost: "" },
			}),
		).rejects.toThrow(/trusted endpoint host/);
		await expect(
			runConnectorDraftRunJob({
				admin,
				job,
				payload: {
					...payload,
					endpointUrl: "https://attacker.example.com/api/agent/draft-run",
				},
			}),
		).rejects.toThrow(/endpoint host mismatch/);
		expect(readWorkspaceSecretMock).not.toHaveBeenCalled();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("rejects non-draft paths before reading the token", async () => {
		await expect(
			runConnectorDraftRunJob({
				admin,
				job,
				payload: {
					...payload,
					endpointUrl: "https://gb-agent.example.com/api/healthz",
				},
			}),
		).rejects.toThrow(/invalid endpointUrl/);
		expect(readWorkspaceSecretMock).not.toHaveBeenCalled();
	});

	it("rejects private DNS results before reading the token", async () => {
		for (const address of [
			"10.0.0.10",
			"64:ff9b::a00:1",
			"2002:0a00:1::",
			"100::1",
			"2001::1",
			"fec0::1",
			"4000::1",
			"3fff::1",
		] as const) {
			dnsLookupMock.mockResolvedValueOnce([
				{ address, family: address.includes(":") ? 6 : 4 },
			]);
			await expect(
				runConnectorDraftRunJob({ admin, job, payload }),
			).rejects.toThrow(/unsafe endpoint/);
		}
		expect(readWorkspaceSecretMock).not.toHaveBeenCalled();
	});

	it("rejects unmasked phone context before reading the token", async () => {
		await expect(
			runConnectorDraftRunJob({
				admin,
				job,
				payload: {
					...payload,
					contact: { ...payload.contact, phoneE164Redacted: "12345678" },
				},
			}),
		).rejects.toThrow(/raw phone/);
		expect(readWorkspaceSecretMock).not.toHaveBeenCalled();
	});

	it("throws before fetch or persistence when the connector token is missing", async () => {
		readWorkspaceSecretMock.mockResolvedValue(undefined);
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);

		await expect(
			runConnectorDraftRunJob({ admin, job, payload }),
		).rejects.toThrow(/missing connector token/);
		expect(fetchMock).not.toHaveBeenCalled();
		expect(recordConnectorDraftRunInSupabaseMock).not.toHaveBeenCalled();
	});

	it("rejects connector responses whose connector/run identity does not match", async () => {
		for (const responsePatch of [
			{ connectorId: "other-agent", runId: "gb-run-1" },
			{ connectorId: "gb-customer-agent", runId: "other-run" },
		] as const) {
			readWorkspaceSecretMock.mockReset();
			recordConnectorDraftRunInSupabaseMock.mockReset();
			readWorkspaceSecretMock.mockResolvedValue("connector-token");
			vi.stubGlobal(
				"fetch",
				vi.fn().mockResolvedValue({
					ok: true,
					status: 200,
					json: async () => ({
						version: "connector_draft_run_response_v1",
						status: "no_reply",
						evidence: [{ type: "message", id: "inbound-1" }],
						...responsePatch,
					}),
				}),
			);

			await expect(
				runConnectorDraftRunJob({ admin, job, payload }),
			).rejects.toThrow(/mismatch/);
			expect(recordConnectorDraftRunInSupabaseMock).not.toHaveBeenCalled();
		}
	});

	it("broadcasts a completed terminal event on success [BORD-738]", async () => {
		readWorkspaceSecretMock.mockResolvedValue("connector-token");
		const connectorResponse = {
			version: "connector_draft_run_response_v1",
			connectorId: "gb-customer-agent",
			runId: "gb-run-1",
			status: "draft_created",
			draft: {
				body: "Ciao Maria!",
				language: "it",
				safeToAutoSend: false,
				requiresHumanApproval: true,
			},
			evidence: [{ type: "message", id: "inbound-1" }],
		};
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: true,
				status: 200,
				json: async () => connectorResponse,
			}),
		);
		recordConnectorDraftRunInSupabaseMock.mockResolvedValue({
			action: "created_draft",
			draftId: "draft-1",
			idempotencyKey: "idem-1",
			route: "draft_reply",
		});

		await runConnectorDraftRunJob({ admin, job, payload });

		expect(broadcastEventMock).toHaveBeenCalledTimes(2);
		expect(broadcastEventMock).toHaveBeenNthCalledWith(
			1,
			"workspace-1",
			"connector_draft_run_started",
			{
				runId: "gb-run-1",
				conversationId: "conversation-1",
				inboundMessageId: "inbound-1",
				status: "started",
			},
		);
		expect(broadcastEventMock).toHaveBeenNthCalledWith(
			2,
			"workspace-1",
			"connector_draft_run_completed",
			{
				runId: "gb-run-1",
				conversationId: "conversation-1",
				inboundMessageId: "inbound-1",
				status: "completed",
				// Soft-end (PR B): the terminal shape rides along so the inbox can
				// distinguish routes without a follow-up query.
				connectorStatus: "draft_created",
				route: "draft_reply",
				action: "created_draft",
			},
		);
		// Success path must NOT record a failure outcome row.
		expect(recordConnectorDraftRunFailureInSupabaseMock).not.toHaveBeenCalled();
	});

	// ── Soft-end (PR B): terminal shape on completed broadcasts ───────────────

	const softEndConnectorResponse = (
		overrides: Record<string, unknown> = {},
	) => ({
		version: "connector_draft_run_response_v1",
		connectorId: "gb-customer-agent",
		runId: "gb-run-1",
		status: "no_reply",
		evidence: [{ type: "message", id: "inbound-1" }],
		...overrides,
	});

	it("broadcasts route=no_reply with the closed-enum reason and no draft body [soft-end]", async () => {
		readWorkspaceSecretMock.mockResolvedValue("connector-token");
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: true,
				status: 200,
				json: async () =>
					softEndConnectorResponse({
						noReply: {
							reason: "soft_close",
							confidence: 0.93,
							source: "deterministic",
						},
						suppressFollowups: true,
						stopAutonomousContinuation: true,
					}),
			}),
		);
		recordConnectorDraftRunInSupabaseMock.mockResolvedValue({
			action: "skipped_no_draft",
			draftId: null,
			idempotencyKey: "idem-no-reply",
			route: "no_reply",
			connectorStatus: "no_reply",
			noReplyReason: "soft_close",
			stopAutonomousContinuation: true,
			suppressFollowups: true,
		});

		await runConnectorDraftRunJob({ admin, job, payload });

		const completed = broadcastEventMock.mock.calls.find(
			(call) => call[1] === "connector_draft_run_completed",
		);
		expect(completed?.[2]).toEqual({
			runId: "gb-run-1",
			conversationId: "conversation-1",
			inboundMessageId: "inbound-1",
			status: "completed",
			connectorStatus: "no_reply",
			route: "no_reply",
			action: "skipped_no_draft",
			noReplyReason: "soft_close",
		});
		// Realtime payloads stay content-free: no draft body, customer text,
		// evidence, or confidence numbers.
		const serialized = JSON.stringify(completed?.[2]);
		expect(serialized).not.toContain("Vorrei");
		expect(serialized).not.toContain("0.93");
		expect(serialized).not.toContain("evidence");
	});

	it("omits noReplyReason when GBCA sends a bare no_reply (rolling deploy)", async () => {
		readWorkspaceSecretMock.mockResolvedValue("connector-token");
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: true,
				status: 200,
				json: async () => softEndConnectorResponse(),
			}),
		);
		recordConnectorDraftRunInSupabaseMock.mockResolvedValue({
			action: "skipped_no_draft",
			draftId: null,
			idempotencyKey: "idem-bare",
			route: "no_reply",
			connectorStatus: "no_reply",
			stopAutonomousContinuation: true,
			suppressFollowups: true,
		});

		await runConnectorDraftRunJob({ admin, job, payload });

		const completed = broadcastEventMock.mock.calls.find(
			(call) => call[1] === "connector_draft_run_completed",
		);
		expect(completed?.[2]).toEqual({
			runId: "gb-run-1",
			conversationId: "conversation-1",
			inboundMessageId: "inbound-1",
			status: "completed",
			connectorStatus: "no_reply",
			route: "no_reply",
			action: "skipped_no_draft",
		});
	});

	it("broadcasts route=human_review for an operator handoff [soft-end]", async () => {
		readWorkspaceSecretMock.mockResolvedValue("connector-token");
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: true,
				status: 200,
				json: async () => softEndConnectorResponse({ status: "human_review" }),
			}),
		);
		recordConnectorDraftRunInSupabaseMock.mockResolvedValue({
			action: "created_draft",
			draftId: "draft-hr",
			idempotencyKey: "idem-hr",
			route: "human_review",
			connectorStatus: "human_review",
			stopAutonomousContinuation: false,
			suppressFollowups: false,
		});

		await runConnectorDraftRunJob({ admin, job, payload });

		const completed = broadcastEventMock.mock.calls.find(
			(call) => call[1] === "connector_draft_run_completed",
		);
		expect(completed?.[2]).toMatchObject({
			connectorStatus: "human_review",
			route: "human_review",
			action: "created_draft",
		});
		expect(completed?.[2]).not.toHaveProperty("noReplyReason");
	});

	it("preserves context.automation verbatim through the parser and outbound request [soft-end]", async () => {
		readWorkspaceSecretMock.mockResolvedValue("connector-token");
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			status: 200,
			json: async () => softEndConnectorResponse({ status: "no_reply" }),
		});
		vi.stubGlobal("fetch", fetchMock);
		recordConnectorDraftRunInSupabaseMock.mockResolvedValue({
			action: "skipped_no_draft",
			draftId: null,
			idempotencyKey: "idem-automation",
			route: "no_reply",
			connectorStatus: "no_reply",
		});

		const automationPayload = parseConnectorDraftRunJobPayload({
			...payload,
			context: {
				...payload.context,
				automation: {
					triggerReason: "continuation",
					autonomousContinuation: true,
				},
			},
		});
		// The allowlist parser must keep the block (adding it only upstream in
		// buildProactivePayload would be silently dropped here).
		expect(automationPayload.context.automation).toEqual({
			triggerReason: "continuation",
			autonomousContinuation: true,
		});

		await runConnectorDraftRunJob({
			admin,
			job,
			payload: automationPayload,
		});

		const body = JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string);
		expect(body.context.automation).toEqual({
			triggerReason: "continuation",
			autonomousContinuation: true,
		});
	});

	it("drops a malformed automation block instead of failing the strict request [soft-end]", () => {
		for (const automation of [
			{ triggerReason: "operator_hunch", autonomousContinuation: false },
			{ triggerReason: "continuation", autonomousContinuation: "true" },
			{ triggerReason: "continuation" },
			"continuation",
			null,
		]) {
			const parsed = parseConnectorDraftRunJobPayload({
				...payload,
				context: { ...payload.context, automation },
			});
			expect(parsed.context.automation).toBeUndefined();
		}
	});

	it("records a failure outcome and broadcasts a failed terminal event when the connector errors [BORD-738]", async () => {
		readWorkspaceSecretMock.mockResolvedValue("connector-token");
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: false,
				status: 502,
				json: async () => ({}),
			}),
		);

		await expect(
			runConnectorDraftRunJob({ admin, job, payload }),
		).rejects.toThrow(/connector responded 502/);

		// Telemetry: failure outcome recorded on the draft run row.
		expect(recordConnectorDraftRunFailureInSupabaseMock).toHaveBeenCalledTimes(
			1,
		);
		expect(recordConnectorDraftRunFailureInSupabaseMock).toHaveBeenCalledWith(
			admin,
			expect.objectContaining({
				workspaceId: "workspace-1",
				conversationId: "conversation-1",
				connectorId: "gb-customer-agent",
				connectorRunId: "gb-run-1",
				outcome: "failed",
				reason: expect.stringContaining("502"),
			}),
		);

		// Broadcast: started event shows the same pulsing robot, then failed
		// terminal event retires it.
		expect(broadcastEventMock).toHaveBeenCalledTimes(2);
		expect(broadcastEventMock).toHaveBeenNthCalledWith(
			1,
			"workspace-1",
			"connector_draft_run_started",
			expect.objectContaining({
				runId: "gb-run-1",
				conversationId: "conversation-1",
				inboundMessageId: "inbound-1",
				status: "started",
			}),
		);
		expect(broadcastEventMock).toHaveBeenNthCalledWith(
			2,
			"workspace-1",
			"connector_draft_run_failed",
			expect.objectContaining({
				runId: "gb-run-1",
				conversationId: "conversation-1",
				status: "failed",
			}),
		);
		// The persistence finalizer must never run on a failed connector call.
		expect(recordConnectorDraftRunInSupabaseMock).not.toHaveBeenCalled();
	});

	it("does not record a failure outcome for disabled jobs [BORD-738]", async () => {
		const result = await runConnectorDraftRunJob({
			admin,
			job,
			payload: { ...payload, enabled: false },
		});
		expect(result.summary).toContain("disabled");
		expect(recordConnectorDraftRunFailureInSupabaseMock).not.toHaveBeenCalled();
		expect(broadcastEventMock).not.toHaveBeenCalled();
	});

	// ── BORD-922: timeout override ───────────────────────────────────────────────
	it("honors caller-supplied timeoutMs (BORD-922 proactive + auto-send-first)", async () => {
		readWorkspaceSecretMock.mockResolvedValue("connector-token");
		const connectorResponse = {
			version: "connector_draft_run_response_v1",
			connectorId: "gb-customer-agent",
			runId: "gb-run-1",
			status: "draft_created",
			draft: {
				body: "ok",
				language: "it",
				safeToAutoSend: false,
				requiresHumanApproval: true,
			},
			evidence: [{ type: "message", id: "inbound-1" }],
		};
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			status: 200,
			json: async () => connectorResponse,
		});
		vi.stubGlobal("fetch", fetchMock);
		recordConnectorDraftRunInSupabaseMock.mockResolvedValue({
			action: "created_draft",
			draftId: "draft-1",
			idempotencyKey: "idem-1",
			route: "draft_reply",
		});

		// Caller passes a 60s timeout — the test exercises the connectorTimeoutMs
		// selection logic: when timeoutMs is provided it wins over the default
		// 240s for draft.generate / 30s for draft.run. We don't intercept the
		// socket; instead we just verify the run completes successfully with the
		// override path and the broadcast lifecycle is intact.
		await runConnectorDraftRunJob({
			admin,
			job,
			payload: { ...payload, actionId: "draft.generate" },
			timeoutMs: 60_000,
		});

		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(broadcastEventMock).toHaveBeenCalledWith(
			"workspace-1",
			"connector_draft_run_started",
			expect.objectContaining({ runId: "gb-run-1" }),
		);
		expect(broadcastEventMock).toHaveBeenCalledWith(
			"workspace-1",
			"connector_draft_run_completed",
			expect.objectContaining({ runId: "gb-run-1" }),
		);
	});
});
