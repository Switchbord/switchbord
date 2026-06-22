import {
	getConversationById,
	getGbAgentAccessDecision,
	readWorkspaceSecret,
} from "@repo/database";
import { GB_AGENT_SECRET_KIND } from "@repo/domain";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { z } from "zod";
import {
	assertPublicEndpointHost,
	buildConnectorDraftRunRequest,
	buildPayload,
	deriveStreamEndpointUrl,
	getConfiguredGbAgentIntegration,
	MAX_IDENTIFIER_LENGTH,
	MAX_OPERATOR_INSTRUCTIONS_LENGTH,
	parseJsonBody,
	resolveInboxAccess,
	validateIdentifier,
} from "@/lib/gb-agent-connector-request";

export const runtime = "nodejs";
// Match long GBCA draft-stream price sweeps. Broad regional recovery can run
// multiple Travio searches + checkout-link generation and exceed 120s before
// the final composer frame; keep the proxy and upstream abort aligned.
export const maxDuration = 240;

const GB_AGENT_DRAFT_MODE = "draft_with_me" as const;
export const UPSTREAM_TIMEOUT_MS = 240_000;

const triggerBodySchema = z
	.object({
		inboundMessageId: z.string().trim().min(1).max(MAX_IDENTIFIER_LENGTH),
		mode: z
			.literal(GB_AGENT_DRAFT_MODE)
			.optional()
			.default(GB_AGENT_DRAFT_MODE),
		operatorInstructions: z
			.string()
			.trim()
			.min(1)
			.max(MAX_OPERATOR_INSTRUCTIONS_LENGTH)
			.optional(),
	})
	.strict();

interface RouteContext {
	readonly params: Promise<{
		readonly conversationId: string;
	}>;
}

// ── Switchbord-safe SSE transform ──────────────────────────────────────────
// Re-shape every upstream frame into ONLY the documented event shapes, dropping
// any field GBCA might add that isn't in the contract. The bearer never enters
// this path (it's only on the outbound Authorization header), but this also
// guards against any accidental leakage of upstream-internal fields.

const isRecord = (value: unknown): value is Record<string, unknown> =>
	Boolean(value && typeof value === "object" && !Array.isArray(value));

const asString = (value: unknown): string | undefined =>
	typeof value === "string" ? value : undefined;

const sanitizeFinalResponse = (value: unknown): unknown => {
	if (!isRecord(value)) return undefined;
	const draft = isRecord(value.draft) ? value.draft : undefined;
	return {
		...(asString(value.version) ? { version: value.version } : {}),
		...(asString(value.connectorId) ? { connectorId: value.connectorId } : {}),
		...(asString(value.runId) ? { runId: value.runId } : {}),
		...(asString(value.status) ? { status: value.status } : {}),
		...(draft && asString(draft.body)
			? {
					draft: {
						body: draft.body,
						...(asString(draft.language) ? { language: draft.language } : {}),
						// These are contractually fixed; re-assert them.
						safeToAutoSend: false,
						requiresHumanApproval: true,
					},
				}
			: {}),
		...(Array.isArray(value.evidence) ? { evidence: value.evidence } : {}),
		...(Array.isArray(value.proposedActions)
			? { proposedActions: value.proposedActions }
			: {}),
		...(asString(value.error) ? { error: value.error } : {}),
		...(value.reviewRecommended === true
			? { reviewRecommended: true }
			: {}),
	};
};

