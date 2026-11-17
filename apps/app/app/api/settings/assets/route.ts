import { createHash, randomUUID } from "node:crypto";
import { createAdminClient } from "@repo/database";
import { captureException } from "@repo/observability/error";
import {
	IMAGE_SIZES,
	isAllowedType,
	isImageType,
	MAX_FILE_SIZES,
	processImage,
	resolveAssetsBucket,
	uploadFile,
} from "@repo/storage";
import { resolveMediaDisplayUrl } from "@repo/storage/media-url";
import { NextResponse } from "next/server";
import { requireWorkspaceSettingsAccess } from "@/lib/settings-auth";

export const GET = async (request: Request) => {
	try {
		const session = await requireWorkspaceSettingsAccess();
		const url = new URL(request.url);
		const type = url.searchParams.get("type"); // optional filter
		const limit = Math.min(
			parseInt(url.searchParams.get("limit") ?? "50", 10),
			100,
		);

		const admin = createAdminClient();
		// biome-ignore lint/suspicious/noExplicitAny: asset_files added by BORD-187 migration
		let query = (admin as any)
			.from("asset_files")
			.select(
				"id, file_name, public_url, thumb_url, content_type, file_size_bytes, asset_type, created_at, bucket, storage_key",
			)
			.eq("workspace_id", session.workspaceId)
			.order("created_at", { ascending: false })
			.limit(limit);
		if (type) query = query.eq("asset_type", type);

		const { data, error } = await query;
		if (error) throw error;
		// BORD-1109: with STORAGE_PRIVATE_MEDIA=true the library shows (and the
		// header picker hands back) absolute /api/media URLs on this origin;
		// the image-header gate accepts exactly those (same origin + asset
		// bucket/key). Flag off returns the stored URLs unchanged. bucket and
		// storage_key are read for the mapping (no URL re-parsing) and are not
		// returned, so the flag-off JSON is unchanged.
		const assets = (
			(data ?? []) as Array<{
				public_url?: string | null;
				thumb_url?: string | null;
				bucket?: string | null;
				storage_key?: string | null;
			}>
		).map(({ bucket, storage_key, ...asset }) => ({
			...asset,
			public_url: resolveMediaDisplayUrl(asset.public_url, {
				s3Key: bucket && storage_key ? `${bucket}/${storage_key}` : null,
				origin: url.origin,
			}),
			thumb_url: resolveMediaDisplayUrl(asset.thumb_url, {
				origin: url.origin,
			}),
		}));
		return NextResponse.json({ assets });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		captureException(error);
		return NextResponse.json({ error: "internal_error" }, { status: 500 });
	}
};

export const POST = async (request: Request) => {
	try {
		const session = await requireWorkspaceSettingsAccess();
		const formData = await request.formData();
		const file = formData.get("file") as File | null;
		if (!file) return NextResponse.json({ error: "no_file" }, { status: 400 });

		if (!isAllowedType(file.type))
			return NextResponse.json({ error: "invalid_type" }, { status: 400 });

		const maxSize = MAX_FILE_SIZES[file.type] ?? 5 * 1024 * 1024;
		if (file.size > maxSize)
			return NextResponse.json({ error: "file_too_large" }, { status: 400 });

		const buffer = Buffer.from(await file.arrayBuffer());
		const assetId = randomUUID();
		const ext = file.name.split(".").pop() ?? "bin";
		// BORD-999: bucket name is env-overridable (STORAGE_BUCKET_ASSETS) so
		// Railway MinIO / S3 / R2 installs can re-point without code edits.
		const bucket = resolveAssetsBucket();
		let uploadBuffer = buffer;
		let contentType = file.type;
		let thumbUrl: string | null = null;
		let finalExt = ext;
		const assetType: "image" | "document" | "video" = isImageType(file.type)
			? "image"
			: file.type === "application/pdf"
				? "document"
				: "video";

		// Resize images
		if (isImageType(file.type)) {
			const {
				buffer: resized,
				contentType: ct,
				ext: e,
			} = await processImage(buffer, {
				...IMAGE_SIZES.asset,
				fit: "inside",
			});
			uploadBuffer = Buffer.from(resized) as Buffer<ArrayBuffer>;
			contentType = ct;
			finalExt = e;

			// Generate thumbnail
			const {
				buffer: tb,
				contentType: tct,
				ext: te,
			} = await processImage(buffer, {
				...IMAGE_SIZES.thumb,
				fit: "cover",
			});
			const thumbKey = `assets/${session.workspaceId}/${assetId}-thumb.${te}`;
			thumbUrl = await uploadFile(bucket, thumbKey, tb, tct);
		}

		const sha256 = createHash("sha256").update(buffer).digest("hex");
		const safeFileName = file.name
			.replace(/\.[^.]+$/, "")
			.replace(/[^a-zA-Z0-9._-]+/g, "-")
			.replace(/^-+|-+$/g, "")
			.slice(0, 80);
		const baseName = safeFileName || assetId;
		const storageKey = `assets/${session.workspaceId}/${baseName}-${sha256.slice(0, 12)}-${assetId}.${finalExt}`;
		const publicUrl = await uploadFile(
			bucket,
			storageKey,
			uploadBuffer,
			contentType,
		);

		const admin = createAdminClient();
		// biome-ignore lint/suspicious/noExplicitAny: asset_files added by BORD-187 migration
		const { error: insertError } = await (admin as any)
			.from("asset_files")
			.insert({
				workspace_id: session.workspaceId,
				uploaded_by: session.userId,
				bucket,
				storage_key: storageKey,
				public_url: publicUrl,
				thumb_url: thumbUrl,
				file_name: file.name,
				content_type: contentType,
				file_size_bytes: uploadBuffer.length,
				asset_type: assetType,
			});
		if (insertError) {
			throw insertError;
		}

		return NextResponse.json({ publicUrl, thumbUrl, assetId });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		const message = error instanceof Error ? error.message : String(error);
		console.error("[asset-upload]", message);
		captureException(error);
		return NextResponse.json({ error: "upload_failed" }, { status: 500 });
	}
};
