import { beforeEach, describe, expect, it, vi } from "vitest";

const dnsLookupMock = vi.hoisted(() => vi.fn());
const authMock = vi.hoisted(() => vi.fn());
const resolveAccessMock = vi.hoisted(() => vi.fn());
const getSettingsOverviewMock = vi.hoisted(() => vi.fn());
const getGbAgentAccessDecisionMock = vi.hoisted(() => vi.fn());
const getConversationByIdMock = vi.hoisted(() => vi.fn());
const queueOutboxJobMock = vi.hoisted(() => vi.fn());
const appendOutboundMessageMock = vi.hoisted(() => vi.fn());
const markConversationReadMock = vi.hoisted(() => vi.fn());
const readWorkspaceSecretMock = vi.hoisted(() => vi.fn());
const updateDeveloperIntegrationsMock = vi.hoisted(() => vi.fn());
const updateWorkspaceSecretsMock = vi.hoisted(() => vi.fn());

vi.mock("node:dns/promises", () => ({
	default: { lookup: dnsLookupMock },
	lookup: dnsLookupMock,
}));

vi.mock("@repo/auth/server", () => ({
	auth: authMock,
}));

vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest: resolveAccessMock,
}));

vi.mock("@repo/database", () => ({
	appendOutboundMessage: appendOutboundMessageMock,
	getConversationById: getConversationByIdMock,
	getGbAgentAccessDecision: getGbAgentAccessDecisionMock,
	getSettingsOverview: getSettingsOverviewMock,
	markConversationRead: markConversationReadMock,
	queueOutboxJob: queueOutboxJobMock,
	readWorkspaceSecret: readWorkspaceSecretMock,
	updateDeveloperIntegrations: updateDeveloperIntegrationsMock,
	updateWorkspaceSecrets: updateWorkspaceSecretsMock,
}));

import { POST } from "./route";

const configuredOverview = {
	developer: {
		integrations: [
			{
				id: "gb-customer-agent",
				name: "GB customer agent",
				category: "support",
				status: "configured",
				enabled: true,
				endpointUrl: "https://gb-agent.example.com/api/agent/draft-run",
				notes: "Draft-only external agent connector",
			},
		],
		credentials: [
			{
				id: "gb-agent-tool-surface-token",
				configured: true,
				maskedValue: "••••face",
				validationStatus: "unknown",
			},
		],
	},
};

const inboundMessage = {
	id: "msg-inbound-1",
	direction: "inbound",
	deliveryStatus: "read",
	authorLabel: "Maria Rossi",
	body: "Sent",
	meta: {
		replyKind: "interactive_flow",
		flowResponseRedacted: {
			period: "Settembre",
			party: "2 adulti",
			destination: "Puglia",
			flow_token: "should-not-leak",
		},
	},
	// Regression: Supabase/Postgres can return timestamptz strings with a
	// numeric offset ("+00:00"). GBCA's strict z.datetime() rejected this shape,
	// causing connector.draft_run jobs to fail and the UI to show a 90s timeout.
	createdAt: "2026-06-01T10:14:24+00:00",
	providerMessageId: "wamid.raw-provider-id",
	rawProviderPayload: { unsafePhone: "12345678", credentialSentinel: "abc123" },
	phoneE164: "+15551234567",
	media: {
		type: "image",
		url: "https://cdn.example.com/raw-private-media.jpg",
		caption: "Tour photo cliente@example.com +39 333 123 4635",
		mimeType: "image/jpeg",
	},
};

const conversation = {
	id: "conv-1",
	channel: {
		id: "channel-1",
		provider: "meta_whatsapp_cloud",
		displayName: "WhatsApp",
	},
	contact: {
		id: "contact-1",
		name: "Maria Rossi",
		phone_e164: "+393331234635",
		email: "maria.rossi@example.com",
		locale: "it",
		tags: [{ id: "tag-1", label: "VIP" }],
	},
	campaign: { id: "campaign-1", name: "Spring Campaign" },
	attribution: {
		provider: "meta_whatsapp_cloud",
		sourceType: "ad",
		headline: "Vacanze in Calabria per famiglie",
		adBodyPreview:
			"Porto Rhoca a giugno. Scrivi a ads@example.com o +39 333 123 4635",
		metaAdName: "Porto Rhoca family ad",
		metaCampaignName: "Estate Calabria",
		sourceUrl: "https://facebook.com/ads/example?access_token=secret#frag",
	},
	clientContext: {
		provider: "travio",
		campaignId: "campaign-context-1",
		campaignRecipientId: "recipient-1",
		contactId: "contact-1",
		practices: [{ travioPraticaId: "journey-raw", travioUrl: "https://crm" }],
		source: "identity_resolution",
		snapshotAt: "2026-05-19T07:00:00.000Z",
	},
	tags: [{ id: "label-1", label: "Needs follow-up" }],
	messages: [
		{
			id: "msg-old-inbound-1",
			direction: "inbound",
			deliveryStatus: "read",
			authorLabel: "Maria Rossi",
			body: "Vorrei Ferragosto per 3 adulti e una ragazza di 13 anni",
			createdAt: "2026-05-01T10:00:00.000Z",
		},
		{
			id: "msg-old-outbound-1",
			direction: "outbound",
			deliveryStatus: "sent",
			authorLabel: "Operator",
			body: "Controllo le opzioni per Ferragosto per 3 adulti e una ragazza.",
			createdAt: "2026-05-01T10:05:00.000Z",
		},
		{
			id: "msg-outbound-1",
			direction: "outbound",
			deliveryStatus: "sent",
			authorLabel: "Operator",
			body: "Ciao! Ti mando alcune proposte in Calabria.",
			createdAt: "2026-05-19T06:55:00.000Z",
		},
		{
			id: "msg-internal-1",
			direction: "internal",
			deliveryStatus: "read",
			authorLabel: "Operator",
			body: "NOTA INTERNA: margine e pratica da non inviare",
			createdAt: "2026-05-19T06:57:00.000Z",
		},
		inboundMessage,
		{
			id: "msg-future-same-ts",
			direction: "inbound",
			deliveryStatus: "read",
			authorLabel: "Maria Rossi",
			body: "FUTURE MESSAGE SHOULD NOT BE SENT",
			createdAt: "2026-06-01T10:14:24+00:00",
		},
	],
};

