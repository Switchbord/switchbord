import { auth } from "@repo/auth/server";
import {
	createAdminClient,
	enrichCtwaAttributionInSupabase,
	findCtwaAttributionForConversation,
	queueCtwaAttributionEnrichmentJob,
} from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

interface RouteContext {
	readonly params: Promise<{
		readonly conversationId: string;
	}>;
}

const resolveInboxAccess = async () => {
	const authState = await auth();
	if (!authState.userId) {
		throw new Error("unauthenticated");
	}
	const access = await resolveOperatorWorkspaceAccessForRequest({
		userId: authState.userId,
		email: authState.user?.email,
		emailConfirmed: Boolean(authState.user?.email_confirmed_at),
	});
	if (access.status !== "active" || !access.workspace) {
		throw new Error("forbidden");
	}
	return { userId: authState.userId, workspaceId: access.workspace.id };
};

const validateId = (id: string) => {
	const normalized = id.trim();
	if (!normalized || normalized.length > 128) {
		throw new Error("invalid_id");
	}
	return normalized;
};

const handleRouteError = (error: unknown, fallback: string) => {
	if (error instanceof Error && error.message === "unauthenticated") {
		return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
	}
	if (error instanceof Error && error.message === "forbidden") {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
	}
	if (error instanceof Error && error.message === "invalid_id") {
		return NextResponse.json({ error: "invalid_id" }, { status: 400 });
	}
	console.error(`[ctwa-attribution-${fallback}] Error:`, error);
	captureException(error);
	return NextResponse.json({ error: fallback }, { status: 500 });
};

/**
 * POST /api/conversations/[conversationId]/attribution/refresh
 *
 * Operator-triggered refresh of the Meta Ads enrichment for a CTWA-attributed
 * conversation. Tries an inline Graph enrichment so the operator gets fresh
 * data right away; falls back to queuing an outbox job if the inline call
 * fails (which the worker can retry).
 *
 * Tenant isolation: looks up the attribution row scoped to the caller's
 * workspace via `findCtwaAttributionForConversation`, so a foreign
 * conversationId either returns 404 or quietly does nothing.
 */
export const POST = async (_request: Request, context: RouteContext) => {
	try {
		const { workspaceId } = await resolveInboxAccess();
		const { conversationId } = await context.params;
		const normalizedConversationId = validateId(conversationId);
		const admin = createAdminClient();
		const attribution = await findCtwaAttributionForConversation(admin, {
			workspaceId,
			conversationId: normalizedConversationId,
		});
		if (!attribution) {
			return NextResponse.json(
				{ error: "no_ctwa_attribution" },
				{ status: 404 },
			);
		}
		try {
			const result = await enrichCtwaAttributionInSupabase(admin, {
				attributionId: attribution.id,
				workspaceId,
			});
			return NextResponse.json({
				attributionId: attribution.id,
				enrichmentStatus: result.enrichmentStatus,
				summary: result.summary,
			});
		} catch (inlineError) {
			console.warn(
				`[ctwa-attribution-refresh] inline enrichment failed, falling back to queued job: ${
					inlineError instanceof Error
						? inlineError.message
						: String(inlineError)
				}`,
			);
			await queueCtwaAttributionEnrichmentJob(admin, {
				workspaceId,
				attributionId: attribution.id,
				conversationId: normalizedConversationId,
				sourceId: attribution.sourceId,
				reason: "operator-refresh",
			});
			return NextResponse.json(
				{
					attributionId: attribution.id,
					enrichmentStatus: "pending",
					summary: "queued enrichment retry",
				},
				{ status: 202 },
			);
		}
	} catch (error) {
		return handleRouteError(error, "refresh_failed");
	}
};