const sanitizeFrame = (frame: unknown): Record<string, unknown> | null => {
	if (!isRecord(frame) || typeof frame.type !== "string") return null;
	switch (frame.type) {
		case "trace": {
			const label = asString(frame.label);
			if (!label) return null;
			return {
				type: "trace",
				label,
				detailType: frame.detailType === "decision" ? "decision" : "event",
				...(frame.status === "ok" || frame.status === "warn"
					? { status: frame.status }
					: {}),
			};
		}
		case "draft_delta": {
			const text = asString(frame.text);
			if (text === undefined) return null;
			return { type: "draft_delta", text };
		}
		case "final": {
			const response = sanitizeFinalResponse(frame.response);
			return {
				type: "final",
				...(asString(frame.status) ? { status: frame.status } : {}),
				...(response ? { response } : {}),
				requiresHumanApproval: true,
				...(asString(frame.handoffReason)
					? { handoffReason: frame.handoffReason }
					: {}),
				...(frame.reviewRecommended === true
					? { reviewRecommended: true }
					: {}),
			};
		}
		case "error": {
			return {
				type: "error",
				message: asString(frame.message) ?? "stream_error",
				recoverable: frame.recoverable === true,
				// Forward GBCA's content-free failure class (error name + HTTP
				// status, never the raw message body) so the operator's Copy-chat
				// export carries a debuggable error code. Bounded defensively.
				...(asString(frame.detail)
					? { detail: (frame.detail as string).slice(0, 200) }
					: {}),
			};
		}
		case "done": {
			return { type: "done" };
		}
		default:
			return null;
	}
};

const buildProxyStream = (
	upstream: ReadableStream<Uint8Array>,
): ReadableStream<Uint8Array> => {
	const reader = upstream.getReader();
	const decoder = new TextDecoder();
	const encoder = new TextEncoder();
	let buffer = "";
	let sawDone = false;

	const emit = (
		controller: ReadableStreamDefaultController<Uint8Array>,
		rawFrame: string,
	): boolean => {
		const dataLine = rawFrame
			.split("\n")
			.map((line) => line.trimStart())
			.find((line) => line.startsWith("data:"));
		if (!dataLine) return false;
		const json = dataLine.slice("data:".length).trim();
		if (!json) return false;
		let parsed: unknown;
		try {
			parsed = JSON.parse(json);
		} catch {
			return false;
		}
		const sanitized = sanitizeFrame(parsed);
		if (!sanitized) return false;
		controller.enqueue(
			encoder.encode(`data: ${JSON.stringify(sanitized)}\n\n`),
		);
		return sanitized.type === "done";
	};

	return new ReadableStream<Uint8Array>({
		async pull(controller) {
			try {
				const chunk = await reader.read();
				if (chunk.done) {
					if (!sawDone) {
						controller.enqueue(
							encoder.encode(`data: ${JSON.stringify({ type: "done" })}\n\n`),
						);
					}
					controller.close();
					return;
				}
				buffer += decoder.decode(chunk.value, { stream: true });
				let separatorIndex = buffer.indexOf("\n\n");
				while (separatorIndex !== -1) {
					const rawFrame = buffer.slice(0, separatorIndex);
					buffer = buffer.slice(separatorIndex + 2);
					if (emit(controller, rawFrame)) {
						sawDone = true;
						controller.close();
						return;
					}
					separatorIndex = buffer.indexOf("\n\n");
				}
			} catch (error) {
				captureException(error);
				controller.enqueue(
					encoder.encode(
						`data: ${JSON.stringify({
							type: "error",
							message: "stream_interrupted",
							recoverable: false,
						})}\n\n`,
					),
				);
				controller.close();
			}
		},
		cancel() {
			void reader.cancel();
		},
	});
};

