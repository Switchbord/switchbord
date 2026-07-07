import { createHash } from "node:crypto";
import {
	getConversationById,
	getGbAgentAccessDecision,
	queueOutboxJob,
} from "@repo/database";
import { CONNECTOR_DRAFT_RUN_JOB_TYPE } from "@repo/domain";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { z } from "zod";
import {
	assertPublicEndpointHost,
	buildPayload,
	GB_AGENT_CONNECTOR_ID,
	getConfiguredGbAgentIntegration,
	isRecord,
	MAX_IDENTIFIER_LENGTH,
	MAX_OPERATOR_INSTRUCTIONS_LENGTH,
	parseJsonBody,
	parseTrustedEndpointUrl,
	resolveInboxAccess,
	validateIdentifier,
} from "@/lib/gb-agent-connector-request";

export const runtime = "nodejs";

const CONNECTOR_DRAFT_RUN_PRIORITY = 50;
const CONNECTOR_DRAFT_RUN_MAX_ATTEMPTS = 3;
const GB_AGENT_DRAFT_MODE = "draft_reply" as const;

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

const isDuplicateQueueError = (error: unknown) => {
	if (!isRecord(error)) return false;
	const code = error.code;
	const message = error.message;
	return (
		code === "23505" ||
		(typeof message === "string" &&
			(message.includes("duplicate key") || message.includes("dedupe")))
	);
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

		const dedupeKey = `connector-draft-run:${createHash("sha256")
			.update(
				JSON.stringify([
					workspaceId,
					normalizedConversationId,
					body.data.inboundMessageId,
					GB_AGENT_CONNECTOR_ID,
					body.data.mode,
				]),
			)
			.digest("hex")}`;
		const job = await queueOutboxJob({
			workspaceId,
			jobType: CONNECTOR_DRAFT_RUN_JOB_TYPE,
			priority: CONNECTOR_DRAFT_RUN_PRIORITY,
			maxAttempts: CONNECTOR_DRAFT_RUN_MAX_ATTEMPTS,
			dedupeKey,
			payload: buildPayload({
				conversation,
				inboundMessage,
				endpointUrl,
				mode: body.data.mode,
				operatorInstructions: body.data.operatorInstructions,
				includeCustomerTravelContext:
					accessDecision.settings?.includeCustomerTravelContext === true,
			}),
		});

		return NextResponse.json(
			{
				ok: true,
				jobId: job.id,
				connectorId: GB_AGENT_CONNECTOR_ID,
				conversationId: normalizedConversationId,
				inboundMessageId: body.data.inboundMessageId,
				mode: body.data.mode,
			},
			{ status: 201 },
		);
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
		if (isDuplicateQueueError(error)) {
			return NextResponse.json(
				{ error: "connector_draft_run_already_queued" },
				{ status: 409 },
			);
		}
		console.error("[gb-agent-draft-run-enqueue] Error:", error);
		captureException(error);
		return NextResponse.json(
			{ error: "gb_agent_connector_enqueue_failed" },
			{ status: 500 },
		);
	}
};