const activeAccess = {
	status: "active",
	workspace: { id: "ws-authenticated" },
};

const routeContext = (conversationId = "conv-1") => ({
	params: Promise.resolve({ conversationId }),
});

const request = (body: unknown, pathConversationId = "conv-1") =>
	new Request(
		`http://localhost/api/inbox/conversations/${pathConversationId}/connector-drafts/gb-agent`,
		{
			method: "POST",
			headers: {
				"content-type": "application/json",
				cookie: "sw_workspace_id=00000000-0000-4000-8000-000000000999",
			},
			body: JSON.stringify(body),
		},
	);

const assertNoWrites = () => {
	expect(queueOutboxJobMock).not.toHaveBeenCalled();
	expect(appendOutboundMessageMock).not.toHaveBeenCalled();
	expect(markConversationReadMock).not.toHaveBeenCalled();
	expect(readWorkspaceSecretMock).not.toHaveBeenCalled();
	expect(updateDeveloperIntegrationsMock).not.toHaveBeenCalled();
	expect(updateWorkspaceSecretsMock).not.toHaveBeenCalled();
};

describe("POST /api/inbox/conversations/[conversationId]/connector-drafts/gb-agent", () => {
	beforeEach(() => {
		dnsLookupMock.mockReset();
		dnsLookupMock.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
		authMock.mockReset();
		resolveAccessMock.mockReset();
		getSettingsOverviewMock.mockReset();
		getGbAgentAccessDecisionMock.mockReset();
		getConversationByIdMock.mockReset();
		queueOutboxJobMock.mockReset();
		appendOutboundMessageMock.mockReset();
		markConversationReadMock.mockReset();
		readWorkspaceSecretMock.mockReset();
		updateDeveloperIntegrationsMock.mockReset();
		updateWorkspaceSecretsMock.mockReset();

		authMock.mockResolvedValue({
			userId: "user-1",
			user: {
				email: "operator@example.com",
				email_confirmed_at: "now",
				user_metadata: { first_name: "Nadia", last_name: "Operator" },
			},
		});
		resolveAccessMock.mockResolvedValue(activeAccess);
		getSettingsOverviewMock.mockResolvedValue(configuredOverview);
		getGbAgentAccessDecisionMock.mockResolvedValue({
			allowed: true,
			reason: null,
			mode: "draft_reply",
			settings: { includeCustomerTravelContext: false },
		});
		getConversationByIdMock.mockResolvedValue(conversation);
		queueOutboxJobMock.mockResolvedValue({ id: "job-1" });
	});

	it("returns 401 for unauthenticated operators and queues nothing", async () => {
		authMock.mockResolvedValue({ userId: null, user: null });

		const response = await POST(
			request({ inboundMessageId: "msg-inbound-1" }),
			routeContext(),
		);

		expect(response.status).toBe(401);
		await expect(response.json()).resolves.toEqual({
			error: "unauthenticated",
		});
		expect(resolveAccessMock).not.toHaveBeenCalled();
		expect(getSettingsOverviewMock).not.toHaveBeenCalled();
		expect(getGbAgentAccessDecisionMock).not.toHaveBeenCalled();
		expect(getConversationByIdMock).not.toHaveBeenCalled();
		assertNoWrites();
	});

	it("returns 403 for operators without active workspace access and queues nothing", async () => {
		resolveAccessMock.mockResolvedValue({
			status: "forbidden",
			workspace: null,
		});

		const response = await POST(
			request({ inboundMessageId: "msg-inbound-1" }),
			routeContext(),
		);

		expect(response.status).toBe(403);
		await expect(response.json()).resolves.toEqual({ error: "forbidden" });
		expect(getSettingsOverviewMock).not.toHaveBeenCalled();
		expect(getGbAgentAccessDecisionMock).not.toHaveBeenCalled();
		expect(getConversationByIdMock).not.toHaveBeenCalled();
		assertNoWrites();
	});

	it("rejects invalid IDs, JSON, and workspaceId body attempts before queueing", async () => {
		const invalidResponses = [
			await POST(
				request({ inboundMessageId: "msg-inbound-1" }, "   "),
				routeContext("   "),
			),
			await POST(request({ inboundMessageId: "" }), routeContext()),
			await POST(
				request({
					inboundMessageId: "msg-inbound-1",
					workspaceId: "attacker-ws",
				}),
				routeContext(),
			),
			await POST(
				new Request(
					"http://localhost/api/inbox/conversations/conv-1/connector-drafts/gb-agent",
					{
						method: "POST",
						headers: { "content-type": "application/json" },
						body: "{not-json",
					},
				),
				routeContext(),
			),
		];

		for (const response of invalidResponses) {
			expect(response.status).toBe(400);
		}
		expect(getSettingsOverviewMock).not.toHaveBeenCalled();
		expect(getGbAgentAccessDecisionMock).not.toHaveBeenCalled();
		expect(getConversationByIdMock).not.toHaveBeenCalled();
		assertNoWrites();
	});

	it("rejects operators without GB-Agent draft-reply mode access before connector lookup", async () => {
		getGbAgentAccessDecisionMock.mockResolvedValueOnce({
			allowed: false,
			reason: "not_allowlisted",
			mode: "draft_reply",
		});

		const response = await POST(
			request({ inboundMessageId: "msg-inbound-1" }),
			routeContext(),
		);

		expect(response.status).toBe(403);
		await expect(response.json()).resolves.toEqual({
			error: "gb_agent_access_denied",
			reason: "not_allowlisted",
		});
		expect(getGbAgentAccessDecisionMock).toHaveBeenCalledWith({
			workspaceId: "ws-authenticated",
			userId: "user-1",
			mode: "draft_reply",
		});
		expect(getSettingsOverviewMock).not.toHaveBeenCalled();
		expect(getConversationByIdMock).not.toHaveBeenCalled();
		assertNoWrites();
	});

	it("rejects missing, disabled, or not-configured gb-agent settings before queueing", async () => {
		for (const overview of [
			{ developer: { integrations: [] } },
			{
				developer: {
					integrations: [
						{
							id: "gb-customer-agent",
							status: "configured",
							enabled: false,
							endpointUrl: "https://gb-agent.example.com/api/agent/draft-run",
						},
					],
				},
			},
			{
				developer: {
					integrations: [
						{
							id: "gb-customer-agent",
							status: "attention",
							enabled: true,
							endpointUrl: "https://gb-agent.example.com/api/agent/draft-run",
						},
					],
				},
			},
		] as const) {
			getSettingsOverviewMock.mockResolvedValueOnce(overview);
			const response = await POST(
				request({ inboundMessageId: "msg-inbound-1" }),
				routeContext(),
			);

			expect(response.status).toBe(409);
			await expect(response.json()).resolves.toEqual({
				error: "gb_agent_connector_not_configured",
			});
		}
		expect(getConversationByIdMock).not.toHaveBeenCalled();
		assertNoWrites();
	});

	it("returns 404 when the workspace-scoped conversation is not found", async () => {
		getConversationByIdMock.mockResolvedValue(null);

		const response = await POST(
			request({ inboundMessageId: "msg-inbound-1" }),
			routeContext(),
		);

		expect(response.status).toBe(404);
		await expect(response.json()).resolves.toEqual({
			error: "conversation_not_found",
		});
		expect(getConversationByIdMock).toHaveBeenCalledWith(
			"conv-1",
			"ws-authenticated",
		);
		assertNoWrites();
	});

	it("returns 404 when the selected message is missing or not inbound", async () => {
		const missingResponse = await POST(
			request({ inboundMessageId: "missing-msg" }),
			routeContext(),
		);
		expect(missingResponse.status).toBe(404);
		await expect(missingResponse.json()).resolves.toEqual({
			error: "inbound_message_not_found",
		});

		const wrongDirectionResponse = await POST(
			request({ inboundMessageId: "msg-outbound-1" }),
			routeContext(),
		);
		expect(wrongDirectionResponse.status).toBe(404);
		await expect(wrongDirectionResponse.json()).resolves.toEqual({
			error: "inbound_message_not_found",
		});
		assertNoWrites();
	});

	const credentialEndpoint = () => {
		const url = new URL("https://gb-agent.example.com/api/agent/draft-run");
		url.searchParams.set("token", "x");
		return url.toString();
	};

	const userInfoEndpoint = () => {
		const url = new URL("https://gb-agent.example.com/api/agent/draft-run");
		url.username = "u";
		url.password = "p";
		return url.toString();
	};

	it("rejects unsafe configured endpoint URLs before loading the conversation or queueing", async () => {
		for (const endpointUrl of [
			"http://gb-agent.example.com/api/agent/draft-run",
			credentialEndpoint(),
			userInfoEndpoint(),
			"https://gb-agent.example.com/api/agent/draft-run#fragment",
			"https://gb-agent.example.com/api/healthz",
			"https://gb-agent.example.com/",
			"https://gb-agent.example.com/api/agent/draft-run/",
			"https://localhost/api/agent/draft-run",
			"https://127.0.0.1/api/agent/draft-run",
			"https://[::1]/api/agent/draft-run",
			"https://[fc00::1]/api/agent/draft-run",
			"https://[fe80::1]/api/agent/draft-run",
			"https://[64:ff9b::a00:1]/api/agent/draft-run",
			"https://[2002:0a00:1::]/api/agent/draft-run",
			"https://[100::1]/api/agent/draft-run",
			"https://[::ffff:10.0.0.1]/api/agent/draft-run",
			"https://[2001::1]/api/agent/draft-run",
			"https://[2001:2::1]/api/agent/draft-run",
			"https://[2001:20::1]/api/agent/draft-run",
			"https://[::8.8.8.8]/api/agent/draft-run",
			"https://[fec0::1]/api/agent/draft-run",
			"https://[4000::1]/api/agent/draft-run",
			"https://[3fff::1]/api/agent/draft-run",
		] as const) {
			getSettingsOverviewMock.mockResolvedValueOnce({
				developer: {
					integrations: [
						{
							id: "gb-customer-agent",
							status: "configured",
							enabled: true,
							endpointUrl,
						},
					],
				},
			});

			const response = await POST(
				request({ inboundMessageId: "msg-inbound-1" }),
				routeContext(),
			);

			expect(response.status).toBe(409);
			await expect(response.json()).resolves.toEqual({
				error: "gb_agent_connector_endpoint_unsafe",
			});
		}
		expect(getConversationByIdMock).not.toHaveBeenCalled();
		assertNoWrites();
	});

	it("rejects configured endpoints whose DNS resolves to private addresses", async () => {
		for (const address of [
			"10.0.0.10",
			"fc00::1",
			"fe80::1",
			"64:ff9b::a00:1",
			"2002:0a00:1::",
			"100::1",
			"2001::1",
			"2001:2::1",
			"2001:20::1",
			"::8.8.8.8",
			"fec0::1",
			"4000::1",
			"3fff::1",
		] as const) {
			dnsLookupMock.mockResolvedValueOnce([
				{ address, family: address.includes(":") ? 6 : 4 },
			]);

			const response = await POST(
				request({ inboundMessageId: "msg-inbound-1" }),
				routeContext(),
			);

			expect(response.status).toBe(409);
			await expect(response.json()).resolves.toEqual({
				error: "gb_agent_connector_endpoint_unsafe",
			});
			expect(getConversationByIdMock).not.toHaveBeenCalled();
			assertNoWrites();
		}
	});

	it("omits phone-like contact display names from queued connector context", async () => {
		getConversationByIdMock.mockResolvedValueOnce({
			...conversation,
			contact: {
				...conversation.contact,
				name: "+39••••4567",
				displayName: "+39••••4567",
				phoneNumber: "+393331234567",
				phoneE164: "+393331234567",
			},
		});

		const response = await POST(
			request({ inboundMessageId: "msg-inbound-1" }),
			routeContext(),
		);

		expect(response.status).toBe(201);
		const queuedPayload = queueOutboxJobMock.mock.calls[0][0].payload;
		const serialized = JSON.stringify(queuedPayload);
		expect(serialized).not.toContain("+39••••4567");
		expect(serialized).not.toContain("+393331234567");
		expect(queuedPayload.contact).toMatchObject({
			id: "contact-1",
			locale: "it",
			phoneE164Redacted: "+39******567",
			email: "maria.rossi@example.com",
			emailSource: "contact_profile",
		});
		expect(queuedPayload.contact).not.toHaveProperty("displayName");
	});

	it("passes known contact email into queued connector context when there is no opt-out", async () => {
		const response = await POST(
			request({ inboundMessageId: "msg-inbound-1" }),
			routeContext(),
		);

		expect(response.status).toBe(201);
		const queuedPayload = queueOutboxJobMock.mock.calls[0][0].payload;
		expect(queuedPayload.contact).toMatchObject({
			id: "contact-1",
			email: "maria.rossi@example.com",
			emailSource: "contact_profile",
		});
	});

	it("omits known contact email from queued connector context when the contact opted out", async () => {
		getConversationByIdMock.mockResolvedValueOnce({
			...conversation,
			contact: {
				...conversation.contact,
				consentState: "opted_out",
			},
		});

		const response = await POST(
			request({ inboundMessageId: "msg-inbound-1" }),
			routeContext(),
		);

		expect(response.status).toBe(201);
		const queuedPayload = queueOutboxJobMock.mock.calls[0][0].payload;
		expect(queuedPayload.contact).toMatchObject({
			id: "contact-1",
			emailOptOut: true,
		});
		expect(queuedPayload.contact).not.toHaveProperty("email");
		expect(JSON.stringify(queuedPayload)).not.toContain(
			"maria.rossi@example.com",
		);
	});

	it("queues a redacted connector.draft_run job with deterministic dedupe metadata", async () => {
		const response = await POST(
			request({
				inboundMessageId: "msg-inbound-1",
				operatorInstructions: " Please answer in Italian. ",
			}),
			routeContext(),
		);

		expect(response.status).toBe(201);
		await expect(response.json()).resolves.toEqual({
			ok: true,
			jobId: "job-1",
			connectorId: "gb-customer-agent",
			conversationId: "conv-1",
			inboundMessageId: "msg-inbound-1",
			mode: "draft_reply",
		});
		expect(resolveAccessMock).toHaveBeenCalledWith({
			userId: "user-1",
			email: "operator@example.com",
			emailConfirmed: true,
			request: expect.any(Request),
			userMetadata: { first_name: "Nadia", last_name: "Operator" },
		});
		expect(getGbAgentAccessDecisionMock).toHaveBeenCalledWith({
			workspaceId: "ws-authenticated",
			userId: "user-1",
			mode: "draft_reply",
		});
		expect(getSettingsOverviewMock).toHaveBeenCalledWith("ws-authenticated");
		expect(getConversationByIdMock).toHaveBeenCalledWith(
			"conv-1",
			"ws-authenticated",
		);
		expect(queueOutboxJobMock).toHaveBeenCalledTimes(1);
		expect(queueOutboxJobMock).toHaveBeenCalledWith({
			workspaceId: "ws-authenticated",
			jobType: "connector.draft_run",
			priority: 50,
			maxAttempts: 3,
			dedupeKey: expect.stringMatching(/^connector-draft-run:[0-9a-f]{64}$/),
			payload: expect.objectContaining({
				enabled: true,
				connectorId: "gb-customer-agent",
				connectorRunId: expect.stringMatching(
					/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
				),
				actionId: "draft.run",
				endpointUrl: "https://gb-agent.example.com/api/agent/draft-run",
				expectedEndpointHost: "gb-agent.example.com",
				conversationId: "conv-1",
				inboundMessageId: "msg-inbound-1",
				channelId: "channel-1",
				contact: {
					id: "contact-1",
					displayName: "Maria Rossi",
					phoneE164Redacted: "+39******635",
					email: "maria.rossi@example.com",
					emailSource: "contact_profile",
					locale: "it",
				},
				context: expect.objectContaining({
					campaignId: "campaign-context-1",
					campaignRecipientId: "recipient-1",
					allowedActions: ["draft_reply"],
					operatorInstructions: "Please answer in Italian.",
				}),
				mode: "draft_reply",
			}),
		});
		const queuedPayload = queueOutboxJobMock.mock.calls[0][0].payload;
		// Soft Flow anchor: the Flow boundary alone would scope to
		// [msg-outbound-1, msg-inbound-1], but that is below
		// MIN_VISIBLE_CONTEXT_MESSAGES, so the full recent visible window is sent
		// instead. Internal notes and future-dated messages are still excluded.
		expect(
			queuedPayload.messages.map((message: { id: string }) => message.id),
		).toEqual([
			"msg-old-inbound-1",
			"msg-old-outbound-1",
			"msg-outbound-1",
			"msg-inbound-1",
		]);
		// Prior inquiry context is now preserved (the anchor only trims when it
		// still leaves a usable window) so the agent is not starved of history.
		expect(JSON.stringify(queuedPayload.messages)).toContain("Ferragosto");
		const inboundContext =
			queuedPayload.messages[queuedPayload.messages.length - 1];
		expect(inboundContext).toMatchObject({
			id: "msg-inbound-1",
			direction: "inbound",
		});
		expect(inboundContext.createdAt).toBe("2026-06-01T10:14:24.000Z");
		expect(inboundContext.body.length).toBeLessThanOrEqual(4096);
		expect(inboundContext.body).toContain("Flow Response:");
		expect(inboundContext.body).toContain("Domanda: Quando vorrebbe partire?");
		expect(inboundContext.body).toContain("Risposta: Settembre");
		expect(inboundContext.body).toContain(
			"Domanda: In quanti siete? Età bambini/ragazzi?",
		);
		expect(inboundContext.body).toContain("Risposta: 2 adulti");
		expect(inboundContext.body).toContain("Domanda: Dove vorrebbe andare?");
		expect(inboundContext.body).toContain("Risposta: Puglia");
		expect(queuedPayload.context.campaignSummary).toMatchObject({
			source: "ad",
			campaignName: "Estate Calabria",
			adName: "Porto Rhoca family ad",
			headline: "Vacanze in Calabria per famiglie",
			body: "Porto Rhoca a giugno. Scrivi a [redacted-email] o [redacted-phone]",
		});
		expect(queuedPayload.context.allowedActions).toEqual(["draft_reply"]);
		const serialized = JSON.stringify(queuedPayload);
		expect(serialized).not.toContain("+393****4635");
		expect(queuedPayload.contact.email).toBe("maria.rossi@example.com");
		expect(queuedPayload.contact.emailSource).toBe("contact_profile");
		expect(serialized).not.toContain("cliente@example.com");
		expect(serialized).not.toContain("ads@example.com");
		expect(serialized).not.toContain("access_token");
		expect(serialized).not.toContain("secret#frag");
		expect(serialized).not.toContain("+39 333 123 4635");
		expect(serialized).not.toContain("FUTURE MESSAGE SHOULD NOT BE SENT");
		expect(serialized).not.toContain("flow_token");
		expect(serialized).not.toContain("should-not-leak");
		expect(serialized).not.toContain("NOTA INTERNA");
		expect(serialized).not.toContain("margine");
		expect(serialized).not.toContain("rawProviderPayload");
		expect(serialized).not.toContain("abc123");
		expect(serialized).not.toContain('phoneE164"');
		expect(serialized).not.toContain("tag-1");
		expect(serialized).not.toContain("label-1");
		expect(serialized).not.toContain("journey-raw");
		expect(serialized).not.toContain("message.dispatch");
		expect(appendOutboundMessageMock).not.toHaveBeenCalled();
		expect(markConversationReadMock).not.toHaveBeenCalled();
		expect(readWorkspaceSecretMock).not.toHaveBeenCalled();
		expect(updateDeveloperIntegrationsMock).not.toHaveBeenCalled();
		expect(updateWorkspaceSecretsMock).not.toHaveBeenCalled();
	});

	it("passes the travel-context toggle into the queued draft payload", async () => {
		getGbAgentAccessDecisionMock.mockResolvedValueOnce({
			allowed: true,
			reason: null,
			mode: "draft_reply",
			settings: { includeCustomerTravelContext: true },
		});
		getConversationByIdMock.mockResolvedValueOnce({
			...conversation,
			clientContext: {
				...conversation.clientContext,
				travel: {
					version: "gb_travel_context_v1",
					promptSummary: "2 adulti + una ragazza, preventivo Calabria",
				},
			},
		});

		const response = await POST(
			request({ inboundMessageId: "msg-inbound-1" }),
			routeContext(),
		);

		expect(response.status).toBe(201);
		const queuedPayload = queueOutboxJobMock.mock.calls[0][0].payload;
		expect(queuedPayload.context.customerTravelContext).toMatchObject({
			version: "gb_travel_context_v1",
			promptSummary: "2 adulti + una ragazza, preventivo Calabria",
		});
	});

	it("queues message-history email and prior quote context for latest email-only inbound", async () => {
		const messages = [
			{
				id: "m-flow-prompt",
				direction: "inbound",
				deliveryStatus: "read",
				authorLabel: "Giovanna",
				body: "Richiedi un preventivo o parla con un consulente di viaggi.",
				createdAt: "2026-06-03T19:10:00.000Z",
			},
			{
				id: "m-quote-slots",
				direction: "inbound",
				deliveryStatus: "read",
				authorLabel: "Giovanna",
				body: "Buonasera! Vorrei un preventivo per la settimana 18-25 luglio per 4 persone: 2 adulti e due bambine di 4 e 9 anni. Pensione completa. All inclusive",
				createdAt: "2026-06-03T19:15:00.000Z",
			},
			{
				id: "m-name",
				direction: "inbound",
				deliveryStatus: "read",
				authorLabel: "Giovanna",
				body: "Sono Giovanna di Benevento.",
				createdAt: "2026-06-03T19:16:00.000Z",
			},
			{
				id: "m-product",
				direction: "inbound",
				deliveryStatus: "read",
				authorLabel: "Giovanna",
				body: "Nicotera beach village. Vibo Valencia. Calabria.",
				createdAt: "2026-06-03T19:17:00.000Z",
			},
			{
				id: "m-operator-email-request",
				direction: "outbound",
				deliveryStatus: "sent",
				authorLabel: "Operator",
				body: "ciao Giovanna\nMi scrivi la tua mail?",
				createdAt: "2026-06-03T19:18:00.000Z",
			},
			{
				id: "m-email",
				direction: "inbound",
				deliveryStatus: "read",
				authorLabel: "Giovanna",
				body: "giovanna.facchino@libero.it",
				createdAt: "2026-06-03T19:19:00.000Z",
			},
			{
				id: "m-future",
				direction: "inbound",
				deliveryStatus: "read",
				authorLabel: "Giovanna",
				body: "FUTURE MESSAGE SHOULD NOT BE SENT future@example.com",
				createdAt: "2026-06-03T19:19:00.000Z",
			},
		];
		getConversationByIdMock.mockResolvedValueOnce({
			...conversation,
			contact: { ...conversation.contact, email: undefined },
			messages,
		});

		const response = await POST(
			request({ inboundMessageId: "m-email" }),
			routeContext(),
		);

		expect(response.status).toBe(201);
		const queuedPayload = queueOutboxJobMock.mock.calls[0][0].payload;
		expect(queuedPayload.contact).toMatchObject({
			id: "contact-1",
			email: "giovanna.facchino@libero.it",
			emailSource: "message_history",
		});
		expect(
			queuedPayload.messages.map((message: { id: string }) => message.id),
		).toEqual([
			"m-flow-prompt",
			"m-quote-slots",
			"m-name",
			"m-product",
			"m-operator-email-request",
			"m-email",
		]);
		const serializedMessages = JSON.stringify(queuedPayload.messages);
		expect(serializedMessages).toContain("Nicotera beach village");
		expect(serializedMessages).toContain("18-25 luglio");
		expect(serializedMessages).toContain("2 adulti");
		expect(serializedMessages).toContain("4 e 9 anni");
		expect(serializedMessages).toContain("All inclusive");
		expect(serializedMessages).toContain("Mi scrivi la tua mail");
		expect(serializedMessages).toContain("[redacted-email]");
		expect(serializedMessages).not.toContain("giovanna.facchino@libero.it");
		expect(JSON.stringify(queuedPayload)).not.toContain("future@example.com");
		expect(JSON.stringify(queuedPayload)).not.toContain(
			"FUTURE MESSAGE SHOULD NOT BE SENT",
		);
		expect(queuedPayload.context.activeInquiry).toMatchObject({
			version: "switchbord_active_inquiry_v1",
			latestInboundMessageId: "m-email",
			startedAtMessageId: "m-flow-prompt",
		});
		expect(
			queuedPayload.context.activeInquiry.messages.map(
				(message: { id: string }) => message.id,
			),
		).toEqual([
			"m-flow-prompt",
			"m-quote-slots",
			"m-name",
			"m-product",
			"m-operator-email-request",
			"m-email",
		]);
		expect(queuedPayload.context.activeInquiry.transcriptText).toContain(
			"Nicotera beach village",
		);
		expect(queuedPayload.context.activeInquiry.transcriptText).toContain(
			"[redacted-email]",
		);
	});

	it("queues organic Meta post source cards inside strict campaignSummary fields", async () => {
		const inbound = {
			id: "m-scoglitti",
			direction: "inbound",
			deliveryStatus: "read",
			authorLabel: "Nella",
			body: "Salve saremo in due desidererei maggiori informazioni per quanto riguarda la struttura di Scoglitti",
			createdAt: "2026-06-03T19:19:00.000Z",
		};
		getConversationByIdMock.mockResolvedValueOnce({
			...conversation,
			attribution: {
				provider: "meta_whatsapp_cloud",
				sourceType: "post",
				sourceUrl: "https://fb.me/1Yz1XV030z",
				headline: "GB Viaggi",
				adBodyPreview:
					"Sicilia da 87€ ... GH Baraka Village 4* 📍 Scoglitti ... soggiorni fino al 7 giugno ... GH Avalon Sikani",
				enrichmentStatus: "unavailable",
				enrichmentError: "source_type_not_ad",
			},
			messages: [inbound],
		});

		const response = await POST(
			request({ inboundMessageId: "m-scoglitti" }),
			routeContext(),
		);

		expect(response.status).toBe(201);
		const queuedPayload = queueOutboxJobMock.mock.calls[0][0].payload;
		expect(queuedPayload.context.campaignSummary).toMatchObject({
			source: "unknown",
			headline: "GB Viaggi",
			sourceUrl: "https://fb.me/1Yz1XV030z",
		});
		expect(queuedPayload.context.campaignSummary.body).toContain(
			"Post Meta organico/post",
		);
		expect(queuedPayload.context.campaignSummary.body).toContain(
			"GH Baraka Village",
		);
		expect(queuedPayload.context.campaignSummary.body).toContain("Scoglitti");
		expect(queuedPayload.context.campaignSummary.body).toContain(
			"soggiorni fino al 7 giugno",
		);
		expect(queuedPayload.context.campaignSummary.body).toContain(
			"GH Avalon Sikani",
		);
		expect(queuedPayload.context.campaignSummary).not.toHaveProperty(
			"sourceTypeRaw",
		);
	});

	it("uses per-message CTWA referral copy when top-level attribution is missing body text", async () => {
		const inbound = {
			id: "m-referral",
			direction: "inbound",
			deliveryStatus: "read",
			authorLabel: "Nella",
			body: "Vorrei info per Scoglitti",
			createdAt: "2026-06-03T19:19:00.000Z",
			meta: {
				ctwaReferral: {
					sourceType: "post",
					sourceUrl: "https://fb.me/1Yz1XV030z",
					headline: "GB Viaggi",
					body: "GH Baraka Village 4* Scoglitti soggiorni fino al 7 giugno",
				},
			},
		};
		getConversationByIdMock.mockResolvedValueOnce({
			...conversation,
			attribution: {
				provider: "meta_whatsapp_cloud",
				sourceType: "post",
				sourceUrl: "https://fb.me/1Yz1XV030z",
				headline: "GB Viaggi",
				adBodyPreview: null,
				enrichmentStatus: "unavailable",
				enrichmentError: "source_type_not_ad",
			},
			messages: [inbound],
		});

		const response = await POST(
			request({ inboundMessageId: "m-referral" }),
			routeContext(),
		);

		expect(response.status).toBe(201);
		const queuedPayload = queueOutboxJobMock.mock.calls[0][0].payload;
		expect(queuedPayload.context.campaignSummary).toMatchObject({
			source: "unknown",
			headline: "GB Viaggi",
			sourceUrl: "https://fb.me/1Yz1XV030z",
		});
		expect(queuedPayload.context.campaignSummary.body).toContain(
			"Post Meta organico/post",
		);
		expect(queuedPayload.context.campaignSummary.body).toContain(
			"GH Baraka Village",
		);
		expect(queuedPayload.context.campaignSummary.body).toContain("Scoglitti");
	});

	it("maps duplicate dedupe-key insert failures to an already-queued response", async () => {
		queueOutboxJobMock.mockRejectedValue(
			Object.assign(
				new Error("duplicate key value violates unique constraint"),
				{
					code: "23505",
				},
			),
		);

		const response = await POST(
			request({ inboundMessageId: "msg-inbound-1" }),
			routeContext(),
		);

		expect(response.status).toBe(409);
		await expect(response.json()).resolves.toEqual({
			error: "connector_draft_run_already_queued",
		});
		expect(queueOutboxJobMock).toHaveBeenCalledTimes(1);
		expect(appendOutboundMessageMock).not.toHaveBeenCalled();
		expect(readWorkspaceSecretMock).not.toHaveBeenCalled();
	});

	it("keeps fragmented free-text qualifiers that PRECEDE a later Flow response (BORD GB-Agent context regression)", async () => {
		// Reproduces the real Alessandro/Tropea incident in the shape that the
		// OLD hard-anchor actually starved: the customer typed their current
		// request as several short WhatsApp messages (structure, party size,
		// board type, dates) on separate lines, and ONLY THEN tapped a Flow whose
		// response is the selected inbound. The v0.16.74 hard anchor would scope
		// to just [operator-prompt-before-flow, flow] and drop every earlier
		// free-text qualifier; the soft anchor keeps them because trimming would
		// leave < MIN_VISIBLE_CONTEXT_MESSAGES.
		const flowInbound = {
			id: "msg-flow-inbound",
			direction: "inbound" as const,
			deliveryStatus: "read",
			authorLabel: "Alessandro",
			body: "Sent",
			meta: {
				replyKind: "interactive_flow",
				flowResponseRedacted: { confirm: "Sì, procedi" },
			},
			createdAt: "2026-06-03T12:40:00.000Z",
		};
		const fragmentedConversation = {
			...conversation,
			messages: [
				{
					id: "msg-live-structure",
					direction: "inbound" as const,
					deliveryStatus: "read",
					authorLabel: "Alessandro",
					body: "Struttura Tropea sul mare",
					createdAt: "2026-06-03T12:35:00.000Z",
				},
				{
					id: "msg-live-party",
					direction: "inbound" as const,
					deliveryStatus: "read",
					authorLabel: "Alessandro",
					body: "X 2 persone",
					createdAt: "2026-06-03T12:36:00.000Z",
				},
				{
					id: "msg-live-board",
					direction: "inbound" as const,
					deliveryStatus: "read",
					authorLabel: "Alessandro",
					body: "Pensione completa",
					createdAt: "2026-06-03T12:37:00.000Z",
				},
				{
					id: "msg-live-dates",
					direction: "inbound" as const,
					deliveryStatus: "read",
					authorLabel: "Alessandro",
					body: "Dal 2 al 9 agosto",
					createdAt: "2026-06-03T12:38:00.000Z",
				},
				{
					id: "msg-operator-prompt",
					direction: "outbound" as const,
					deliveryStatus: "sent",
					authorLabel: "Elisa",
					body: "Perfetto, confermi che procediamo con il preventivo?",
					createdAt: "2026-06-03T12:39:00.000Z",
				},
				flowInbound,
			],
		};
		getConversationByIdMock.mockResolvedValue(fragmentedConversation);

		const response = await POST(
			request({ inboundMessageId: "msg-flow-inbound" }),
			routeContext(),
		);

		expect(response.status).toBe(201);
		const queuedPayload = queueOutboxJobMock.mock.calls[0][0].payload;
		const ids = queuedPayload.messages.map(
			(message: { id: string }) => message.id,
		);
		// The qualifier fragments that came BEFORE the Flow must survive. Under the
		// old hard anchor these were dropped (window collapsed to
		// [msg-operator-prompt, msg-flow-inbound]); the soft anchor keeps them.
		expect(ids).toContain("msg-live-structure");
		expect(ids).toContain("msg-live-party");
		expect(ids).toContain("msg-live-board");
		expect(ids).toContain("msg-live-dates");
		expect(ids).toContain("msg-flow-inbound");
		const serialized = JSON.stringify(queuedPayload.messages);
		expect(serialized).toContain("Tropea");
		expect(serialized).toContain("2 persone");
		expect(serialized).toContain("Pensione completa");
		expect(serialized).toContain("2 al 9 agosto");
		expect(appendOutboundMessageMock).not.toHaveBeenCalled();
	});
});
