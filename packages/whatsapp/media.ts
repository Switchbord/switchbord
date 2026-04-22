// ---------------------------------------------------------------------------
// Meta Graph API – Media download helper (BORD-342 Phase 1)
// ---------------------------------------------------------------------------
//
// Inbound WhatsApp media (image/video/audio/document/sticker) arrives as a
// `mediaId` reference on the webhook payload. Meta does not embed the binary;
// we must:
//
//   1. GET https://graph.facebook.com/${version}/${mediaId}
//      → returns { url, mime_type, sha256, file_size, id }
//   2. GET that short-lived URL with the same Bearer token
//      → returns the binary body
//
// The short-lived URL expires within seconds, so callers MUST download and
// re-host immediately (see packages/database/src/adapters/media.ts).
//
// We use the workspace's Meta access token from vault (not an env token) so
// that multi-tenant correctness is preserved.
// ---------------------------------------------------------------------------

import { resolveProviderApiVersion } from "./index";

export interface DownloadedMetaMedia {
	readonly buffer: Uint8Array;
	readonly mimeType: string;
	readonly sha256: string | null;
	readonly fileSize: number | null;
	readonly filename?: string;
}

export class MetaMediaDownloadError extends Error {
	readonly status?: number;
	readonly stage: "metadata" | "binary";

	constructor(message: string, stage: "metadata" | "binary", status?: number) {
		super(message);
		this.name = "MetaMediaDownloadError";
		this.stage = stage;
		this.status = status;
	}
}

const GRAPH_BASE = "https://graph.facebook.com";

/**
 * Download a Meta-hosted media asset to memory.
 *
 * Performs the two-step Meta media flow:
 *   (1) fetch `{ url, mime_type, sha256, file_size }` for `mediaId`
 *   (2) fetch the signed URL with the same bearer token
 *
 * Throws `MetaMediaDownloadError` on HTTP failure. 401 indicates a scope /
 * token issue, 404 indicates an expired media reference.
 */
export const downloadMetaMedia = async (
	mediaId: string,
	accessToken: string,
	options: {
		readonly apiVersion?: string;
		readonly fetchImpl?: typeof fetch;
	} = {},
): Promise<DownloadedMetaMedia> => {
	const fetchImpl = options.fetchImpl ?? fetch;
	const apiVersion = options.apiVersion ?? resolveProviderApiVersion();

	// Step 1: fetch metadata (url, mime_type, sha256, file_size).
	const metadataResponse = await fetchImpl(
		`${GRAPH_BASE}/${apiVersion}/${encodeURIComponent(mediaId)}`,
		{
			method: "GET",
			headers: {
				Authorization: `Bearer ${accessToken}`,
			},
		},
	);

	if (!metadataResponse.ok) {
		const text = await safeReadText(metadataResponse);
		throw new MetaMediaDownloadError(
			`meta media metadata failed (${metadataResponse.status}): ${text}`,
			"metadata",
			metadataResponse.status,
		);
	}

	const metadata = (await metadataResponse.json()) as {
		url?: string;
		mime_type?: string;
		sha256?: string;
		file_size?: number;
		id?: string;
	};

	if (!metadata.url) {
		throw new MetaMediaDownloadError(
			`meta media metadata missing 'url' for media ${mediaId}`,
			"metadata",
		);
	}

	// Step 2: fetch the binary from the short-lived signed URL. Meta requires
	// the same Bearer token on this request.
	const binaryResponse = await fetchImpl(metadata.url, {
		method: "GET",
		headers: {
			Authorization: `Bearer ${accessToken}`,
		},
	});

	if (!binaryResponse.ok) {
		const text = await safeReadText(binaryResponse);
		throw new MetaMediaDownloadError(
			`meta media binary fetch failed (${binaryResponse.status}): ${text}`,
			"binary",
			binaryResponse.status,
		);
	}

	const arrayBuffer = await binaryResponse.arrayBuffer();
	const buffer = new Uint8Array(arrayBuffer);

	return {
		buffer,
		mimeType: metadata.mime_type ?? "application/octet-stream",
		sha256: metadata.sha256 ?? null,
		fileSize:
			typeof metadata.file_size === "number" ? metadata.file_size : null,
	};
};

const safeReadText = async (response: Response): Promise<string> => {
	try {
		return await response.text();
	} catch {
		return "<unreadable response body>";
	}
};

/**
 * Best-effort file extension from a MIME type. Falls back to "bin".
 * Intentionally conservative — we only list types Meta actually sends.
 */
export const extensionForMimeType = (mimeType: string | undefined): string => {
	if (!mimeType) return "bin";
	const normalized = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
	switch (normalized) {
		case "image/jpeg":
		case "image/jpg":
			return "jpg";
		case "image/png":
			return "png";
		case "image/webp":
			return "webp";
		case "image/gif":
			return "gif";
		case "video/mp4":
			return "mp4";
		case "video/3gpp":
			return "3gp";
		case "audio/mpeg":
		case "audio/mp3":
			return "mp3";
		case "audio/ogg":
			return "ogg";
		case "audio/amr":
			return "amr";
		case "audio/aac":
			return "aac";
		case "audio/mp4":
			return "m4a";
		case "application/pdf":
			return "pdf";
		case "application/msword":
			return "doc";
		case "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
			return "docx";
		case "application/vnd.ms-excel":
			return "xls";
		case "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":
			return "xlsx";
		case "text/plain":
			return "txt";
		default: {
			const slash = normalized.indexOf("/");
			if (slash > 0 && slash < normalized.length - 1) {
				return normalized.slice(slash + 1).replace(/[^a-z0-9]/g, "") || "bin";
			}
			return "bin";
		}
	}
};
