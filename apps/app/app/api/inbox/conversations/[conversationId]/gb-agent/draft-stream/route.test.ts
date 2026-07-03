import { beforeEach, describe, expect, it, vi } from "vitest";

const dnsLookupMock = vi.hoisted(() => vi.fn());
const authMock = vi.hoisted(() => vi.fn());
const resolveAccessMock = vi.hoisted(() => vi.fn());
const getSettingsOverviewMock = vi.hoisted(() => vi.fn());
const getGbAgentAccessDecisionMock = vi.hoisted(() => vi.fn());
const getConversationByIdMock = vi.hoisted(() => vi.fn());
const readWorkspaceSecretMock = vi.hoisted(() => vi.fn());
const queueOutboxJobMock = vi.hoisted(() => vi.fn());
const upstreamFetchMock = vi.hoisted(() => vi.fn());

vi.mock("node:dns/promises", () => ({
	default: { lookup: dnsLookupMock },
	lookup: dnsLookupMock,
}));

vi.mock("@repo/auth/server", () => ({ auth: authMock }));

vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest: resolveAccessMock,
}));

vi.mock("@repo/database", () => ({
	getConversationById: getConversationByIdMock,
	getGbAgentAccessDecision: getGbAgentAccessDecisionMock,
	getSettingsOverview: getSettingsOverviewMock,
	readWorkspaceSecret: readWorkspaceSecretMock,
	queueOutboxJob: queueOutboxJobMock,
}));

import { maxDuration, POST, UPSTREAM_TIMEOUT_MS } from "./route";

