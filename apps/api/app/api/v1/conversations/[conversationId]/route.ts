import { getConversationById, validateApiKey } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { securePublicApi } from "@repo/security";
import { NextResponse } from "next/server";

const extractBearerToken = (request: Request): string | null => {
	const authHeader = request.headers.get("authorization");
	if (!authHeader?.startsWith("Bearer ")) {
		return null;
	}
	return authHeader.slice(7);
};

interface RouteContext {
	readonly params: Promise<{
		readonly conversationId: string;
	}>;
}

/**
 * GET /api/v1/conversations/[conversationId]
 * Get a single conversation with its messages.
 * Requires a valid API key with 'data_read' scope.
 */
export const GET = async (request: Request, context: RouteContext) => {
	try {
		await securePublicApi(request);
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "API access denied";
		return NextResponse.json({ error: message }, { status: 429 });
	}

	try {
		const token = extractBearerToken(request);
		if (!token) {
			return NextResponse.json(
				{ error: "missing_authorization" },
				{ status: 401 },
			);
		}

		const caller = await validateApiKey(token);
		if (!caller || caller.scope !== "data_read") {
			return NextResponse.json(
				{ error: "invalid_or_insufficient_key" },
				{ status: 403 },
			);
		}

		const { conversationId } = await context.params;
		const conversation = await getConversationById(
			conversationId,
			caller.workspaceId,
		);

		if (!conversation) {
			return NextResponse.json(
				{ error: "conversation_not_found" },
				{ status: 404 },
			);
		}

		return NextResponse.json({ data: conversation });
	} catch (error) {
		captureException(error);
		return NextResponse.json(
			{ error: error instanceof Error ? error.message : "internal_error" },
			{ status: 500 },
		);
	}
};
