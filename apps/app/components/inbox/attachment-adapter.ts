// BORD-345: adapter utilities for outbound media attachments.
//
// Keeping these as pure functions makes them trivial to unit-test without
// a DOM.

export interface PendingAttachment {
	readonly id: string;
	readonly file: File;
	readonly previewUrl: string | null;
}

export const MAX_ATTACHMENTS = 10;

export const META_ACCEPT_LIST =
	"image/jpeg,image/png,image/webp,image/gif,image/*,video/mp4,video/3gpp,audio/mpeg,audio/mp4,audio/aac,audio/ogg,audio/amr,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/**
 * Generate a screenshot-style filename for clipboard-pasted images that
 * don't already have one.
 */
export const screenshotFilename = (
	mimeType: string,
	now: Date = new Date(),
): string => {
	const y = now.getFullYear();
	const m = String(now.getMonth() + 1).padStart(2, "0");
	const d = String(now.getDate()).padStart(2, "0");
	const hh = String(now.getHours()).padStart(2, "0");
	const mm = String(now.getMinutes()).padStart(2, "0");
	const ss = String(now.getSeconds()).padStart(2, "0");
	const ext = (() => {
		switch (mimeType) {
			case "image/png":
				return "png";
			case "image/jpeg":
				return "jpg";
			case "image/webp":
				return "webp";
			case "image/gif":
				return "gif";
			default: {
				const slash = mimeType.indexOf("/");
				return slash > 0 ? mimeType.slice(slash + 1) : "bin";
			}
		}
	})();
	return `screenshot-${y}${m}${d}-${hh}${mm}${ss}.${ext}`;
};

/**
 * Given a DataTransferItemList or ClipboardItemList, extract the File
 * entries that look like valid media attachments. Emits a synthetic
 * filename for unnamed pastes.
 */
export const extractFilesFromClipboard = (
	items: DataTransferItemList | null | undefined,
	now: Date = new Date(),
): File[] => {
	if (!items) return [];
	const out: File[] = [];
	for (let i = 0; i < items.length; i++) {
		const item = items[i];
		if (!item) continue;
		if (item.kind !== "file") continue;
		const file = item.getAsFile();
		if (!file) continue;
		if (!file.name || file.name === "image.png") {
			const renamed = new File([file], screenshotFilename(file.type, now), {
				type: file.type,
				lastModified: file.lastModified,
			});
			out.push(renamed);
		} else {
			out.push(file);
		}
	}
	return out;
};

export interface FileGateResult {
	readonly accepted: File[];
	readonly rejected: readonly { file: File; reason: string }[];
}

export const MIME_SIZE_LIMITS_BYTES: Record<string, number> = {
	"image/*": 5 * 1024 * 1024,
	"video/*": 16 * 1024 * 1024,
	"audio/*": 16 * 1024 * 1024,
	"application/pdf": 100 * 1024 * 1024,
};

const resolveSizeLimit = (mimeType: string): number => {
	if (mimeType.startsWith("image/")) return MIME_SIZE_LIMITS_BYTES["image/*"];
	if (mimeType.startsWith("video/")) return MIME_SIZE_LIMITS_BYTES["video/*"];
	if (mimeType.startsWith("audio/")) return MIME_SIZE_LIMITS_BYTES["audio/*"];
	if (mimeType === "application/pdf")
		return MIME_SIZE_LIMITS_BYTES["application/pdf"];
	return 100 * 1024 * 1024;
};

/**
 * Enforce size + count limits before enqueueing attachments.
 *
 * `current` is the number of already-queued attachments so the newcomer
 * count doesn't exceed MAX_ATTACHMENTS.
 */
export const gateAttachmentFiles = (
	files: readonly File[],
	current: number,
): FileGateResult => {
	const accepted: File[] = [];
	const rejected: { file: File; reason: string }[] = [];
	let slotsLeft = Math.max(0, MAX_ATTACHMENTS - current);
	for (const file of files) {
		if (slotsLeft <= 0) {
			rejected.push({ file, reason: "max_attachments" });
			continue;
		}
		const limit = resolveSizeLimit(file.type);
		if (file.size > limit) {
			rejected.push({ file, reason: "file_too_large" });
			continue;
		}
		accepted.push(file);
		slotsLeft--;
	}
	return { accepted, rejected };
};
