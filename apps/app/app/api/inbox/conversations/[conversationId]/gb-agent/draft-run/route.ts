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
	getConfiguredGbAgentIntegration,
	MAX_IDENTIFIER_LENGTH,
	MAX_OPERATOR_INSTRUCTIONS_LENGTH,
	parseJsonBody,
	parseTrustedEndpointUrl,
	resolveInboxAccess,
	validateIdentifier,
} from "@/lib/gb-agent-connector-request";

export const runtime = "nodejs";
// The deterministic one-shot draft-run can run the same regional price sweeps as
// the stream, so we keep the same upper bound rather than the default 60s.
export const maxDuration = 240;

const GB_AGENT_DRAFT_MODE = "draft_with_me" as const;
export const UPSTREAM_TIMEOUT_MS = 240_000;

// ─────────────────────────────────────────────────────────────────────────────
// BORD-740 (belt-and-suspenders): deterministic, NON-STREAM draft fallback.
//
// The streaming "draft with me" proxy (../draft-stream) is the happy path. When
// the upstream stream emits a terminal `error` frame or a `final` with no usable
// draft body, the client hook (use-gb-agent-draft-stream) retries the stream
// once and then falls back to THIS route. We call GBCA's deterministic
// POST /api/agent/draft-run (one-shot JSON, NOT a stream), validate/sanitize the
// connector_draft_run_response_v1 envelope, and return ONLY a Switchbord-safe
// shape so a draft can always land in the composer.
//
// Same hardening as the stream proxy: Vault bearer read JIT server-side, SSRF /
// endpoint allow-listing, contractually-fixed safeToAutoSend:false /
// requiresHumanApproval:true. No auto-send is ever implied here — the client
// stages the body in the composer only.
// ─────────────────────────────────────────────────────────────────────────────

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

const isRecord = (value: unknown): value is Record<string, unknown> =>
	Boolean(value && typeof value === "object" && !Array.isArray(value));

const asString = (value: unknown): string | undefined =>
	typeof value === "string" ? value : undefined;

// Re-shape the upstream connector_draft_run_response_v1 into the SAME minimal,
// Switchbord-safe shape the stream proxy emits on a `final` frame, dropping any
// extra upstream fields and re-asserting the contractually-fixed flags.
const sanitizeResponse = (value: unknown) => {
	if (!isRecord(value)) return null;
	const status = asString(value.status);
	const draft = isRecord(value.draft) ? value.draft : undefined;
	const body = draft ? asString(draft.body) : undefined;
	return {
		...(status ? { status } : {}),
		...(body && body.trim()
			? {
					draft: {
						body,
						...(asString(draft?.language) ? { language: draft?.language } : {}),
						safeToAutoSend: false,
						requiresHumanApproval: true,
					},
				}
			: {}),
		...(asString(value.handoffReason)
			? { handoffReason: value.handoffReason }
			: {}),
		...(asString(value.error) ? { error: value.error } : {}),
		requiresHumanApproval: true,
	} satisfies Record<string, unknown>;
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

		// The configured endpoint already IS the deterministic /api/agent/draft-run
		// URL; validate it through the same trusted parser (no host widening).
		const endpointUrl = parseTrustedEndpointUrl(integration.endpointUrl);
		if (!endpointUrl) {
			return NextResponse.json(
				{ error: "gb_agent_connector_endpoint_unsafe" },
				{ status: 409 },
			);
		}

		try {
			await assertPublicEndpointHost(endpointUrl);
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
			endpointUrl,
			mode: body.data.mode,
			operatorInstructions: body.data.operatorInstructions,
		});
		const connectorRequest = {
			...buildConnectorDraftRunRequest(payload, {
				workspaceId,
			}),
			// Signal GBCA's one-shot draft-run to run the SAME playground-style
			// generation as the SSE stream (drained to a single envelope) rather than
			// the deterministic ack/checkout path. actionId is a free string in the
			// connector_draft_run_request_v1 schema, so this is schema-legal.
			actionId: "draft.generate",
		};

		const upstreamController = new AbortController();
		const timeout = setTimeout(
			() => upstreamController.abort(),
			UPSTREAM_TIMEOUT_MS,
		);

		let upstream: Response;
		try {
			upstream = (await fetch(endpointUrl.toString(), {
				method: "POST",
				redirect: "error",
				signal: upstreamController.signal,
				headers: {
					Authorization: `Bearer ${token}`,
					"Content-Type": "application/json",
					Accept: "application/json",
				},
				body: JSON.stringify(connectorRequest),
			})) as Response;
		} catch (error) {
			clearTimeout(timeout);
			captureException(error);
			return NextResponse.json(
				{ error: "gb_agent_connector_draft_run_failed" },
				{ status: 502 },
			);
		}
		clearTimeout(timeout);

		if (!upstream.ok) {
			return NextResponse.json(
				{ error: "gb_agent_connector_draft_run_failed" },
				{ status: 502 },
			);
		}

		const upstreamJson = (await upstream.json().catch(() => null)) as unknown;
		const sanitized = sanitizeResponse(upstreamJson);
		if (!sanitized) {
			return NextResponse.json(
				{ error: "gb_agent_connector_draft_run_failed" },
				{ status: 502 },
			);
		}

		return NextResponse.json(sanitized, { status: 200 });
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
		console.error("[gb-agent-draft-run-proxy] Error:", error);
		captureException(error);
		return NextResponse.json(
			{ error: "gb_agent_connector_draft_run_failed" },
			{ status: 500 },
		);
	}
};
