import { auth } from "@repo/auth/server";
import {
	createAdminClient,
	resolveChannelAccessToken,
	uploadIncomingMedia,
} from "@repo/database";
import { resolveProviderApiVersion } from "@repo/whatsapp";
import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

// This route proxies a Meta Graph media download. Two upstream fetches (media
// metadata + binary) can stall indefinitely when Meta is slow or the media id
// expired. Un-bounded, they held serverless compute for up to ~2 minutes each
// (observed P75 TTFB 8s, tail 2m) and — under the inbox's lazy <img> fan-out —
// starved the shared function concurrency pool, which stalled the /inbox SSR
// itself on its loading skeleton. Cap the function wall-clock hard, and give
// each upstream fetch its own AbortSignal timeout so a hung Meta call fails
// fast (504) instead of pinning a worker.
export const runtime = "nodejs";
export const maxDuration = 15;

// Upstream (Meta Graph) fetch timeouts. Their SUM (6s + 8s = 14s) is kept
// strictly under maxDuration (15s) so the download phase's own AbortSignal
// always fires first and returns a clean, cacheable 504 — rather than Vercel
// hard-killing the function mid-flight with an opaque platform error.
const META_METADATA_TIMEOUT_MS = 6000;
const META_DOWNLOAD_TIMEOUT_MS = 8000;

const messageIdSchema = z.string().uuid();

