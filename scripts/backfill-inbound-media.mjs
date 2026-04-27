#!/usr/bin/env node

/**
 * BORD-342 backfill: Re-download Meta media for inbound messages
 * that have null media_type despite having media content in their raw payload.
 *
 * These are messages that arrived before the BORD-342 worker deploy (Apr 23 2026).
 *
 * Usage: node scripts/backfill-inbound-media.mjs [--dry-run]
 *
 * Requires:
 *   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (or reads from .env.local)
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------
const DRY_RUN = process.argv.includes("--dry-run");
const GRAPH_BASE = "https://graph.facebook.com/v25.0";

// Load env from .env.local if not already set
if (!process.env.SUPABASE_URL) {
	try {
		const env = readFileSync(new URL("../.env.local", import.meta.url), "utf8");
		for (const line of env.split("\n")) {
			const [key, ...rest] = line.split("=");
			if (key && rest.length > 0 && !process.env[key.trim()]) {
				process.env[key.trim()] = rest
					.join("=")
					.trim()
					.replace(/^["']|["']$/g, "");
			}
		}
	} catch {}
}

const SUPABASE_URL =
	process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
const SERVICE_ROLE_KEY =
	process.env.SUPABASE_SERVICE_ROLE_KEY ??
	process.env.NEXT_SUPABASE_SERVICE_ROLE_KEY;

if (!SUPABASE_URL || !SERVICE_ROLE_KEY) {
	console.error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
	process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const MIME_TO_EXT = {
	"image/jpeg": "jpg",
	"image/jpg": "jpg",
	"image/png": "png",
	"image/webp": "webp",
	"video/mp4": "mp4",
	"audio/ogg": "ogg",
	"audio/mpeg": "mp3",
	"application/pdf": "pdf",
};

function extForMime(mime) {
	if (!mime) return "bin";
	const normalized = mime.split(";")[0].trim().toLowerCase();
	return (
		MIME_TO_EXT[normalized] ??
		normalized.split("/")[1]?.replace(/[^a-z0-9]/g, "") ??
		"bin"
	);
}

function buildS3Key(workspaceId, messageId, mimeType, sha256) {
	const now = new Date();
	const yyyy = now.getUTCFullYear();
	const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
	const dd = String(now.getUTCDate()).padStart(2, "0");
	const ext = extForMime(mimeType);
	const disc = (
		sha256?.slice(0, 8) ?? Math.random().toString(16).slice(2, 10)
	).replace(/[^a-z0-9]/gi, "");
	return `${workspaceId}/${yyyy}-${mm}-${dd}/${messageId}-${disc}.${ext}`;
}

async function downloadMetaMedia(mediaId, accessToken) {
	// Step 1: get metadata
	const metaRes = await fetch(`${GRAPH_BASE}/${encodeURIComponent(mediaId)}`, {
		headers: { Authorization: `Bearer ${accessToken}` },
	});
	if (!metaRes.ok) {
		throw new Error(
			`metadata fetch failed ${metaRes.status}: ${await metaRes.text()}`,
		);
	}
	const meta = await metaRes.json();
	if (!meta.url) throw new Error(`no url in metadata for ${mediaId}`);

	// Step 2: download binary
	const binRes = await fetch(meta.url, {
		headers: { Authorization: `Bearer ${accessToken}` },
	});
	if (!binRes.ok) {
		throw new Error(
			`binary fetch failed ${binRes.status}: ${await binRes.text()}`,
		);
	}
	const buf = Buffer.from(await binRes.arrayBuffer());
	return {
		buffer: buf,
		mimeType: meta.mime_type,
		sha256: meta.sha256,
		fileSize: meta.file_size,
	};
}

// ---------------------------------------------------------------------------
// MinIO/S3 upload (direct REST via presigned PUT — uses storage env vars)
// ---------------------------------------------------------------------------
async function uploadToStorage(bucket, key, buffer, mimeType) {
	const storageBase =
		process.env.STORAGE_ENDPOINT ??
		process.env.STORAGE_S3_ENDPOINT ??
		"http://localhost:9000";
	const accessKey =
		process.env.STORAGE_ACCESS_KEY ?? process.env.STORAGE_S3_ACCESS_KEY;
	const secretKey =
		process.env.STORAGE_SECRET_KEY ?? process.env.STORAGE_S3_SECRET_KEY;

	if (!accessKey || !secretKey) {
		throw new Error("Missing STORAGE_ACCESS_KEY / STORAGE_SECRET_KEY");
	}

	// Use AWS SDK v3 dynamically
	const { S3Client, PutObjectCommand } = await import("@aws-sdk/client-s3");
	const client = new S3Client({
		endpoint: storageBase,
		region: "auto",
		credentials: { accessKeyId: accessKey, secretAccessKey: secretKey },
		forcePathStyle: true,
	});

	await client.send(
		new PutObjectCommand({
			Bucket: bucket,
			Key: key,
			Body: buffer,
			ContentType: mimeType,
		}),
	);

	// Return public URL
	return `${storageBase}/${bucket}/${key}`;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main() {
	console.log(`[backfill-inbound-media] DRY_RUN=${DRY_RUN}`);

	// 1. Find messages that need backfilling
	const { data: messages, error } = await supabase
		.from("messages")
		.select("id, workspace_id, provider_message_id, payload, direction")
		.eq("direction", "inbound")
		.is("media_type", null)
		.not("payload", "is", null);

	if (error) throw new Error(`fetch messages: ${error.message}`);

	console.log(`Found ${messages.length} inbound messages with null media_type`);

	const mediaTypes = new Set([
		"image",
		"video",
		"audio",
		"document",
		"sticker",
	]);
	const toProcess = messages.filter((m) => {
		const msgType = m.payload?.messageType ?? m.payload?.type;
		return msgType && mediaTypes.has(msgType);
	});

	console.log(`  Of those, ${toProcess.length} have media type in payload`);

	if (toProcess.length === 0) {
		console.log("Nothing to backfill.");
		return;
	}

	// 2. For each, get workspace access token from vault
	const tokenCache = {};
	let success = 0;
	let failed = 0;

	for (const msg of toProcess) {
		const {
			workspace_id: workspaceId,
			id: messageId,
			provider_message_id,
		} = msg;
		const payload = msg.payload ?? {};
		const msgType = payload.messageType ?? payload.type;
		const mediaObj = payload[msgType];

		if (!mediaObj || typeof mediaObj !== "object") {
			console.warn(`  [${messageId}] no media object at payload.${msgType}`);
			failed++;
			continue;
		}

		const metaMediaId = mediaObj.id;
		if (!metaMediaId) {
			console.warn(`  [${messageId}] media object has no id`);
			failed++;
			continue;
		}

		console.log(
			`  [${messageId}] type=${msgType} mediaId=${metaMediaId} workspaceId=${workspaceId}`,
		);

		if (DRY_RUN) {
			console.log("    [dry-run] would download and update");
			continue;
		}

		// Get access token
		if (!tokenCache[workspaceId]) {
			const { data: secret } = await supabase.rpc("sb_read_workspace_secret", {
				p_workspace_id: workspaceId,
				p_kind: "meta-access-token",
			});
			tokenCache[workspaceId] =
				secret ?? process.env.WHATSAPP_META_ACCESS_TOKEN;
		}

		const accessToken = tokenCache[workspaceId];
		if (!accessToken) {
			console.warn(`    no access token for workspace ${workspaceId}`);
			failed++;
			continue;
		}

		try {
			const downloaded = await downloadMetaMedia(metaMediaId, accessToken);
			const key = buildS3Key(
				workspaceId,
				provider_message_id,
				downloaded.mimeType,
				downloaded.sha256,
			);
			const bucket = "message-media";

			let publicUrl;
			try {
				publicUrl = await uploadToStorage(
					bucket,
					key,
					downloaded.buffer,
					downloaded.mimeType,
				);
			} catch (uploadErr) {
				if (/NoSuchBucket|does not exist/i.test(String(uploadErr))) {
					publicUrl = await uploadToStorage(
						"workspace-attachments",
						key,
						downloaded.buffer,
						downloaded.mimeType,
					);
				} else {
					throw uploadErr;
				}
			}

			const update = {
				media_type: msgType,
				media_url: publicUrl,
				media_s3_key: `${bucket}/${key}`,
				media_mime_type: downloaded.mimeType,
				media_sha256: downloaded.sha256 ?? mediaObj.sha256 ?? null,
				media_caption: mediaObj.caption ?? null,
				media_filename: mediaObj.filename ?? null,
				media_size_bytes:
					downloaded.fileSize ?? downloaded.buffer.length ?? null,
			};

			const { error: updateError } = await supabase
				.from("messages")
				.update(update)
				.eq("id", messageId)
				.eq("workspace_id", workspaceId);

			if (updateError) throw new Error(updateError.message);

			console.log(`    ✓ backfilled → ${publicUrl}`);
			success++;
		} catch (err) {
			console.warn(`    ✗ failed: ${err.message}`);
			failed++;
		}
	}

	console.log(`\nDone. success=${success} failed=${failed}`);
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