const configuredOverview = {
	developer: {
		integrations: [
			{
				id: "gb-customer-agent",
				status: "configured",
				enabled: true,
				endpointUrl: "https://gb-agent.example.com/api/agent/draft-run",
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
	createdAt: "2026-05-19T07:00:00.000Z",
	phoneE164: "+155****4567",
};

const conversation = {
	id: "conv-1",
	channel: { id: "channel-1", provider: "meta_whatsapp_cloud" },
	contact: {
		id: "contact-1",
		name: "Maria Rossi",
		// Production contacts expose raw snake_case phone/email columns. The proxy
		// must redact phone, while approved GBCA/Switchbord contexts may pass raw
		// contact email unless an opt-out flag is present.
		phone_e164: "+393****4635",
		email: "maria.rossi@example.com",
		locale: "it",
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
	messages: [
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
			createdAt: "2026-05-19T07:00:00.000Z",
		},
	],
};

const activeAccess = { status: "active", workspace: { id: "ws-1" } };

const routeContext = (conversationId = "conv-1") => ({
	params: Promise.resolve({ conversationId }),
});

const request = (body: unknown, pathConversationId = "conv-1") =>
	new Request(
		`http://localhost/api/inbox/conversations/${pathConversationId}/gb-agent/draft-stream`,
		{
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		},
	);

const frame = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;

const sseUpstream = (chunks: readonly string[]) => {
	const encoder = new TextEncoder();
	let i = 0;
	const body = new ReadableStream<Uint8Array>({
		pull(controller) {
			if (i < chunks.length) {
				controller.enqueue(encoder.encode(chunks[i]));
				i += 1;
			} else {
				controller.close();
			}
		},
	});
	return { ok: true, status: 200, body };
};

const readResponseText = async (response: Response): Promise<string> => {
	const reader = response.body?.getReader();
	if (!reader) return "";
	const decoder = new TextDecoder();
	let out = "";
	while (true) {
		const chunk = await reader.read();
		if (chunk.done) break;
		out += decoder.decode(chunk.value, { stream: true });
	}
	return out;
};

describe("POST /api/inbox/conversations/[conversationId]/gb-agent/draft-stream", () => {
	it("allows enough serverless duration to proxy long GBCA price-sweep streams", () => {
		expect(maxDuration).toBeGreaterThanOrEqual(240);
		expect(UPSTREAM_TIMEOUT_MS).toBeGreaterThanOrEqual(240_000);
	});

	beforeEach(() => {
		dnsLookupMock.mockReset();
		dnsLookupMock.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
		authMock.mockReset();
		resolveAccessMock.mockReset();
		getSettingsOverviewMock.mockReset();
		getGbAgentAccessDecisionMock.mockReset();
		getConversationByIdMock.mockReset();
		readWorkspaceSecretMock.mockReset();
		queueOutboxJobMock.mockReset();
		upstreamFetchMock.mockReset();
		vi.unstubAllGlobals();
		vi.stubGlobal("fetch", upstreamFetchMock);

		authMock.mockResolvedValue({
			userId: "user-1",
			user: {
				email: "op@example.com",
				email_confirmed_at: "now",
				user_metadata: {},
			},
		});
		resolveAccessMock.mockResolvedValue(activeAccess);
		getSettingsOverviewMock.mockResolvedValue(configuredOverview);
		getGbAgentAccessDecisionMock.mockResolvedValue({
			allowed: true,
			reason: null,
			mode: "draft_with_me",
		});
		getConversationByIdMock.mockResolvedValue(conversation);
		readWorkspaceSecretMock.mockResolvedValue("super-secret-bearer");
	});

	it("returns 403 when draft_with_me access is denied (flag off)", async () => {
		getGbAgentAccessDecisionMock.mockResolvedValueOnce({
			allowed: false,
			reason: "mode_disabled",
			mode: "draft_with_me",
		});

		const response = await POST(
			request({ inboundMessageId: "msg-inbound-1" }),
			routeContext(),
		);

		expect(response.status).toBe(403);
		await expect(response.json()).resolves.toEqual({
			error: "gb_agent_access_denied",
			reason: "mode_disabled",
		});
		expect(getGbAgentAccessDecisionMock).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			userId: "user-1",
			mode: "draft_with_me",
		});
		expect(readWorkspaceSecretMock).not.toHaveBeenCalled();
		expect(upstreamFetchMock).not.toHaveBeenCalled();
	});

	it("returns 409 when the connector is not configured", async () => {
		getSettingsOverviewMock.mockResolvedValueOnce({
			developer: { integrations: [] },
		});

		const response = await POST(
			request({ inboundMessageId: "msg-inbound-1" }),
			routeContext(),
		);

		expect(response.status).toBe(409);
		await expect(response.json()).resolves.toEqual({
			error: "gb_agent_connector_not_configured",
		});
		expect(readWorkspaceSecretMock).not.toHaveBeenCalled();
		expect(upstreamFetchMock).not.toHaveBeenCalled();
	});

	it("returns 409 when the configured endpoint host resolves private", async () => {
		dnsLookupMock.mockResolvedValueOnce([{ address: "10.0.0.5", family: 4 }]);

		const response = await POST(
			request({ inboundMessageId: "msg-inbound-1" }),
			routeContext(),
		);

		expect(response.status).toBe(409);
		await expect(response.json()).resolves.toEqual({
			error: "gb_agent_connector_endpoint_unsafe",
		});
		expect(upstreamFetchMock).not.toHaveBeenCalled();
	});

	it("proxies the GBCA stream frames and keeps the bearer server-side", async () => {
		upstreamFetchMock.mockResolvedValueOnce(
			sseUpstream([
				frame({
					type: "trace",
					label: "Reading thread",
					detailType: "event",
					// Extra non-schema fields must be stripped on proxy.
					rawSecret: "do-not-leak",
				}),
				frame({
					type: "reasoning",
					text: "Ragionamento: Non posso generare direttamente un link...",
				}),
				frame({ type: "draft_delta", text: "Ciao", extra: "x" }),
				frame({
					type: "final",
					status: "draft_created",
					requiresHumanApproval: true,
					response: {
						version: "connector:draft-run-response:v1",
						connectorId: "gb-customer-agent",
						runId: "run-1",
						status: "draft_created",
						draft: {
							body: "Ciao!",
							safeToAutoSend: false,
							requiresHumanApproval: true,
						},
						evidence: [{ type: "message", id: "msg-1" }],
					},
				}),
				frame({ type: "done" }),
			]),
		);

		const response = await POST(
			request({ inboundMessageId: "msg-inbound-1" }),
			routeContext(),
		);

		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toContain("text/event-stream");

		const text = await readResponseText(response);
		// Frames are forwarded.
		expect(text).toContain('"type":"trace"');
		expect(text).toContain('"type":"draft_delta"');
		expect(text).toContain('"type":"final"');
		expect(text).toContain('"type":"done"');
		expect(text).toContain("Ciao!");
		// Non-schema fields are stripped.
		expect(text).not.toContain("rawSecret");
		expect(text).not.toContain("do-not-leak");
		expect(text).not.toContain('"type":"reasoning"');
		expect(text).not.toContain("Ragionamento");
		expect(text).not.toContain("Non posso generare");
		// Bearer NEVER appears in client-visible output.
		expect(text).not.toContain("super-secret-bearer");

		// The bearer is read just-in-time and sent upstream in the Authorization
		// header against the validated host.
		expect(readWorkspaceSecretMock).toHaveBeenCalledWith(
			expect.objectContaining({
				workspaceId: "ws-1",
				kind: "gb-agent-tool-surface-token",
			}),
		);
		const [calledUrl, init] = upstreamFetchMock.mock.calls[0];
		expect(String(calledUrl)).toContain("/api/agent/draft-stream");
		const headers = new Headers((init as RequestInit).headers as HeadersInit);
		expect(headers.get("authorization")).toBe("Bearer super-secret-bearer");
		const upstreamBody = JSON.parse(String((init as RequestInit).body));
		// The stream proxy must send GBCA's strict connector request shape, NOT the
		// internal outbox job payload shape used by the queued worker path.
		expect(upstreamBody).toMatchObject({
			version: "connector_draft_run_request_v1",
			connectorId: "gb-customer-agent",
			actionId: "draft.generate",
			workspaceId: "ws-1",
			conversation: { id: "conv-1", channel: { provider: "whatsapp" } },
			contact: {
				id: "contact-1",
				displayName: "Maria Rossi",
				phoneE164Redacted: "+39******635",
				email: "maria.rossi@example.com",
				emailSource: "contact_profile",
				locale: "it",
			},
		});
		expect(upstreamBody.runId).toMatch(
			/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
		);
		// This fixture has only two visible messages up to the inbound, so the
		// full window IS [msg-outbound-1, msg-inbound-1]; the soft anchor cannot
		// trim below what already exists.
		expect(
			upstreamBody.messages.map((message: { id: string }) => message.id),
		).toEqual(["msg-outbound-1", "msg-inbound-1"]);
		const inboundContext =
			upstreamBody.messages[upstreamBody.messages.length - 1];
		expect(inboundContext.body).toContain("Flow Response:");
		expect(inboundContext.body).toContain("Risposta: Settembre");
		expect(inboundContext.body).toContain("Risposta: 2 adulti");
		expect(inboundContext.body).toContain("Risposta: Puglia");
		expect(upstreamBody.context.campaignSummary).toMatchObject({
			source: "ad",
			campaignName: "Estate Calabria",
			adName: "Porto Rhoca family ad",
			headline: "Vacanze in Calabria per famiglie",
			body: "Porto Rhoca a giugno. Scrivi a ads@example.com o +39 333 123 4635",
		});
		expect(upstreamBody).not.toHaveProperty("endpointUrl");
		expect(upstreamBody).not.toHaveProperty("expectedEndpointHost");
		expect(upstreamBody).not.toHaveProperty("connectorRunId");
		expect(JSON.stringify(upstreamBody)).not.toContain("+393331234635");
		expect(upstreamBody.contact.email).toBe("maria.rossi@example.com");
		expect(JSON.stringify(upstreamBody)).not.toContain("cliente@example.com");
		expect(JSON.stringify(upstreamBody)).toContain("ads@example.com");
		expect(JSON.stringify(upstreamBody)).not.toContain("access_token");
		expect(JSON.stringify(upstreamBody)).not.toContain("secret#frag");
		expect(JSON.stringify(upstreamBody)).toContain("+39 333 123 4635");
		expect(JSON.stringify(upstreamBody)).not.toContain(
			"FUTURE MESSAGE SHOULD NOT BE SENT",
		);
		expect(JSON.stringify(upstreamBody)).not.toContain("flow_token");
		expect(JSON.stringify(upstreamBody)).not.toContain("should-not-leak");
		expect(JSON.stringify(upstreamBody)).not.toContain("NOTA INTERNA");
		expect(JSON.stringify(upstreamBody)).not.toContain("margine");
		// Draft-with-me opts into GBCA's full playground-style agent (skips the
		// heuristic pre-gates that prematurely handed off complete quote requests).
		expect(upstreamBody.context.fullAgentMode).toBe(true);
	});

	it("forwards the content-free error `detail` on an error frame but strips extras", async () => {
		upstreamFetchMock.mockResolvedValueOnce(
			sseUpstream([
				frame({
					type: "error",
					message: "draft-stream run failed",
					recoverable: true,
					// GBCA's safe failure class — must pass through…
					detail: "AI_APICallError status=429 cause=RateLimitError",
					// …while any extra/raw field is dropped by the sanitizer.
					rawStack: "Error: customer@example.com leaked secret",
				}),
				frame({ type: "done" }),
			]),
		);

		const response = await POST(
			request({ inboundMessageId: "msg-inbound-1" }),
			routeContext(),
		);

		expect(response.status).toBe(200);
		const text = await readResponseText(response);
		expect(text).toContain('"type":"error"');
		expect(text).toContain('"message":"draft-stream run failed"');
		expect(text).toContain('"recoverable":true');
		// The safe detail is forwarded for on-the-fly debugging…
		expect(text).toContain("AI_APICallError status=429 cause=RateLimitError");
		// …but the unknown raw field (and the email it carried) is stripped.
		expect(text).not.toContain("rawStack");
		expect(text).not.toContain("customer@example.com");
	});

	it("omits known contact email from streamed connector context when the contact opted out", async () => {
		getConversationByIdMock.mockResolvedValueOnce({
			...conversation,
			contact: {
				...conversation.contact,
				consentState: "opted_out",
			},
		});
		upstreamFetchMock.mockResolvedValueOnce(
			sseUpstream([frame({ type: "done" })]),
		);

		const response = await POST(
			request({ inboundMessageId: "msg-inbound-1" }),
			routeContext(),
		);

		expect(response.status).toBe(200);
		const [, init] = upstreamFetchMock.mock.calls[0];
		const upstreamBody = JSON.parse(String((init as RequestInit).body));
		expect(upstreamBody.contact).toMatchObject({
			id: "contact-1",
			emailOptOut: true,
		});
		expect(upstreamBody.contact).not.toHaveProperty("email");
		expect(JSON.stringify(upstreamBody)).not.toContain(
			"maria.rossi@example.com",
		);
	});

	it("streams message-history email and prior quote context for latest email-only inbound", async () => {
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
		upstreamFetchMock.mockResolvedValueOnce(
			sseUpstream([frame({ type: "done" })]),
		);

		const response = await POST(
			request({ inboundMessageId: "m-email" }),
			routeContext(),
		);

		expect(response.status).toBe(200);
		const [, init] = upstreamFetchMock.mock.calls[0];
		const upstreamBody = JSON.parse(String((init as RequestInit).body));
		expect(upstreamBody.contact).toMatchObject({
			id: "contact-1",
			email: "giovanna.facchino@libero.it",
			emailSource: "message_history",
		});
		expect(
			upstreamBody.messages.map((message: { id: string }) => message.id),
		).toEqual([
			"m-flow-prompt",
			"m-quote-slots",
			"m-name",
			"m-product",
			"m-operator-email-request",
			"m-email",
		]);
		const serializedMessages = JSON.stringify(upstreamBody.messages);
		expect(serializedMessages).toContain("Nicotera beach village");
		expect(serializedMessages).toContain("18-25 luglio");
		expect(serializedMessages).toContain("2 adulti");
		expect(serializedMessages).toContain("4 e 9 anni");
		expect(serializedMessages).toContain("All inclusive");
		expect(serializedMessages).toContain("Mi scrivi la tua mail");
		expect(serializedMessages).toContain("giovanna.facchino@libero.it");
		expect(serializedMessages).not.toContain("[redacted-email]");
		expect(JSON.stringify(upstreamBody)).not.toContain("future@example.com");
		expect(JSON.stringify(upstreamBody)).not.toContain(
			"FUTURE MESSAGE SHOULD NOT BE SENT",
		);
		expect(upstreamBody.context.activeInquiry).toMatchObject({
			version: "switchbord_active_inquiry_v1",
			latestInboundMessageId: "m-email",
			startedAtMessageId: "m-flow-prompt",
		});
		expect(
			upstreamBody.context.activeInquiry.messages.map(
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
		expect(upstreamBody.context.activeInquiry.transcriptText).toContain(
			"Nicotera beach village",
		);
		expect(upstreamBody.context.activeInquiry.transcriptText).toContain(
			"giovanna.facchino@libero.it",
		);
		expect(upstreamBody.context.activeInquiry.transcriptText).not.toContain(
			"[redacted-email]",
		);
	});

	it("streams organic Meta post source cards inside strict campaignSummary fields", async () => {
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
		upstreamFetchMock.mockResolvedValueOnce(
			sseUpstream([frame({ type: "done" })]),
		);

		const response = await POST(
			request({ inboundMessageId: "m-scoglitti" }),
			routeContext(),
		);

		expect(response.status).toBe(200);
		const [, init] = upstreamFetchMock.mock.calls[0];
		const upstreamBody = JSON.parse(String((init as RequestInit).body));
		expect(upstreamBody.context.campaignSummary).toMatchObject({
			source: "unknown",
			headline: "GB Viaggi",
			sourceUrl: "https://fb.me/1Yz1XV030z",
		});
		expect(upstreamBody.context.campaignSummary.body).toContain(
			"Post Meta organico/post",
		);
		expect(upstreamBody.context.campaignSummary.body).toContain(
			"GH Baraka Village",
		);
		expect(upstreamBody.context.campaignSummary.body).toContain("Scoglitti");
		expect(upstreamBody.context.campaignSummary.body).toContain(
			"soggiorni fino al 7 giugno",
		);
		expect(upstreamBody.context.campaignSummary.body).toContain(
			"GH Avalon Sikani",
		);
		expect(upstreamBody.context.campaignSummary).not.toHaveProperty(
			"sourceTypeRaw",
		);
	});

	it("returns 502 when the GBCA stream token is missing", async () => {
		readWorkspaceSecretMock.mockResolvedValueOnce(undefined);

		const response = await POST(
			request({ inboundMessageId: "msg-inbound-1" }),
			routeContext(),
		);

		expect(response.status).toBe(502);
		expect(upstreamFetchMock).not.toHaveBeenCalled();
	});

	it("returns 401 for unauthenticated operators", async () => {
		authMock.mockResolvedValueOnce({ userId: null, user: null });

		const response = await POST(
			request({ inboundMessageId: "msg-inbound-1" }),
			routeContext(),
		);

		expect(response.status).toBe(401);
		expect(getGbAgentAccessDecisionMock).not.toHaveBeenCalled();
		expect(upstreamFetchMock).not.toHaveBeenCalled();
	});
});
