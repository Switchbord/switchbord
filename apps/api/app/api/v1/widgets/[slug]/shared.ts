import {
	getWebsiteWidgetChannelBySlugForWorkspace,
	getWebsiteWidgetChannelPublicBySlug,
} from "@repo/database";
import type { ChannelSettingsSummary } from "@repo/domain";
import { secureApiWithWorkspaceLimit, securePublicApi } from "@repo/security";
import { NextResponse } from "next/server";

export const widgetJson = (body: unknown, init?: ResponseInit) => {
	const response = NextResponse.json(body, init);
	response.headers.set("x-switchbord-widget-api", "true");
	return response;
};

export const normalizeOrigin = (value: string | null): string | null => {
	if (!value) return null;
	try {
		const url = new URL(value);
		return url.origin;
	} catch {
		return null;
	}
};

export const resolveRequestOrigin = (request: Request): string | null => {
	const apiOrigin = new URL(request.url).origin;
	const rawOrigin = request.headers.get("origin");
	const transportOrigin = normalizeOrigin(rawOrigin);
	const assertedWidgetOrigin = normalizeOrigin(
		request.headers.get("x-switchbord-widget-origin"),
	);
	if (
		assertedWidgetOrigin &&
		(rawOrigin === null || transportOrigin === apiOrigin)
	) {
		return assertedWidgetOrigin;
	}
	return transportOrigin ?? normalizeOrigin(request.headers.get("referer"));
};

const isDirectChatRequest = (request: Request, slug: string) => {
	if (request.headers.get("x-switchbord-direct-chat") !== "1") return false;
	const apiUrl = new URL(request.url);
	const rawOrigin = request.headers.get("origin");
	const transportOrigin = normalizeOrigin(rawOrigin);
	if (rawOrigin !== null && transportOrigin !== apiUrl.origin) return false;
	try {
		const referer = new URL(request.headers.get("referer") ?? "");
		return (
			referer.origin === apiUrl.origin &&
			referer.pathname === `/chat/${encodeURIComponent(slug)}`
		);
	} catch {
		return false;
	}
};

export const isOriginAllowed = (
	allowedOrigins: readonly string[],
	requestOrigin: string | null,
	options: { readonly allowMissingOrigin?: boolean } = {},
) => {
	if (allowedOrigins.length === 0) return true;
	if (!requestOrigin) return options.allowMissingOrigin === true;
	return allowedOrigins.includes(requestOrigin);
};

export const loadPublicWidget = async (
	request: Request,
	slug: string,
	options: { readonly allowMissingOrigin?: boolean } = {},
): Promise<
	| {
			ok: true;
			widget: ChannelSettingsSummary;
			workspaceId: string;
			origin: string | null;
	  }
	| { ok: false; response: Response }
> => {
	try {
		await securePublicApi(request);
	} catch (error) {
		return {
			ok: false,
			response: widgetJson(
				{ error: error instanceof Error ? error.message : "API access denied" },
				{ status: 429 },
			),
		};
	}

	const requestedWorkspaceId = request.headers.get("x-switchbord-workspace-id");
	const widget = requestedWorkspaceId
		? await getWebsiteWidgetChannelBySlugForWorkspace(
				requestedWorkspaceId,
				slug,
			)
		: await getWebsiteWidgetChannelPublicBySlug(slug);
	// The workspace rate limit below is keyed on the workspace the widget
	// belongs to, resolved from the slug. The x-switchbord-workspace-id header
	// only narrows that lookup. It must never pick the bucket by itself:
	// otherwise anyone who knows a workspace id could drain that workspace's
	// widget limit with a slug that does not exist.
	const workspaceId = widget?.websiteWidget?.workspaceId;
	if (!widget || !workspaceId) {
		return {
			ok: false,
			response: widgetJson({ error: "widget_not_found" }, { status: 404 }),
		};
	}

	try {
		await secureApiWithWorkspaceLimit(request, workspaceId, {
			requestsPerMinute: 120,
		});
	} catch (error) {
		return {
			ok: false,
			response: widgetJson(
				{
					error:
						error instanceof Error
							? error.message
							: "Workspace rate limit exceeded",
				},
				{ status: 429 },
			),
		};
	}

	if (!widget?.websiteWidget?.isEnabled) {
		return {
			ok: false,
			response: widgetJson({ error: "widget_not_found" }, { status: 404 }),
		};
	}

	const origin = resolveRequestOrigin(request);
	const directChatRequest = isDirectChatRequest(request, slug);
	if (
		!directChatRequest &&
		!isOriginAllowed(widget.websiteWidget.allowedOrigins, origin, {
			allowMissingOrigin: options.allowMissingOrigin === true,
		})
	) {
		return {
			ok: false,
			response: widgetJson({ error: "origin_not_allowed" }, { status: 403 }),
		};
	}

	return { ok: true, widget, workspaceId, origin };
};
