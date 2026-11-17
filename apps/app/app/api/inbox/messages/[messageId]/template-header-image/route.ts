import { auth } from "@repo/auth/server";
import {
	createAdminClient,
	resolveChannelAccessToken,
	uploadIncomingMedia,
} from "@repo/database";
import {
	isPrivateMediaEnabled,
	isServableMediaBucket,
	parseStorageReference,
	type StorageObjectRef,
	workspaceIdForStorageKey,
} from "@repo/storage/media-url";
import { resolveProviderApiVersion } from "@repo/whatsapp";
import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

// This route proxies a Meta Graph media download, with durable object-store
// cache-on-read (BORD template-header media plane). Two upstream fetches
// (media metadata + binary) can stall indefinitely when Meta is slow or the
// media id expired. Un-bounded, they held serverless compute for up to ~2
// minutes each and — under the inbox's lazy <img> fan-out — starved the shared
// function concurrency pool. Cap the function wall-clock hard, and give each
// upstream fetch its own AbortSignal timeout so a hung Meta call fails fast.
export const runtime = "nodejs";
export const maxDuration = 15;

// Upstream (Meta Graph) fetch timeouts. Their SUM is kept under maxDuration so
// the download phase's AbortSignal always fires first.
const META_METADATA_TIMEOUT_MS = 6000;
const META_DOWNLOAD_TIMEOUT_MS = 8000;
const TEMPLATE_HANDLE_TIMEOUT_MS = 6000;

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

// BORD-1125: Meta media ids expire (~30 days). Once Graph answers 4xx for the
// id itself, re-asking Graph on every inbox load only burns calls and fills the
// console with 502s, so the route answers a browser-cacheable 404 instead.
const MEDIA_UNAVAILABLE_CACHE_CONTROL = "private, max-age=86400";

// Graph error codes that mean "throttled" or "token problem", not "this media
// id is gone": 4/17/32/613 rate limits, 80007/130429 WhatsApp throughput,
// 190 invalid or expired access token.
const GRAPH_RETRYABLE_ERROR_CODES: ReadonlySet<number> = new Set([
	4, 17, 32, 190, 613, 80007, 130429,
]);

const graphErrorCodes = (body: unknown) => {
	const error = isRecord(body) && isRecord(body.error) ? body.error : null;
	return {
		code: typeof error?.code === "number" ? error.code : null,
		subcode:
			typeof error?.error_subcode === "number" ? error.error_subcode : null,
		transient: error?.is_transient === true,
	};
};

/**
 * Allow-list: only answers that positively say "this media id does not exist"
 * count as gone and earn the day-long cached 404: HTTP 404/410, or HTTP 400
 * with Graph code 100 (invalid parameter / "object with ID does not exist",
 * subcode 33). Everything else (auth, throttling, permission, unknown codes,
 * non-JSON bodies, anything flagged `is_transient`) stays the uncached 502, so
 * a temporary failure is never remembered for 24 h.
 */
const isGraphMediaGone = (
	status: number,
	code: number | null,
	transient: boolean,
): boolean => {
	if (transient) return false;
	if (code !== null && GRAPH_RETRYABLE_ERROR_CODES.has(code)) return false;
	if (status === 404 || status === 410) return true;
	return status === 400 && code === 100;
};

const upstreamTimeoutResponse = () =>
	NextResponse.json(
		{ error: "meta_media_upstream_timeout" },
		{
			status: 504,
			headers: { "Cache-Control": "private, max-age=30" },
		},
	);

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

/**
 * Prefer durable payloads / workspace assets over ephemeral Graph media ids.
 * Order:
 *  1. explicit headerImageUrl on the outbound payload
 *  2. image.link on a header component (durable CDN / workspace asset URL)
 */
const extractDurableHeaderImageUrl = (
	payload: Record<string, unknown>,
): string | null => {
	const direct =
		stringValue(payload.headerImageUrl) ??
		stringValue(payload.header_image_url);
	if (direct) return direct;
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
			const link = stringValue(image?.link);
			if (link) return link;
		}
	}
	return null;
};

