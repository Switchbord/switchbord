import { auth } from "@repo/auth/server";
import { createAdminClient, resolveChannelAccessToken } from "@repo/database";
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
		return new NextResponse(mediaResponse.body, {
			status: 200,
			headers: {
				"Content-Type": mimeType ?? "image/jpeg",
				"Cache-Control": "private, max-age=300",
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