export const POST = async (request: Request, context: RouteContext) => {
	try {
		const { userId, workspaceId } = await resolveInboxAccess(request);
		const { conversationId } = await context.params;
		const normalizedConversationId = validateIdentifier(
			conversationId,
			"conversation_id",
		);
		const body = triggerBodySchema.safeParse(await parseJsonBody(request));
		if (!body.success) {
			return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
		}

		// Flag gate: when mode_draft_with_me_enabled is false the access decision
		// returns allowed:false, so 403 is the natural OFF-by-default gate.
		const accessDecision = await getGbAgentAccessDecision({
			workspaceId,
			userId,
			mode: body.data.mode,
		});
		if (!accessDecision.allowed) {
			return NextResponse.json(
				{ error: "gb_agent_access_denied", reason: accessDecision.reason },
				{ status: 403 },
			);
		}

		const integration = await getConfiguredGbAgentIntegration(workspaceId);
		if (!integration) {
			return NextResponse.json(
				{ error: "gb_agent_connector_not_configured" },
				{ status: 409 },
			);
		}

		// Derive /api/agent/draft-stream from the configured draft-run URL,
		// re-validating through the SAME trusted parser (no host widening).
		const streamEndpointUrl = deriveStreamEndpointUrl(integration.endpointUrl);
		if (!streamEndpointUrl) {
			return NextResponse.json(
				{ error: "gb_agent_connector_endpoint_unsafe" },
				{ status: 409 },
			);
		}

		try {
			await assertPublicEndpointHost(streamEndpointUrl);
		} catch {
			return NextResponse.json(
				{ error: "gb_agent_connector_endpoint_unsafe" },
				{ status: 409 },
			);
		}

		const conversation = await getConversationById(
			normalizedConversationId,
			workspaceId,
		);
		if (!conversation) {
			return NextResponse.json(
				{ error: "conversation_not_found" },
				{ status: 404 },
			);
		}

		const inboundMessage = conversation.messages.find(
			(message) =>
				message.id === body.data.inboundMessageId &&
				message.direction === "inbound",
		);
		if (!inboundMessage) {
			return NextResponse.json(
				{ error: "inbound_message_not_found" },
				{ status: 404 },
			);
		}

		// Read the Vault bearer JUST-IN-TIME, server-side. Never reaches client.
		const token = await readWorkspaceSecret({
			workspaceId,
			kind: GB_AGENT_SECRET_KIND,
			allowMissing: true,
		});
		if (!token) {
			return NextResponse.json(
				{ error: "gb_agent_connector_token_missing" },
				{ status: 502 },
			);
		}

		const payload = buildPayload({
			conversation,
			inboundMessage,
			endpointUrl: streamEndpointUrl,
			mode: body.data.mode,
			operatorInstructions: body.data.operatorInstructions,
		});
		const connectorRequest = buildConnectorDraftRunRequest(payload, {
			workspaceId,
			// Draft-with-me runs the full playground-style agent (search + quote)
			// instead of GBCA's heuristic pre-gates, which were prematurely handing
			// complete quote requests off to an operator. Safety gates still apply.
			fullAgentMode: true,
		});

		const upstreamController = new AbortController();
		const timeout = setTimeout(
			() => upstreamController.abort(),
			UPSTREAM_TIMEOUT_MS,
		);

		let upstream: Response;
		try {
			upstream = (await fetch(streamEndpointUrl.toString(), {
				method: "POST",
				redirect: "error",
				signal: upstreamController.signal,
				headers: {
					Authorization: `Bearer ${token}`,
					"Content-Type": "application/json",
					Accept: "text/event-stream",
				},
				body: JSON.stringify(connectorRequest),
			})) as Response;
		} catch (error) {
			clearTimeout(timeout);
			captureException(error);
			return NextResponse.json(
				{ error: "gb_agent_connector_stream_failed" },
				{ status: 502 },
			);
		}

		if (!upstream.ok || !upstream.body) {
			clearTimeout(timeout);
			return NextResponse.json(
				{ error: "gb_agent_connector_stream_failed" },
				{ status: 502 },
			);
		}

		const proxyStream = buildProxyStream(upstream.body);
		// Clear the timeout when the stream is fully consumed/cancelled.
		const reader = proxyStream.getReader();
		const safeStream = new ReadableStream<Uint8Array>({
			async pull(controller) {
				const chunk = await reader.read();
				if (chunk.done) {
					clearTimeout(timeout);
					controller.close();
					return;
				}
				controller.enqueue(chunk.value);
			},
			cancel() {
				clearTimeout(timeout);
				upstreamController.abort();
				void reader.cancel();
			},
		});

		return new Response(safeStream, {
			status: 200,
			headers: {
				"Content-Type": "text/event-stream; charset=utf-8",
				"Cache-Control": "no-cache, no-transform",
				Connection: "keep-alive",
			},
		});
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		if (error instanceof Error && error.message === "invalid_json") {
			return NextResponse.json({ error: "invalid_json" }, { status: 400 });
		}
		if (error instanceof Error && error.message === "invalid_conversation_id") {
			return NextResponse.json(
				{ error: "invalid_conversation_id" },
				{ status: 400 },
			);
		}
		console.error("[gb-agent-draft-stream-proxy] Error:", error);
		captureException(error);
		return NextResponse.json(
			{ error: "gb_agent_connector_stream_failed" },
			{ status: 500 },
		);
	}
};
