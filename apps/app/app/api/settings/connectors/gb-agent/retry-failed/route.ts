import { randomUUID } from "node:crypto";
import {
	buildRetryRegenerationDedupeKey,
	getConversationById,
	getGbAgentAccessDecision,
	queueOutboxJob,
	type RegenerateRunResult,
	runGbAgentBulkRetry,
} from "@repo/database";
import { CONNECTOR_DRAFT_RUN_JOB_TYPE } from "@repo/domain";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { z } from "zod";
import {
	assertPublicEndpointHost,
	buildPayload,
	getConfiguredGbAgentIntegration,
	isRecord,
	parseTrustedEndpointUrl,
} from "@/lib/gb-agent-connector-request";
import { requireDeveloperConfigAccess } from "@/lib/settings-auth";

export const runtime = "nodejs";

const CONNECTOR_DRAFT_RUN_PRIORITY = 50;
const CONNECTOR_DRAFT_RUN_MAX_ATTEMPTS = 3;
const GB_AGENT_DRAFT_MODE = "draft_reply" as const;

// Optional body: an operator may cap this run below the adapter's hard ceiling.
const retryBodySchema = z
	.object({
		limit: z.number().int().min(1).max(500).optional(),
	})
	.strict();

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

const errorResponse = (error: unknown) => {
	if (error instanceof Error && error.message === "unauthenticated") {
		return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
	}
	if (error instanceof Error && error.message === "forbidden") {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
	}
	if (
		(error instanceof Error && error.message === "invalid_payload") ||
		error instanceof z.ZodError
	) {
		return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
	}
	console.error("[gb-agent-retry-failed] Error:", error);
	captureException(error);
	return NextResponse.json({ error: "gb_agent_retry_failed" }, { status: 500 });
};

const parseBody = async (request: Request) => {
	try {
		const raw = await request.json();
		return retryBodySchema.parse(raw);
	} catch (error) {
		if (error instanceof z.ZodError) throw error;
		// An empty body is valid — this is a no-argument bulk action.
		return {} as z.infer<typeof retryBodySchema>;
	}
};

export const POST = async (request: Request) => {
	try {
		const { userId, workspaceId } = await requireDeveloperConfigAccess();
		const body = await parseBody(request);

		// Reuse the connector-enabled / allowlist gate the per-conversation
		// draft-run route uses. A workspace with GBCA disabled must not be able
		// to bulk-regenerate.
		const accessDecision = await getGbAgentAccessDecision({
			workspaceId,
			userId,
			mode: GB_AGENT_DRAFT_MODE,
		});
		if (!accessDecision.allowed) {
			return NextResponse.json(
				{ error: "gb_agent_access_denied", reason: accessDecision.reason },
				{ status: 403 },
			);
		}

		// Resolve + validate the connector endpoint ONCE for the whole batch;
		// RED regeneration reuses it for every job.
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

		const includeCustomerTravelContext =
			accessDecision.settings?.includeCustomerTravelContext === true;

		// One retry nonce for the whole batch: it differentiates every retry job's
		// dedupe key from the original failed run's key (avoiding the silent
		// ON CONFLICT DO NOTHING no-op) while staying deterministic within this
		// invocation.
		const retryNonce = `${Date.now()}:${randomUUID()}`;

		const regenerateRun = async (target: {
			readonly runId: string;
			readonly conversationId: string;
			readonly inboundMessageId: string;
		}): Promise<RegenerateRunResult> => {
			const dedupeKey = buildRetryRegenerationDedupeKey({
				workspaceId,
				conversationId: target.conversationId,
				inboundMessageId: target.inboundMessageId,
				retryNonce,
				mode: GB_AGENT_DRAFT_MODE,
			});
			try {
				const conversation = await getConversationById(
					target.conversationId,
					workspaceId,
				);
				if (!conversation) return { enqueued: false, dedupeKey };
				const inboundMessage = conversation.messages.find(
					(message) =>
						message.id === target.inboundMessageId &&
						message.direction === "inbound",
				);
				if (!inboundMessage) return { enqueued: false, dedupeKey };

				await queueOutboxJob({
					workspaceId,
					jobType: CONNECTOR_DRAFT_RUN_JOB_TYPE,
					priority: CONNECTOR_DRAFT_RUN_PRIORITY,
					maxAttempts: CONNECTOR_DRAFT_RUN_MAX_ATTEMPTS,
					dedupeKey,
					payload: buildPayload({
						conversation,
						inboundMessage,
						endpointUrl,
						mode: GB_AGENT_DRAFT_MODE,
						includeCustomerTravelContext,
					}),
				});
				return { enqueued: true, dedupeKey };
			} catch (error) {
				// A dedupe collision here means an identical retry is already queued
				// (e.g. a concurrent retry click) — treat as skipped, not fatal.
				if (isDuplicateQueueError(error)) {
					return { enqueued: false, dedupeKey };
				}
				captureException(error);
				return { enqueued: false, dedupeKey };
			}
		};

		const counts = await runGbAgentBulkRetry({
			workspaceId,
			limit: body.limit,
			regenerateRun,
		});

		return NextResponse.json(counts, { status: 200 });
	} catch (error) {
		return errorResponse(error);
	}
};
