import { createAdminClient } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { deleteFile } from "@repo/storage";
import { NextResponse } from "next/server";
import { requireWorkspaceSettingsAccess } from "@/lib/settings-auth";
import { settingsAuthErrorResponse } from "@/lib/settings-auth-errors";

export const DELETE = async (
	_request: Request,
	{ params }: { params: Promise<{ assetId: string }> },
) => {
	try {
		const session = await requireWorkspaceSettingsAccess();
		const { assetId } = await params;
		const admin = createAdminClient();

		// Fetch asset record first to verify ownership and get storage key
		// biome-ignore lint/suspicious/noExplicitAny: asset_files added by BORD-187 migration
		const { data: asset, error: fetchError } = await (admin as any)
			.from("asset_files")
			.select("id, bucket, storage_key, workspace_id")
			.eq("id", assetId)
			.eq("workspace_id", session.workspaceId)
			.single();

		if (fetchError || !asset) {
			return NextResponse.json({ error: "not_found" }, { status: 404 });
		}

		// Delete from storage
		await deleteFile(asset.bucket as string, asset.storage_key as string);

		// Delete record from DB
		// biome-ignore lint/suspicious/noExplicitAny: asset_files added by BORD-187 migration
		await (admin as any)
			.from("asset_files")
			.delete()
			.eq("id", assetId)
			.eq("workspace_id", session.workspaceId);

		return NextResponse.json({ deleted: true });
	} catch (error) {
		const authResponse = settingsAuthErrorResponse(error);
		if (authResponse) return authResponse;
		console.error("[asset-delete]", error);
		captureException(error);
		return NextResponse.json({ error: "delete_failed" }, { status: 500 });
	}
};
