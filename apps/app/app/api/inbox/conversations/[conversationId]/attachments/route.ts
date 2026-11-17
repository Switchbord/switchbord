import { randomUUID } from "node:crypto";
import { auth } from "@repo/auth/server";
import { createAdminClient } from "@repo/database";
import { captureException } from "@repo/observability/error";
import {
	isAllowedType,
	isImageType,
	MAX_FILE_SIZES,
	uploadFile,
} from "@repo/storage";
import { resolveMediaDisplayUrl } from "@repo/storage/media-url";
import { NextResponse } from "next/server";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

/**
 * POST /api/inbox/conversations/[conversationId]/attachments
 *
 * Accepts a multipart/form-data request with a `file` field.
 * Validates the MIME type and file size, uploads to the
 * `workspace-attachments` bucket under
 * `attachments/{workspaceId}/{conversationId}/{uuid}.{ext}`,
 * and returns the public URL.
 *
 * Supported types (WhatsApp Cloud API limits):
 *   - Images (JPEG, PNG, WebP, GIF): up to 16 MB
 *   - Documents (PDF): up to 100 MB
 *   - Video (MP4): up to 16 MB
 */

const ATTACHMENT_MAX_FILE_SIZES: Record<string, number> = {
	"image/jpeg": 16 * 1024 * 1024,
	"image/png": 16 * 1024 * 1024,
	"image/webp": 16 * 1024 * 1024,
	"image/gif": 16 * 1024 * 1024,
	"application/pdf": 100 * 1024 * 1024,
	"application/msword": 100 * 1024 * 1024,
	"application/vnd.openxmlformats-officedocument.wordprocessingml.document":
		100 * 1024 * 1024,
	"video/mp4": 16 * 1024 * 1024,
};

const ALLOWED_TYPES = new Set(Object.keys(ATTACHMENT_MAX_FILE_SIZES));

function inferMediaType(
	contentType: string,
): "image" | "document" | "video" | null {
	if (isImageType(contentType)) return "image";
	if (contentType === "video/mp4") return "video";
	if (
		contentType === "application/pdf" ||
		contentType === "application/msword" ||
		contentType ===
			"application/vnd.openxmlformats-officedocument.wordprocessingml.document"
	) {
		return "document";
	}
	return null;
}

interface RouteContext {
	readonly params: Promise<{
		readonly conversationId: string;
	}>;
}

export const POST = async (request: Request, context: RouteContext) => {
	try {
		const authState = await auth();
		if (!authState.userId) {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}

		const access = await resolveOperatorWorkspaceAccessForRequest({
			userId: authState.userId,
			email: authState.user?.email,
			emailConfirmed: Boolean(authState.user?.email_confirmed_at),
		});

		if (access.status !== "active" || !access.workspace) {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}

		const { conversationId } = await context.params;
		const normalizedConversationId = conversationId.trim();
		if (!normalizedConversationId || normalizedConversationId.length > 128) {
			return NextResponse.json(
				{ error: "invalid_conversation_id" },
				{ status: 400 },
			);
		}

		const admin = createAdminClient();
		const conversationResult = await admin
			.from("conversations")
			.select("id, channel_id")
			.eq("id", normalizedConversationId)
			.eq("workspace_id", access.workspace.id)
			.maybeSingle();
		if (conversationResult.error) {
			throw new Error(
				`load conversation for attachment upload: ${conversationResult.error.message}`,
			);
		}
		if (!conversationResult.data) {
			return NextResponse.json(
				{ error: "conversation_not_found" },
				{ status: 404 },
			);
		}

		const channelResult = await admin
			.from("channels")
			.select("id, provider")
			.eq("id", conversationResult.data.channel_id)
			.eq("workspace_id", access.workspace.id)
			.maybeSingle();
		if (channelResult.error) {
			throw new Error(
				`load channel for attachment upload: ${channelResult.error.message}`,
			);
		}
		if (channelResult.data?.provider === "website_widget") {
			return NextResponse.json(
				{ error: "unsupported_channel_provider" },
				{ status: 400 },
			);
		}

		const formData = await request.formData();
		const file = formData.get("file") as File | null;
		if (!file) {
			return NextResponse.json({ error: "no_file" }, { status: 400 });
		}

		if (!ALLOWED_TYPES.has(file.type) && !isAllowedType(file.type)) {
			return NextResponse.json({ error: "invalid_type" }, { status: 400 });
		}

		const maxSize =
			ATTACHMENT_MAX_FILE_SIZES[file.type] ??
			MAX_FILE_SIZES[file.type] ??
			5 * 1024 * 1024;
		if (file.size > maxSize) {
			return NextResponse.json({ error: "file_too_large" }, { status: 400 });
		}

		const buffer = Buffer.from(await file.arrayBuffer());
		const attachmentId = randomUUID();
		const ext = file.name.split(".").pop() ?? "bin";
		const bucket = "workspace-attachments";
		const storageKey = `attachments/${access.workspace.id}/${normalizedConversationId}/${attachmentId}.${ext}`;

		const publicUrl = await uploadFile(bucket, storageKey, buffer, file.type);

		const mediaType = inferMediaType(file.type);

		return NextResponse.json({
			// Stored/sent reference (unchanged contract).
			publicUrl,
			// BORD-1109: browser-renderable URL for the optimistic bubble. Equals
			// publicUrl unless STORAGE_PRIVATE_MEDIA=true (then /api/media/...).
			previewUrl: resolveMediaDisplayUrl(publicUrl, {
				s3Key: `${bucket}/${storageKey}`,
			}),
			mediaType,
			filename: file.name,
			contentType: file.type,
			sizeBytes: buffer.length,
		});
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		console.error("[attachment-upload]", error);
		captureException(error);
		return NextResponse.json({ error: "upload_failed" }, { status: 500 });
	}
};
