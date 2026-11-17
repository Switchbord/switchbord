import { createAdminClient } from "@repo/database";
import { captureException } from "@repo/observability/error";
import {
	deleteFile,
	IMAGE_SIZES,
	isAllowedType,
	isImageType,
	MAX_FILE_SIZES,
	processImage,
	uploadFile,
} from "@repo/storage";
import { resolveMediaDisplayUrl } from "@repo/storage/media-url";
import { NextResponse } from "next/server";
import { requireWorkspaceSettingsAccess } from "@/lib/settings-auth";
import { settingsAuthErrorResponse } from "@/lib/settings-auth-errors";

export const POST = async (request: Request) => {
	try {
		const session = await requireWorkspaceSettingsAccess();
		const formData = await request.formData();
		const file = formData.get("file") as File | null;
		if (!file) return NextResponse.json({ error: "no_file" }, { status: 400 });

		if (!isAllowedType(file.type) || !isImageType(file.type))
			return NextResponse.json({ error: "invalid_type" }, { status: 400 });

		const maxSize = MAX_FILE_SIZES[file.type] ?? 5 * 1024 * 1024;
		if (file.size > maxSize)
			return NextResponse.json({ error: "file_too_large" }, { status: 400 });

		const buffer = Buffer.from(await file.arrayBuffer());

		// Process and upload logo (512x512 cover crop)
		const {
			buffer: logoBuffer,
			contentType,
			ext,
		} = await processImage(buffer, {
			...IMAGE_SIZES.logo,
			fit: "cover",
		});
		const logoKey = `${session.workspaceId}/logo.${ext}`;
		const logoUrl = await uploadFile(
			"workspace-logos",
			logoKey,
			logoBuffer,
			contentType,
		);

		// Thumbnail (64x64)
		const {
			buffer: thumbBuffer,
			ext: thumbExt,
			contentType: thumbCt,
		} = await processImage(buffer, { ...IMAGE_SIZES.logoThumb, fit: "cover" });
		const thumbKey = `${session.workspaceId}/logo-thumb.${thumbExt}`;
		const thumbUrl = await uploadFile(
			"workspace-logos",
			thumbKey,
			thumbBuffer,
			thumbCt,
		);

		// Persist URLs to workspaces table
		const admin = createAdminClient();
		// biome-ignore lint/suspicious/noExplicitAny: logo_url/logo_thumb_url added by BORD-187 migration
		await (admin as any)
			.from("workspaces")
			.update({ logo_url: logoUrl, logo_thumb_url: thumbUrl })
			.eq("id", session.workspaceId);

		// Also record in asset_files
		// biome-ignore lint/suspicious/noExplicitAny: asset_files added by BORD-187 migration
		await (admin as any).from("asset_files").insert({
			workspace_id: session.workspaceId,
			uploaded_by: session.userId,
			bucket: "workspace-logos",
			storage_key: logoKey,
			public_url: logoUrl,
			thumb_url: thumbUrl,
			file_name: file.name,
			content_type: contentType,
			file_size_bytes: logoBuffer.length,
			asset_type: "logo",
		});

		// BORD-1128: the DB keeps the canonical storage URL; the browser gets the
		// authorized /api/media path under STORAGE_PRIVATE_MEDIA (the bucket is
		// private, so the canonical URL 403s). Flag off: unchanged.
		return NextResponse.json({
			logoUrl: resolveMediaDisplayUrl(logoUrl, {
				s3Key: `workspace-logos/${logoKey}`,
			}),
			thumbUrl: resolveMediaDisplayUrl(thumbUrl, {
				s3Key: `workspace-logos/${thumbKey}`,
			}),
		});
	} catch (error) {
		const authResponse = settingsAuthErrorResponse(error);
		if (authResponse) return authResponse;
		console.error("[logo-upload]", error);
		captureException(error);
		return NextResponse.json({ error: "upload_failed" }, { status: 500 });
	}
};

export const DELETE = async () => {
	try {
		const session = await requireWorkspaceSettingsAccess();
		const admin = createAdminClient();

		// Fetch current logo keys so we can delete from storage
		// biome-ignore lint/suspicious/noExplicitAny: logo_url/logo_thumb_url added by BORD-187 migration
		const { data: _ws } = await (admin as any)
			.from("workspaces")
			.select("logo_url, logo_thumb_url")
			.eq("id", session.workspaceId)
			.single();

		const logoKey = `${session.workspaceId}/logo.webp`;
		const thumbKey = `${session.workspaceId}/logo-thumb.webp`;

		// Best-effort deletion from storage — don't fail if objects are already gone
		await deleteFile("workspace-logos", logoKey).catch(() => {});
		await deleteFile("workspace-logos", thumbKey).catch(() => {});

		// Clear URLs in database
		// biome-ignore lint/suspicious/noExplicitAny: logo_url/logo_thumb_url added by BORD-187 migration
		await (admin as any)
			.from("workspaces")
			.update({ logo_url: null, logo_thumb_url: null })
			.eq("id", session.workspaceId);

		// Delete matching asset_files records
		// biome-ignore lint/suspicious/noExplicitAny: asset_files added by BORD-187 migration
		await (admin as any)
			.from("asset_files")
			.delete()
			.eq("workspace_id", session.workspaceId)
			.eq("asset_type", "logo");

		return NextResponse.json({ success: true });
	} catch (error) {
		const authResponse = settingsAuthErrorResponse(error);
		if (authResponse) return authResponse;
		console.error("[logo-remove]", error);
		captureException(error);
		return NextResponse.json({ error: "remove_failed" }, { status: 500 });
	}
};

export const GET = async () => {
	try {
		const session = await requireWorkspaceSettingsAccess();
		const admin = createAdminClient();
		// biome-ignore lint/suspicious/noExplicitAny: logo_url/logo_thumb_url added by BORD-187 migration
		const { data } = await (admin as any)
			.from("workspaces")
			.select("logo_url, logo_thumb_url")
			.eq("id", session.workspaceId)
			.single();
		if (!data) {
			return NextResponse.json({ logo_url: null, logo_thumb_url: null });
		}
		// BORD-1128: settings-general previews this URL; map it like POST.
		const stored = data as {
			logo_url?: string | null;
			logo_thumb_url?: string | null;
		};
		return NextResponse.json({
			...stored,
			logo_url: resolveMediaDisplayUrl(stored.logo_url ?? null),
			logo_thumb_url: resolveMediaDisplayUrl(stored.logo_thumb_url ?? null),
		});
	} catch (error) {
		const authResponse = settingsAuthErrorResponse(error);
		if (authResponse) return authResponse;
		captureException(error);
		return NextResponse.json({ error: "internal_error" }, { status: 500 });
	}
};
