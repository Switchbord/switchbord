import { deleteApiKey, revokeApiKey } from "@repo/database";
import { NextResponse } from "next/server";
import { requireSettingsAccess } from "@/lib/settings-auth";

export const DELETE = async (
	_request: Request,
	{ params }: { params: Promise<{ keyId: string }> },
) => {
	try {
		const { workspaceId } = await requireSettingsAccess();
		const { keyId } = await params;
		const url = new URL(_request.url);
		const mode = url.searchParams.get("mode");

		if (mode === "delete") {
			await deleteApiKey(keyId, workspaceId);
			return NextResponse.json({ deleted: true });
		}

		const key = await revokeApiKey(keyId, workspaceId);
		return NextResponse.json({ key });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}

		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}

		return NextResponse.json(
			{
				error: error instanceof Error ? error.message : "key_operation_failed",
			},
			{ status: 400 },
		);
	}
};
