import crypto from "node:crypto";
import { auth } from "@repo/auth/server";
import { createAdminClient } from "@repo/database";
import { deleteFile, getPublicUrl, uploadFile } from "@repo/storage";
import { resolveMediaDisplayUrl } from "@repo/storage/media-url";
import { type NextRequest, NextResponse } from "next/server";
import sharp from "sharp";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

const MAX_BYTES = 2 * 1024 * 1024; // 2MB
const ALLOWED = new Set(["image/jpeg", "image/png", "image/webp"]);
const BUCKET = "workspace-attachments";

async function resolveAccess() {
	const authState = await auth();
	if (!authState.userId) return { error: "unauthorized" as const };
	const access = await resolveOperatorWorkspaceAccessForRequest({
		userId: authState.userId,
		email: authState.user?.email,
		emailConfirmed: Boolean(authState.user?.email_confirmed_at),
	});
	if (access.status !== "active" || !access.workspace) {
		return { error: "forbidden" as const };
	}
	return { workspaceId: access.workspace.id };
}

function extractKeyFromUrl(url: string | null | undefined): string | null {
	if (!url) return null;
	try {
		const parsed = new URL(url);
		// Strip leading slash and optional bucket-name segment.
		const trimmed = parsed.pathname.replace(/^\//, "");
		if (trimmed.startsWith(`${BUCKET}/`)) {
			return trimmed.slice(BUCKET.length + 1);
		}
		return trimmed || null;
	} catch {
		return null;
	}
}

export async function POST(
	req: NextRequest,
	{ params }: { params: Promise<{ contactId: string }> },
) {
	const { contactId } = await params;
	const access = await resolveAccess();
	if ("error" in access) {
		return NextResponse.json(
			{ error: access.error },
			{ status: access.error === "unauthorized" ? 401 : 403 },
		);
	}

	const formData = await req.formData();
	const file = formData.get("file");
	if (!(file instanceof File)) {
		return NextResponse.json({ error: "file required" }, { status: 400 });
	}
	if (!ALLOWED.has(file.type)) {
		return NextResponse.json({ error: "unsupported type" }, { status: 400 });
	}
	if (file.size > MAX_BYTES) {
		return NextResponse.json({ error: "file too large" }, { status: 400 });
	}

	const buf = Buffer.from(await file.arrayBuffer());
	// Re-encode to square 256x256 JPG for consistency + EXIF strip.
	const processed = await sharp(buf)
		.rotate()
		.resize(256, 256, { fit: "cover", position: "centre" })
		.jpeg({ quality: 85 })
		.toBuffer();

	// biome-ignore lint/suspicious/noExplicitAny: avatar_url column may lag generated types
	const admin = createAdminClient() as any;
	const { data: contact } = await admin
		.from("contacts")
		.select("id, workspace_id, avatar_url")
		.eq("id", contactId)
		.eq("workspace_id", access.workspaceId)
		.single();
	if (!contact) {
		return NextResponse.json({ error: "not found" }, { status: 404 });
	}

	const hash = crypto
		.createHash("sha1")
		.update(processed)
		.digest("hex")
		.slice(0, 12);
	const key = `contacts/${access.workspaceId}/${contactId}/avatar-${hash}.jpg`;
	await uploadFile(BUCKET, key, processed, "image/jpeg", {
		cacheControl: "public, max-age=31536000, immutable",
	});
	const url = getPublicUrl(BUCKET, key);

	// Best-effort cleanup of a previous avatar under a different key.
	const prevKey = extractKeyFromUrl(contact.avatar_url);
	if (prevKey && prevKey !== key) {
		try {
			await deleteFile(BUCKET, prevKey);
		} catch {
			// Ignore — previous object may already be gone.
		}
	}

	await admin
		.from("contacts")
		.update({ avatar_url: url, updated_at: new Date().toISOString() })
		.eq("id", contactId)
		.eq("workspace_id", access.workspaceId);

	// BORD-1128: store the canonical URL (DELETE derives the key from it); the
	// browser gets the authorized /api/media path under STORAGE_PRIVATE_MEDIA.
	return NextResponse.json({
		avatar_url: resolveMediaDisplayUrl(url, { s3Key: `${BUCKET}/${key}` }),
	});
}

export async function DELETE(
	_req: NextRequest,
	{ params }: { params: Promise<{ contactId: string }> },
) {
	const { contactId } = await params;
	const access = await resolveAccess();
	if ("error" in access) {
		return NextResponse.json(
			{ error: access.error },
			{ status: access.error === "unauthorized" ? 401 : 403 },
		);
	}

	// biome-ignore lint/suspicious/noExplicitAny: avatar_url column may lag generated types
	const admin = createAdminClient() as any;
	const { data: contact } = await admin
		.from("contacts")
		.select("id, avatar_url")
		.eq("id", contactId)
		.eq("workspace_id", access.workspaceId)
		.single();
	if (!contact) {
		return NextResponse.json({ error: "not found" }, { status: 404 });
	}

	const prevKey = extractKeyFromUrl(contact.avatar_url);
	if (prevKey) {
		try {
			await deleteFile(BUCKET, prevKey);
		} catch {
			// Ignore — object may already be gone.
		}
	}

	await admin
		.from("contacts")
		.update({ avatar_url: null, updated_at: new Date().toISOString() })
		.eq("id", contactId)
		.eq("workspace_id", access.workspaceId);

	return NextResponse.json({ success: true });
}
