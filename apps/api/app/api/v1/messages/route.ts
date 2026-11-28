import {
	appendOutboundMessage,
	listConversationMessagesByOffset,
	validateApiKey,
} from "@repo/database";
import { captureException } from "@repo/observability/error";
import { secureApiWithWorkspaceLimit, securePublicApi } from "@repo/security";
import { NextResponse } from "next/server";
import { z } from "zod";

const extractBearerToken = (request: Request): string | null => {
	const authHeader = request.headers.get("authorization");
	if (!authHeader?.startsWith("Bearer ")) {
		return null;
	}
	return authHeader.slice(7);
};

const sendMessageSchema = z.object({
	conversationId: z.string().min(1),
	text: z.string().min(1).optional(),
	templateName: z.string().optional(),
	sendMode: z
		.enum(["freeform", "template", "interactive", "media"])
		.default("freeform"),
	mediaUrl: z.string().url().optional(),
	mediaType: z.enum(["image", "video", "document", "audio"]).optional(),
	mediaCaption: z.string().trim().max(1024).optional(),
	mediaFilename: z.string().trim().max(256).optional(),
});

/**
 * GET /api/v1/messages?conversationId=<id>&limit=N&offset=N
 * List messages for a conversation.
 * Requires a valid API key with 'data_read' scope.
 */
export const GET = async (request: Request) => {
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

		const url = new URL(request.url);
		const conversationId = url.searchParams.get("conversationId");
		if (!conversationId) {
			return NextResponse.json(
				{ error: "conversationId_required" },
				{ status: 400 },
			);
		}

		const limit = Math.min(
			Math.max(
				Number.parseInt(url.searchParams.get("limit") ?? "50", 10) || 50,
				1,
			),
			200,
		);
		const offset = Math.max(
			Number.parseInt(url.searchParams.get("offset") ?? "0", 10) || 0,
			0,
		);

		// One range read plus a head count, oldest first. This used to hydrate
		// the whole conversation and slice it here; that read stopped at
		// PostgREST max_rows (1000), so `total` was capped and later messages
		// were unreachable.
		const page = await listConversationMessagesByOffset(
			conversationId,
			caller.workspaceId,
			{ limit, offset },
		);
		if (!page) {
			return NextResponse.json(
				{ error: "conversation_not_found" },
				{ status: 404 },
			);
		}

		return NextResponse.json({
			data: page.messages,
			pagination: {
				limit,
				offset,
				total: page.total,
			},
		});
	} catch (error) {
		captureException(error);
		return NextResponse.json(
			{ error: error instanceof Error ? error.message : "internal_error" },
			{ status: 500 },
		);
	}
};

/**
 * POST /api/v1/messages
 * Send a message to a conversation.
 * Requires a valid API key with 'data_write' scope.
 */
export const POST = async (request: Request) => {
	try {
		await securePublicApi(request);
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "API access denied";
		return NextResponse.json({ error: message }, { status: 429 });
	}

	const token = extractBearerToken(request);
	if (!token) {
		return NextResponse.json(
			{ error: "missing_authorization" },
			{ status: 401 },
		);
	}

	let caller: Awaited<ReturnType<typeof validateApiKey>>;
	try {
		caller = await validateApiKey(token);
	} catch (error) {
		captureException(error);
		return NextResponse.json({ error: "internal_error" }, { status: 500 });
	}
	if (!caller || caller.scope !== "data_write") {
		return NextResponse.json(
			{ error: "invalid_or_insufficient_key" },
			{ status: 403 },
		);
	}

	try {
		await secureApiWithWorkspaceLimit(request, caller.workspaceId, {
			requestsPerMinute: 60,
		});
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "Workspace rate limit exceeded";
		return NextResponse.json({ error: message }, { status: 429 });
	}

	try {
		const body = await request.json();
		const parsed = sendMessageSchema.safeParse(body);
		if (!parsed.success) {
			return NextResponse.json(
				{ error: "invalid_request", issues: parsed.error.flatten() },
				{ status: 400 },
			);
		}

		const {
			conversationId,
			text,
			templateName,
			sendMode,
			mediaUrl,
			mediaType,
			mediaCaption,
			mediaFilename,
		} = parsed.data;

		const messageBody =
			text ??
			templateName ??
			(sendMode === "media" ? (mediaCaption ?? "[media]") : "");
		if (!messageBody && sendMode !== "media") {
			return NextResponse.json(
				{ error: "text_or_templateName_required" },
				{ status: 400 },
			);
		}

		if (sendMode === "media" && !mediaUrl) {
			return NextResponse.json(
				{ error: "mediaUrl_required_for_media_send" },
				{ status: 400 },
			);
		}

		const message = await appendOutboundMessage(
			conversationId,
			{
				body: messageBody,
				sendMode,
				templateName,
				mediaUrl,
				mediaType,
				mediaCaption,
				mediaFilename,
			},
			caller.workspaceId,
		);

		if (!message) {
			return NextResponse.json(
				{ error: "conversation_not_found" },
				{ status: 404 },
			);
		}

		return NextResponse.json({ data: message }, { status: 201 });
	} catch (error) {
		captureException(error);
		return NextResponse.json(
			{ error: error instanceof Error ? error.message : "internal_error" },
			{ status: 500 },
		);
	}
};
