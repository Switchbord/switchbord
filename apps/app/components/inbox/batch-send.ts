// BORD-349: orchestration for multi-attachment batch send.
//
// Semantics (keep in sync with inbox-workspace.tsx / inbox-mobile-layout.tsx):
//
//   * text only                 → 1 freeform message
//   * 1 attachment + no text    → 1 media message, no caption
//   * 1 attachment + text       → 1 media message, text becomes the caption
//   * N attachments (+ text)    → if text: send text as its own freeform
//     message first, then each attachment as a bare media message (no
//     caption). Otherwise just the N media messages.
//
// Meta Cloud API rate-limits aggressive bursts from the same phone number;
// a 150 ms sleep between successive calls has been reliable in our staging
// load tests. Do not remove — the API occasionally returns 4xx under
// back-to-back calls without it.

"use client";

export const META_SEND_SPACING_MS = 150;

export type AttachmentSendStatus =
	| "pending"
	| "uploading"
	| "sending"
	| "sent"
	| "failed";

export interface AttachmentProgress {
	readonly id: string;
	readonly status: AttachmentSendStatus;
	readonly error?: string;
}

export interface UploadedAttachmentMeta {
	readonly publicUrl: string;
	readonly mediaType: "image" | "video" | "document" | "audio" | null;
	readonly filename: string;
}

export interface BatchSendPlan {
	readonly sendTextFirst: boolean;
	readonly perAttachmentCaption: string | null;
}

/**
 * Decide whether the text should ride as a caption on the single
 * attachment (old single-attachment behaviour) or should be sent as its
 * own freeform message first.
 */
export const planBatchSend = (
	trimmedText: string,
	attachmentCount: number,
): BatchSendPlan => {
	if (attachmentCount <= 0) {
		return { sendTextFirst: false, perAttachmentCaption: null };
	}
	if (attachmentCount === 1) {
		return {
			sendTextFirst: false,
			perAttachmentCaption: trimmedText || null,
		};
	}
	// N > 1: either send text first (if present) or nothing; every
	// attachment goes bare. Keeps the visual order "what I said, then what
	// I sent" on the recipient side.
	return {
		sendTextFirst: trimmedText.length > 0,
		perAttachmentCaption: null,
	};
};

export interface BatchSendDeps {
	/**
	 * Upload a single file to `/api/inbox/conversations/.../attachments`.
	 * Returns the public URL + inferred media type.
	 */
	uploadAttachment: (file: File) => Promise<UploadedAttachmentMeta>;
	/**
	 * POST `/api/inbox/conversations/.../messages` for a media message.
	 */
	sendMediaMessage: (
		meta: UploadedAttachmentMeta,
		caption: string | null,
	) => Promise<void>;
	/**
	 * POST a plain freeform text message (used for the "text first" case).
	 */
	sendFreeformMessage: (text: string) => Promise<void>;
	/**
	 * Surface per-attachment progress to the UI layer (attachment strip).
	 */
	onProgress?: (progress: AttachmentProgress) => void;
	/**
	 * Sleep helper — overridable in tests.
	 */
	sleep?: (ms: number) => Promise<void>;
}

export interface BatchAttachment {
	readonly id: string;
	readonly file: File;
}

export interface BatchSendResult {
	readonly okCount: number;
	readonly failedCount: number;
	readonly failedIds: readonly string[];
}

const defaultSleep = (ms: number) =>
	new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Orchestrate a multi-file batch send. Sequential to respect Meta's rate
 * limits; a rejected attachment does NOT abort the batch — subsequent
 * attachments still fire. Failed attachment ids are returned so the caller
 * can keep them in the strip for retry.
 */
export const runBatchSend = async ({
	trimmedText,
	attachments,
	deps,
}: {
	trimmedText: string;
	attachments: readonly BatchAttachment[];
	deps: BatchSendDeps;
}): Promise<BatchSendResult> => {
	const sleep = deps.sleep ?? defaultSleep;
	const plan = planBatchSend(trimmedText, attachments.length);
	const failedIds: string[] = [];
	let okCount = 0;

	if (attachments.length === 0) {
		if (trimmedText.length > 0) {
			await deps.sendFreeformMessage(trimmedText);
			okCount++;
		}
		return { okCount, failedCount: 0, failedIds: [] };
	}

	if (plan.sendTextFirst) {
		try {
			await deps.sendFreeformMessage(trimmedText);
			okCount++;
			await sleep(META_SEND_SPACING_MS);
		} catch (err) {
			// If the text-only send fails we still attempt the attachments;
			// the user can retry the text separately.
			deps.onProgress?.({
				id: "__text__",
				status: "failed",
				error: err instanceof Error ? err.message : "send_failed",
			});
		}
	}

	for (let i = 0; i < attachments.length; i++) {
		const { id, file } = attachments[i];
		try {
			deps.onProgress?.({ id, status: "uploading" });
			const uploaded = await deps.uploadAttachment(file);
			deps.onProgress?.({ id, status: "sending" });
			await deps.sendMediaMessage(uploaded, plan.perAttachmentCaption);
			deps.onProgress?.({ id, status: "sent" });
			okCount++;
		} catch (err) {
			deps.onProgress?.({
				id,
				status: "failed",
				error: err instanceof Error ? err.message : "send_failed",
			});
			failedIds.push(id);
		}
		if (i < attachments.length - 1) {
			await sleep(META_SEND_SPACING_MS);
		}
	}

	return { okCount, failedCount: failedIds.length, failedIds };
};