interface RouteContext {
	readonly params: Promise<{
		readonly messageId: string;
	}>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	value !== null && typeof value === "object" && !Array.isArray(value);

const stringValue = (value: unknown): string | null =>
	typeof value === "string" && value.trim().length > 0 ? value.trim() : null;

const extractTemplateHeaderMediaId = (payload: Record<string, unknown>) => {
	const directId =
		stringValue(payload.imageMediaId) ??
		stringValue(payload.metaMediaId) ??
		stringValue(payload.templateHeaderMediaId);
	if (directId) return directId;
	const components = Array.isArray(payload.templateComponents)
		? payload.templateComponents
		: [];
	for (const component of components) {
		if (!isRecord(component)) continue;
		if (String(component.type ?? "").toLowerCase() !== "header") continue;
		const parameters = Array.isArray(component.parameters)
			? component.parameters
			: [];
		for (const parameter of parameters) {
			if (!isRecord(parameter)) continue;
			if (String(parameter.type ?? "").toLowerCase() !== "image") continue;
			const image = isRecord(parameter.image) ? parameter.image : null;
			const id = stringValue(image?.id);
			if (id) return id;
		}
	}
	return null;
};

// `messages.media_s3_key` is stored as the canonical `"<bucket>/<key>"` single
// string (see webhook.ts inbound media writer). Split it back apart so we can
// stream the cached object directly from the store on a cache hit.
const parseMediaS3Key = (
	value: string,
): { bucket: string; key: string } | null => {
	const slash = value.indexOf("/");
	if (slash <= 0 || slash >= value.length - 1) return null;
	return { bucket: value.slice(0, slash), key: value.slice(slash + 1) };
};

// The proxy self-URL is what the SSR adapter emits as a fallback when the
// media_* columns are not yet populated. If media_url points back at this
// route we must NOT treat it as a durable cache hit.
const isProxySelfUrl = (url: string, messageId: string): boolean =>
	url.includes(`/api/inbox/messages/${messageId}/template-header-image`);

const resolveInboxAccess = async () => {
	const authState = await auth();
	if (!authState.userId) {
		throw new Error("unauthenticated");
	}
	const access = await resolveOperatorWorkspaceAccessForRequest({
		userId: authState.userId,
		email: authState.user?.email,
		emailConfirmed: Boolean(authState.user?.email_confirmed_at),
	});
	if (access.status !== "active" || !access.workspace) {
		throw new Error("forbidden");
	}
	return { workspaceId: access.workspace.id };
};

export const GET = async (_request: Request, context: RouteContext) => {
	try {
		const { workspaceId } = await resolveInboxAccess();
		const { messageId } = await context.params;
		const parsedMessageId = messageIdSchema.safeParse(messageId);
		if (!parsedMessageId.success) {
			return NextResponse.json(
				{ error: "invalid_message_id" },
				{ status: 400 },
			);
		}

		const admin = createAdminClient();
		const result = await admin
			.from("messages")
			.select("id, workspace_id, channel_id, direction, send_mode, payload")
			.eq("id", parsedMessageId.data)
			.eq("workspace_id", workspaceId)
			.maybeSingle();
		if (result.error) {
			throw new Error(`load template-header message: ${result.error.message}`);
		}
		if (!result.data) {
			return NextResponse.json({ error: "message_not_found" }, { status: 404 });
		}
		if (
			result.data.direction !== "outbound" ||
			result.data.send_mode !== "template"
		) {
			return NextResponse.json(
				{ error: "not_template_message" },
				{ status: 400 },
			);
		}

		// ------------------------------------------------------------------
		// CACHE HIT: the header image has already been durably persisted to our
		// object store on a previous read. Serve it from our CDN/store and NEVER
		// touch Facebook Graph. After the first view the SSR adapter also emits
		// media_url directly, so the browser stops calling this route entirely.
		//
		// media_* columns are not yet in the generated Database types (same as
		// messages.ts adapter); read them via a widened view of the row.
		// ------------------------------------------------------------------
		const row = result.data as typeof result.data & {
			media_url?: string | null;
			media_s3_key?: string | null;
			media_mime_type?: string | null;
		};
		const cachedUrl = stringValue(row.media_url);
		const cachedS3Key = stringValue(row.media_s3_key);
		const cachedMime = stringValue(row.media_mime_type) ?? "image/jpeg";

		if (cachedS3Key) {
			const parsed = parseMediaS3Key(cachedS3Key);
			if (parsed) {
				const { downloadFile } = await import("@repo/storage");
				const buffer = await downloadFile(parsed.bucket, parsed.key);
				return new NextResponse(new Uint8Array(buffer), {
					status: 200,
					headers: {
						"Content-Type": cachedMime,
						"Cache-Control": "private, max-age=300",
						"X-Cache": "hit-store",
					},
				});
			}
		}
		if (cachedUrl && !isProxySelfUrl(cachedUrl, parsedMessageId.data)) {
			return NextResponse.redirect(cachedUrl, 307);
		}

		// ------------------------------------------------------------------
		// CACHE MISS: fall through to the Facebook Graph proxy, but persist the
		// result durably so subsequent reads (and every future conversation
		// switch) are cache hits served from our store.
		// ------------------------------------------------------------------
		const payload = isRecord(result.data.payload) ? result.data.payload : {};
		const mediaId = extractTemplateHeaderMediaId(payload);
		if (!mediaId) {
			return NextResponse.json(
				{ error: "template_header_media_not_found" },
				{ status: 404 },
			);
		}

		const token = await resolveChannelAccessToken(admin, {
			workspaceId,
			channelId: result.data.channel_id,
			allowMissing: true,
		});
		if (!token) {
			return NextResponse.json(
				{ error: "meta_token_missing" },
				{ status: 502 },
			);
		}
		const apiVersion = resolveProviderApiVersion();
		const metadataResponse = await fetch(
			`https://graph.facebook.com/${apiVersion}/${encodeURIComponent(mediaId)}`,
			{
				headers: { Authorization: `Bearer ${token}` },
				signal: AbortSignal.timeout(META_METADATA_TIMEOUT_MS),
			},
		);
		const metadata = (await metadataResponse
			.json()
			.catch(() => null)) as unknown;
		const mediaUrl = isRecord(metadata) ? stringValue(metadata.url) : null;
		const mimeType = isRecord(metadata)
			? stringValue(metadata.mime_type)
			: null;
		if (!metadataResponse.ok || !mediaUrl) {
			return NextResponse.json(
				{ error: "meta_media_metadata_failed" },
				{ status: 502 },
			);
		}
		const mediaResponse = await fetch(mediaUrl, {
			headers: { Authorization: `Bearer ${token}` },
			signal: AbortSignal.timeout(META_DOWNLOAD_TIMEOUT_MS),
		});
		if (!mediaResponse.ok || !mediaResponse.body) {
			return NextResponse.json(
				{ error: "meta_media_download_failed" },
				{ status: 502 },
			);
		}

		// Buffer the whole body — required to upload it to the store. Template
		// header images are small (<5MB), the same shape as inbound-media
		// caching; we do NOT reintroduce an unbounded passthrough stream.
		const contentType = mimeType ?? "image/jpeg";
		const arrayBuffer = await mediaResponse.arrayBuffer();
		const buffer = Buffer.from(arrayBuffer);

		// Persist durably to the object store, then write the store URL + key
		// back onto the message row so the next read is a cache hit and the SSR
		// adapter serves media_url directly. Cache-store failures must never
		// break the live image — fall back to streaming the buffered bytes.
		try {
			const upload = await uploadIncomingMedia({
				workspaceId,
				messageId: parsedMessageId.data,
				buffer,
				mimeType: contentType,
			});
			// media_* columns are not yet in the generated Database types (same
			// pattern as messages.ts adapter — cast the update payload).
			const mediaUpdate = {
				media_url: upload.publicUrl,
				media_s3_key: `${upload.bucket}/${upload.s3Key}`,
				media_mime_type: contentType,
				// biome-ignore lint/suspicious/noExplicitAny: media_* columns not in generated types
			} as any;
			const updateResult = await admin
				.from("messages")
				.update(mediaUpdate)
				.eq("id", parsedMessageId.data)
				.eq("workspace_id", workspaceId);
			if (updateResult.error) {
				console.warn(
					`[template-header-image] cache write-back failed for ${parsedMessageId.data}: ${updateResult.error.message}`,
				);
			}
		} catch (cacheError) {
			console.warn(
				`[template-header-image] durable cache failed for ${parsedMessageId.data}: ${
					cacheError instanceof Error ? cacheError.message : String(cacheError)
				}`,
			);
		}

		return new NextResponse(buffer, {
			status: 200,
			headers: {
				"Content-Type": contentType,
				"Cache-Control": "private, max-age=300",
				"X-Cache": "miss-store",
			},
		});
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		// AbortSignal.timeout() rejects with a DOMException named "TimeoutError"
		// (or an AbortError). Return 504 so the browser <img> fails fast and the
		// short-lived cache below prevents a retry storm against a slow Meta.
		if (
			error instanceof Error &&
			(error.name === "TimeoutError" || error.name === "AbortError")
		) {
			return NextResponse.json(
				{ error: "meta_media_upstream_timeout" },
				{
					status: 504,
					headers: { "Cache-Control": "private, max-age=30" },
				},
			);
		}
		console.error("[template-header-image] Error:", error);
		return NextResponse.json(
			{ error: "template_header_image_failed" },
			{ status: 500 },
		);
	}
};
