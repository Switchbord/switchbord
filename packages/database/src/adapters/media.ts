// ---------------------------------------------------------------------------
// Inbound media persistence (BORD-342 Phase 1)
// ---------------------------------------------------------------------------
//
// Once the webhook processor has downloaded a Meta-hosted asset via
// `downloadMetaMedia`, this module:
//   1. Uploads the binary to our S3-compatible bucket (`message-media`, with
//      `workspace-attachments` as a fallback if the primary bucket isn't
//      configured — the path shape is the same).
//   2. Returns a storable `{ s3Key, publicUrl }` pair that the caller writes
//      into the `messages.media_*` columns.
//
// The helper is intentionally small and stateless; the DB write happens in
// `upsertInboundMessage` (packages/database/src/adapters/messages.ts).
// ---------------------------------------------------------------------------

import { extensionForMimeType } from "@repo/whatsapp";

export interface UploadIncomingMediaInput {
	readonly workspaceId: string;
	readonly messageId: string;
	readonly buffer: Uint8Array;
	readonly mimeType: string;
	readonly sha256?: string | null;
	readonly bucket?: string;
}

export interface UploadIncomingMediaResult {
	readonly bucket: string;
	readonly s3Key: string;
	readonly publicUrl: string;
}

/**
 * Build the canonical inbound-media S3 key.
 *
 * Shape: `{workspaceId}/{YYYY-MM-DD}/{messageId}-{shortHash}.{ext}`.
 *
 * Using the message id keeps keys stable under retries; the 8-char hash
 * segment disambiguates re-hosting of two different media within the same
 * logical message (rare but possible with future forwarded-media support).
 */
export const buildIncomingMediaKey = (input: {
	workspaceId: string;
	messageId: string;
	mimeType: string;
	sha256?: string | null;
	now?: Date;
}): string => {
	const now = input.now ?? new Date();
	const yyyy = now.getUTCFullYear();
	const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
	const dd = String(now.getUTCDate()).padStart(2, "0");
	const ext = extensionForMimeType(input.mimeType);
	const discriminator = (
		input.sha256?.slice(0, 8) ?? Math.random().toString(16).slice(2, 10)
	).replace(/[^a-z0-9]/gi, "");
	return `${input.workspaceId}/${yyyy}-${mm}-${dd}/${input.messageId}-${discriminator}.${ext}`;
};

/**
 * Upload an inbound / template-header media binary and return the public URL + key.
 *
 * Uses `@repo/storage.uploadFile` under the hood. Bucket names resolve from
 * STORAGE_BUCKET_MEDIA / STORAGE_BUCKET_ATTACHMENTS (see BORD-999) so Railway
 * MinIO, AWS S3, and other S3-compatible installs can re-point via env.
 * Falls back to the attachments bucket if the primary bucket is missing.
 */
export const uploadIncomingMedia = async (
	input: UploadIncomingMediaInput,
): Promise<UploadIncomingMediaResult> => {
	// Lazy import to keep @repo/storage (and its AWS SDK bundle) out of the
	// critical path when media handling isn't exercised.
	const { uploadFile, resolveMediaBucket, resolveAttachmentsBucket } =
		await import("@repo/storage");

	const primaryBucket = input.bucket ?? resolveMediaBucket();
	const fallbackBucket = resolveAttachmentsBucket();
	const key = buildIncomingMediaKey({
		workspaceId: input.workspaceId,
		messageId: input.messageId,
		mimeType: input.mimeType,
		sha256: input.sha256,
	});

	try {
		const publicUrl = await uploadFile(
			primaryBucket,
			key,
			input.buffer,
			input.mimeType,
		);
		return { bucket: primaryBucket, s3Key: key, publicUrl };
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		// Only attempt the fallback when the failure looks bucket-related.
		const isBucketMissing =
			/NoSuchBucket|specified bucket does not exist|bucket .* does not exist|not found/i.test(
				reason,
			) ||
			(error instanceof Error &&
				"Code" in error &&
				(error as unknown as { Code: string }).Code === "NoSuchBucket");
		if (primaryBucket !== fallbackBucket && isBucketMissing) {
			const publicUrl = await uploadFile(
				fallbackBucket,
				key,
				input.buffer,
				input.mimeType,
			);
			return { bucket: fallbackBucket, s3Key: key, publicUrl };
		}
		throw error;
	}
};