const extractTemplateHeaderHandleUrl = (components: unknown): string | null => {
	if (!Array.isArray(components)) return null;
	for (const component of components) {
		if (!isRecord(component)) continue;
		if (String(component.type ?? "").toLowerCase() !== "header") continue;
		const format = String(component.format ?? "").toUpperCase();
		if (format && format !== "IMAGE") continue;
		const example = isRecord(component.example) ? component.example : null;
		const handles = example?.header_handle;
		if (!Array.isArray(handles)) continue;
		for (const handle of handles) {
			const value = stringValue(handle);
			// Live sample headers from Meta are https CDN URLs. Opaque approval
			// handles (4:....) are not directly fetchable — skip those.
			if (value?.startsWith("https://")) return value;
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

// BORD-1109 (STORAGE_PRIVATE_MEDIA=true): stored objects are served by a
// short-lived presigned redirect instead of buffering the bytes here (PLT-15)
// or 307ing to a public URL the private bucket no longer serves.
const redirectToPresignedObject = async (
	ref: StorageObjectRef,
): Promise<NextResponse> => {
	const {
		buildMediaCachePolicy,
		createPresignedGetUrl,
		keys,
		resolveMediaUrlTtlSeconds,
	} = await import("@repo/storage");
	const policy = buildMediaCachePolicy(resolveMediaUrlTtlSeconds(keys()));
	const location = await createPresignedGetUrl(ref.bucket, ref.key, {
		expiresInSeconds: policy.ttlSeconds,
		responseCacheControl: policy.objectCacheControl,
		signingWindowSeconds: policy.signingWindowSeconds,
	});
	return new NextResponse(null, {
		status: 302,
		headers: {
			Location: location,
			"Cache-Control": policy.redirectCacheControl,
			"X-Cache": "hit-store-redirect",
		},
	});
};

/** Storage object behind a stored URL, only if it belongs to the workspace. */
const workspaceStorageRef = (
	url: string,
	workspaceId: string,
): StorageObjectRef | null => {
	const ref = parseStorageReference(url);
	if (!ref) return null;
	return workspaceIdForStorageKey(ref.key) === workspaceId.toLowerCase()
		? ref
		: null;
};

const respondWithBytes = (
	buffer: Buffer,
	contentType: string,
	cacheHeader: string,
) =>
	new NextResponse(new Uint8Array(buffer), {
		status: 200,
		headers: {
			"Content-Type": contentType,
			"Cache-Control": "private, max-age=300",
			"X-Cache": cacheHeader,
		},
	});

const cacheBytesDurably = async (input: {
	admin: ReturnType<typeof createAdminClient>;
	workspaceId: string;
	messageId: string;
	buffer: Buffer;
	contentType: string;
}): Promise<void> => {
	try {
		const upload = await uploadIncomingMedia({
			workspaceId: input.workspaceId,
			messageId: input.messageId,
			buffer: input.buffer,
			mimeType: input.contentType,
		});
		// media_* columns are not yet in the generated Database types.
		const mediaUpdate = {
			media_type: "image",
			media_url: upload.publicUrl,
			media_s3_key: `${upload.bucket}/${upload.s3Key}`,
			media_mime_type: input.contentType,
			// biome-ignore lint/suspicious/noExplicitAny: media_* columns not in generated types
		} as any;
		const updateResult = await input.admin
			.from("messages")
			.update(mediaUpdate)
			.eq("id", input.messageId)
			.eq("workspace_id", input.workspaceId);
		if (updateResult.error) {
			console.warn(
				`[template-header-image] cache write-back failed for ${input.messageId}: ${updateResult.error.message}`,
			);
		}
	} catch (cacheError) {
		console.warn(
			`[template-header-image] durable cache failed for ${input.messageId}: ${
				cacheError instanceof Error ? cacheError.message : String(cacheError)
			}`,
		);
	}
};

const fetchBytes = async (
	url: string,
	options: {
		headers?: HeadersInit;
		timeoutMs: number;
	},
): Promise<{ buffer: Buffer; contentType: string } | null> => {
	const response = await fetch(url, {
		headers: options.headers,
		signal: AbortSignal.timeout(options.timeoutMs),
		redirect: "follow",
	});
	if (!response.ok) return null;
	const arrayBuffer = await response.arrayBuffer();
	const contentType =
		response.headers.get("content-type")?.split(";")[0]?.trim() || "image/jpeg";
	return { buffer: Buffer.from(arrayBuffer), contentType };
};

const loadTemplateHeaderHandleSample = async (
	admin: ReturnType<typeof createAdminClient>,
	workspaceId: string,
	payload: Record<string, unknown>,
	templateName: string | null,
): Promise<string | null> => {
	// Prefer version pinned on the outbound payload (campaign staging write).
	const versionId =
		stringValue(payload.templateVersionId) ??
		stringValue(payload.template_version_id);
	if (versionId) {
		// biome-ignore lint/suspicious/noExplicitAny: template_versions components shape
		const versionResult = await (admin as any)
			.from("template_versions")
			.select("components, status")
			.eq("id", versionId)
			.eq("workspace_id", workspaceId)
			.maybeSingle();
		const handle = extractTemplateHeaderHandleUrl(
			versionResult.data?.components,
		);
		if (handle) return handle;
	}

	if (!templateName) return null;
	const locale =
		stringValue(payload.templateLocale) ??
		stringValue(payload.template_locale) ??
		null;
	// biome-ignore lint/suspicious/noExplicitAny: templates table
	let templateQuery = (admin as any)
		.from("templates")
		.select("id, current_version_id")
		.eq("workspace_id", workspaceId)
		.eq("name", templateName)
		.limit(5);
	if (locale) {
		templateQuery = templateQuery.eq("locale", locale);
	}
	const templatesResult = await templateQuery;
	const rows = Array.isArray(templatesResult.data) ? templatesResult.data : [];
	const versionIds = rows
		.map((row: { current_version_id?: unknown }) =>
			stringValue(row?.current_version_id),
		)
		.filter((id: string | null): id is string => Boolean(id));
	for (const id of versionIds) {
		// biome-ignore lint/suspicious/noExplicitAny: template_versions components shape
		const versionResult = await (admin as any)
			.from("template_versions")
			.select("components, status")
			.eq("id", id)
			.eq("workspace_id", workspaceId)
			.maybeSingle();
		const handle = extractTemplateHeaderHandleUrl(
			versionResult.data?.components,
		);
		if (handle) return handle;
	}
	return null;
};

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
		// BORD-999: MUST select media_* columns. Omitting them made the durable
		// cache-on-read path unreachable (mapMessageRow knew about them, but this
		// route re-fetched Graph every time and failed once Meta expired the id).
		// media_* columns are not yet in generated Database types — cast select.
		// biome-ignore lint/suspicious/noExplicitAny: media_* + template_name pending types
		const result = await (admin as any)
			.from("messages")
			.select(
				"id, workspace_id, channel_id, direction, send_mode, payload, template_name, media_url, media_s3_key, media_mime_type, media_type",
			)
			.eq("id", parsedMessageId.data)
			.eq("workspace_id", workspaceId)
			.maybeSingle();
		if (result.error) {
			throw new Error(`load template-header message: ${result.error.message}`);
		}
		if (!result.data) {
			return NextResponse.json({ error: "message_not_found" }, { status: 404 });
		}
		const messageRow = result.data as {
			readonly id: string;
			readonly workspace_id: string;
			readonly channel_id: string;
			readonly direction: string;
			readonly send_mode: string;
			readonly payload: unknown;
			readonly template_name?: string | null;
			readonly media_url?: string | null;
			readonly media_s3_key?: string | null;
			readonly media_mime_type?: string | null;
			readonly media_type?: string | null;
		};
		if (
			messageRow.direction !== "outbound" ||
			messageRow.send_mode !== "template"
		) {
			return NextResponse.json(
				{ error: "not_template_message" },
				{ status: 400 },
			);
		}

		// ------------------------------------------------------------------
		// CACHE HIT: header image already stored durably into the object store
		// (Railway MinIO / S3 / etc via @repo/storage). Serve local bytes or
		// redirect to the store public URL — never touch Graph.
		// ------------------------------------------------------------------
		const cachedUrl = stringValue(messageRow.media_url);
		const cachedS3Key = stringValue(messageRow.media_s3_key);
		const cachedMime = stringValue(messageRow.media_mime_type) ?? "image/jpeg";
		const privateMedia = isPrivateMediaEnabled();

		if (cachedS3Key) {
			const parsed = parseMediaS3Key(cachedS3Key);
			// Presign only objects this workspace owns in a media bucket (same
			// checks as the other branches); anything else keeps the old path.
			const ownRef =
				parsed &&
				isServableMediaBucket(parsed.bucket) &&
				workspaceIdForStorageKey(parsed.key) === workspaceId.toLowerCase()
					? parsed
					: null;
			if (ownRef && privateMedia) {
				try {
					return await redirectToPresignedObject(ownRef);
				} catch (storeError) {
					console.warn(
						`[template-header-image] presign failed for ${parsedMessageId.data}: ${
							storeError instanceof Error
								? storeError.message
								: String(storeError)
						}`,
					);
					// Fall through to durable URL / Meta / sample.
				}
			} else if (parsed) {
				try {
					const { downloadFile } = await import("@repo/storage");
					const buffer = await downloadFile(parsed.bucket, parsed.key);
					return respondWithBytes(buffer, cachedMime, "hit-store");
				} catch (storeError) {
					console.warn(
						`[template-header-image] store read failed for ${parsedMessageId.data}: ${
							storeError instanceof Error
								? storeError.message
								: String(storeError)
						}`,
					);
					// Fall through to durable URL / Meta / sample.
				}
			}
		}
		if (cachedUrl && !isProxySelfUrl(cachedUrl, parsedMessageId.data)) {
			const cachedRef = privateMedia
				? workspaceStorageRef(cachedUrl, workspaceId)
				: null;
			if (cachedRef) return redirectToPresignedObject(cachedRef);
			return NextResponse.redirect(cachedUrl, 307);
		}

		const payload = isRecord(messageRow.payload) ? messageRow.payload : {};

		// ------------------------------------------------------------------
		// DURABLE PAYLOAD URL: headerImageUrl / image.link already point at a
		// workspace asset. Stream + cache so subsequent reads hit the store.
		// ------------------------------------------------------------------
		const durableUrl = extractDurableHeaderImageUrl(payload);
		const durableRef =
			durableUrl && privateMedia
				? workspaceStorageRef(durableUrl, workspaceId)
				: null;
		if (durableRef) {
			// Private bucket: the asset is already durable in our store.
			return redirectToPresignedObject(durableRef);
		}
		if (durableUrl) {
			try {
				const fetched = await fetchBytes(durableUrl, {
					timeoutMs: TEMPLATE_HANDLE_TIMEOUT_MS,
				});
				if (fetched) {
					await cacheBytesDurably({
						admin,
						workspaceId,
						messageId: parsedMessageId.data,
						buffer: fetched.buffer,
						contentType: fetched.contentType.startsWith("image/")
							? fetched.contentType
							: "image/jpeg",
					});
					return respondWithBytes(
						fetched.buffer,
						fetched.contentType.startsWith("image/")
							? fetched.contentType
							: "image/jpeg",
						"miss-durable-url",
					);
				}
			} catch (durableErr) {
				console.warn(
					`[template-header-image] durable url fetch failed for ${parsedMessageId.data}: ${
						durableErr instanceof Error
							? durableErr.message
							: String(durableErr)
					}`,
				);
			}
		}

		// ------------------------------------------------------------------
		// META MEDIA ID (legacy): still attempt Graph when an id is present so
		// fresh ids keep filling the durable store. If Graph fails (expired id),
		// fall through to the template header_handle sample.
		// ------------------------------------------------------------------
		const mediaId = extractTemplateHeaderMediaId(payload);
		// How the Graph lookup failed, if it did: decides 404 / 504 / 502 below.
		let graphFailure: "gone" | "timeout" | null = null;
		if (mediaId) {
			const token = await resolveChannelAccessToken(admin, {
				workspaceId,
				channelId: messageRow.channel_id,
				allowMissing: true,
			});
			if (token) {
				try {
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
					const mediaUrl = isRecord(metadata)
						? stringValue(metadata.url)
						: null;
					const mimeType = isRecord(metadata)
						? stringValue(metadata.mime_type)
						: null;
					if (!metadataResponse.ok) {
						const { code, subcode, transient } = graphErrorCodes(metadata);
						const gone = isGraphMediaGone(
							metadataResponse.status,
							code,
							transient,
						);
						if (gone) graphFailure = "gone";
						console.warn(
							`[template-header-image] meta media metadata HTTP ${metadataResponse.status} (code ${code ?? "-"}, subcode ${subcode ?? "-"}) for ${parsedMessageId.data}: ${gone ? "media unavailable" : "upstream error"}`,
						);
					}
					if (metadataResponse.ok && mediaUrl) {
						const mediaResponse = await fetch(mediaUrl, {
							headers: { Authorization: `Bearer ${token}` },
							signal: AbortSignal.timeout(META_DOWNLOAD_TIMEOUT_MS),
						});
						if (mediaResponse.ok) {
							const contentType = mimeType ?? "image/jpeg";
							const arrayBuffer = await mediaResponse.arrayBuffer();
							const buffer = Buffer.from(arrayBuffer);
							await cacheBytesDurably({
								admin,
								workspaceId,
								messageId: parsedMessageId.data,
								buffer,
								contentType,
							});
							return respondWithBytes(buffer, contentType, "miss-store");
						}
					}
				} catch (metaError) {
					if (
						metaError instanceof Error &&
						(metaError.name === "TimeoutError" ||
							metaError.name === "AbortError")
					) {
						// Soft-fail into sample fallback rather than 504-ing the bubble
						// when a sample header_handle is available; without one the
						// tail answers 504.
						graphFailure = "timeout";
						console.warn(
							`[template-header-image] meta upstream timeout for ${parsedMessageId.data}; trying template sample`,
						);
					} else {
						console.warn(
							`[template-header-image] meta fetch failed for ${parsedMessageId.data}: ${
								metaError instanceof Error
									? metaError.message
									: String(metaError)
							}`,
						);
					}
				}
			}
		}

		// ------------------------------------------------------------------
		// TEMPLATE SAMPLE FALLBACK (BORD-999): when Graph media ids are dead
		// (common for staged campaign traffic), serve the approved template
		// IMAGE header_handle CDN sample and cache it durably so the bubble
		// never stays blank.
		// ------------------------------------------------------------------
		const sampleUrl = await loadTemplateHeaderHandleSample(
			admin,
			workspaceId,
			payload,
			stringValue(messageRow.template_name) ??
				stringValue(payload.templateName) ??
				null,
		);
		if (sampleUrl) {
			try {
				const fetched = await fetchBytes(sampleUrl, {
					timeoutMs: TEMPLATE_HANDLE_TIMEOUT_MS,
				});
				if (fetched) {
					const contentType = fetched.contentType.startsWith("image/")
						? fetched.contentType
						: "image/jpeg";
					await cacheBytesDurably({
						admin,
						workspaceId,
						messageId: parsedMessageId.data,
						buffer: fetched.buffer,
						contentType,
					});
					return respondWithBytes(
						fetched.buffer,
						contentType,
						"miss-template-sample",
					);
				}
			} catch (sampleErr) {
				console.warn(
					`[template-header-image] template sample fetch failed for ${parsedMessageId.data}: ${
						sampleErr instanceof Error ? sampleErr.message : String(sampleErr)
					}`,
				);
			}
		}

		if (!mediaId && !durableUrl && !sampleUrl) {
			return NextResponse.json(
				{ error: "template_header_media_not_found" },
				{ status: 404 },
			);
		}

		// No stored object, no durable URL and no template sample, and Graph
		// says the media id is gone: nothing will ever render this header.
		// Let the browser cache the miss instead of re-asking Graph per load.
		if (graphFailure === "gone" && !cachedS3Key && !durableUrl && !sampleUrl) {
			return NextResponse.json(
				{ error: "template_header_media_unavailable" },
				{
					status: 404,
					headers: { "Cache-Control": MEDIA_UNAVAILABLE_CACHE_CONTROL },
				},
			);
		}
		if (graphFailure === "timeout") return upstreamTimeoutResponse();

		return NextResponse.json(
			{ error: "meta_media_metadata_failed" },
			{ status: 502 },
		);
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		if (
			error instanceof Error &&
			(error.name === "TimeoutError" || error.name === "AbortError")
		) {
			return upstreamTimeoutResponse();
		}
		console.error("[template-header-image] Error:", error);
		return NextResponse.json(
			{ error: "template_header_image_failed" },
			{ status: 500 },
		);
	}
};
