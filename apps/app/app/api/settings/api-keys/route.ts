import { createApiKey, getWorkspaceContext, listApiKeys } from "@repo/database";
import type { ApiKeyScope } from "@repo/domain";
import { NextResponse } from "next/server";
import {
	API_KEYS_MIGRATION_REQUIRED_ERROR,
	API_KEYS_MIGRATION_REQUIRED_MESSAGE,
	isApiKeysTableMissingError,
} from "@/lib/api-keys-errors";
import { requireSettingsAccess } from "@/lib/settings-auth";

const validScopes = new Set<string>([
	"management",
	"data_read",
	"data_write",
	"webhook",
]);

export const GET = async () => {
	try {
		await requireSettingsAccess();
		const workspace = await getWorkspaceContext();
		const keys = await listApiKeys(workspace.id);

		return NextResponse.json({
			keys,
			status: "ok",
		});
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}

		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}

		if (isApiKeysTableMissingError(error)) {
			return NextResponse.json(
				{
					error: API_KEYS_MIGRATION_REQUIRED_ERROR,
					message: API_KEYS_MIGRATION_REQUIRED_MESSAGE,
					keys: [],
					status: "migration_required",
				},
				{ status: 200 },
			);
		}

		return NextResponse.json(
			{
				error: error instanceof Error ? error.message : "list_keys_failed",
			},
			{ status: 500 },
		);
	}
};

export const POST = async (request: Request) => {
	try {
		const { userId } = await requireSettingsAccess();
		const workspace = await getWorkspaceContext();
		const body = (await request.json()) as {
			name?: string;
			scope?: string;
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

		const result = await createApiKey({
			workspaceId: workspace.id,
			name: body.name.trim(),
			scope: body.scope as ApiKeyScope,
			createdBy: userId,
		});

		return NextResponse.json({
			key: result.key,
			fullKey: result.fullKey,
		});
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}

		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}

		return NextResponse.json(
			{
				error: error instanceof Error ? error.message : "create_key_failed",
			},
			{ status: 400 },
		);
	}
};
