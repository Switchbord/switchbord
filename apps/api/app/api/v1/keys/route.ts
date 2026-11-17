import { createApiKey, validateApiKey } from "@repo/database";
import type { ApiKeyScope } from "@repo/domain";
import { captureException } from "@repo/observability/error";
import { secureApiWithWorkspaceLimit, securePublicApi } from "@repo/security";
import { NextResponse } from "next/server";

const validScopes = new Set<string>([
	"management",
	"data_read",
	"data_write",
	"webhook",
]);

const extractBearerToken = (request: Request): string | null => {
	const authHeader = request.headers.get("authorization");
	if (!authHeader?.startsWith("Bearer ")) {
		return null;
	}
	return authHeader.slice(7);
};

/**
 * GET /api/v1/keys — list API keys for the workspace.
 * Requires a valid API key with 'management' scope.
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
		if (!caller || caller.scope !== "management") {
			return NextResponse.json(
				{ error: "invalid_or_insufficient_key" },
				{ status: 403 },
			);
		}
		await secureApiWithWorkspaceLimit(request, caller.workspaceId);

		const { listApiKeys } = await import("@repo/database");
		const keys = await listApiKeys(caller.workspaceId);

		return NextResponse.json({ keys });
	} catch (error) {
		captureException(error);
		return NextResponse.json(
			{
				error: error instanceof Error ? error.message : "internal_error",
			},
			{ status: 500 },
		);
	}
};

/**
 * POST /api/v1/keys — create a new API key.
 * Requires a valid API key with 'management' scope. The settings UI creates
 * keys through the app's session-checked /api/settings/api-keys route.
 */
export const POST = async (request: Request) => {
	try {
		await securePublicApi(request);
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "API access denied";
		return NextResponse.json({ error: message }, { status: 429 });
	}

	try {
		const body = (await request.json()) as {
			name?: string;
			scope?: string;
			workspaceId?: string;
			createdBy?: string;
			expiresAt?: string;
		};

		if (
			!body.name ||
			typeof body.name !== "string" ||
			body.name.trim().length === 0
		) {
			return NextResponse.json({ error: "name_required" }, { status: 400 });
		}

		if (!body.scope || !validScopes.has(body.scope)) {
			return NextResponse.json({ error: "invalid_scope" }, { status: 400 });
		}

		// Authenticate via bearer token only — workspaceId is never accepted from body (BORD-151)
		const token = extractBearerToken(request);
		if (!token) {
			return NextResponse.json(
				{ error: "missing_authorization" },
				{ status: 401 },
			);
		}
		const caller = await validateApiKey(token);
		if (!caller || caller.scope !== "management") {
			return NextResponse.json(
				{ error: "invalid_or_insufficient_key" },
				{ status: 403 },
			);
		}
		await secureApiWithWorkspaceLimit(request, caller.workspaceId);
		const workspaceId = caller.workspaceId;
		const createdBy = caller.createdBy;

		const result = await createApiKey({
			workspaceId,
			name: body.name.trim(),
			scope: body.scope as ApiKeyScope,
			createdBy,
			expiresAt: body.expiresAt,
		});

		return NextResponse.json({
			key: result.key,
			fullKey: result.fullKey,
		});
	} catch (error) {
		captureException(error);
		return NextResponse.json(
			{
				error: error instanceof Error ? error.message : "internal_error",
			},
			{ status: 500 },
		);
	}
};
