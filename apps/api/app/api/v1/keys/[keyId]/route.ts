import { deleteApiKey, revokeApiKey, validateApiKey } from "@repo/database";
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
 * DELETE /api/v1/keys/[keyId] — revoke or hard-delete an API key.
 *
 * Query param: ?mode=delete for hard delete, otherwise soft-revoke.
 * Requires a valid management-scope API key, OR internal usage
 * via x-workspace-id + x-actor-id headers from the app.
 */
export const DELETE = async (
	request: Request,
	{ params }: { params: Promise<{ keyId: string }> },
) => {
	try {
		await securePublicApi(request);
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "API access denied";
		return NextResponse.json({ error: message }, { status: 429 });
	}

	try {
		const { keyId } = await params;
		const url = new URL(request.url);
		const mode = url.searchParams.get("mode");

		// Authenticate via bearer token or internal headers
		const token = extractBearerToken(request);
		const internalWorkspaceId = request.headers.get("x-workspace-id");
		const internalActorId = request.headers.get("x-actor-id");

		if (token) {
			const caller = await validateApiKey(token);
			if (!caller || caller.scope !== "management") {
				return NextResponse.json(
					{ error: "invalid_or_insufficient_key" },
					{ status: 403 },
				);
			}
			// Use caller's workspaceId for workspace-scoped operations (BORD-151)
			if (mode === "delete") {
				await deleteApiKey(keyId, caller.workspaceId);
				return NextResponse.json({ deleted: true });
			}
			const revoked = await revokeApiKey(keyId, caller.workspaceId);
			return NextResponse.json({ key: revoked });
		} else if (!internalWorkspaceId || !internalActorId) {
			return NextResponse.json(
				{ error: "missing_authorization" },
				{ status: 401 },
			);
		}

		if (mode === "delete") {
			await deleteApiKey(keyId, internalWorkspaceId);
			return NextResponse.json({ deleted: true });
		}

		const revoked = await revokeApiKey(keyId, internalWorkspaceId);
		return NextResponse.json({ key: revoked });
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
