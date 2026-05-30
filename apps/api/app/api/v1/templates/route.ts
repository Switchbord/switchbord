import { listTemplates, validateApiKey } from "@repo/database";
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

/**
 * GET /api/v1/templates?limit=N&offset=N
 * List synced WhatsApp templates for the workspace.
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

		const templates = await listTemplates(limit, offset, caller.workspaceId);

		return NextResponse.json({
			data: templates,
			pagination: { limit, offset },
		});
	} catch (error) {
		captureException(error);
		return NextResponse.json(
			{ error: error instanceof Error ? error.message : "internal_error" },
			{ status: 500 },
		);
	}
};
