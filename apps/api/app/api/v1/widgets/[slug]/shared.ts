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

export const isOriginAllowed = (
	allowedOrigins: readonly string[],
	requestOrigin: string | null,
) => {
	if (allowedOrigins.length === 0) return true;
	if (!requestOrigin) return false;
	return allowedOrigins.includes(requestOrigin);
};

export const loadPublicWidget = async (
	request: Request,
	slug: string,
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
	const workspaceId =
		requestedWorkspaceId ?? widget?.websiteWidget?.workspaceId;
	if (!workspaceId) {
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

	const origin = normalizeOrigin(request.headers.get("origin"));
	if (!isOriginAllowed(widget.websiteWidget.allowedOrigins, origin)) {
		return {
			ok: false,
			response: widgetJson({ error: "origin_not_allowed" }, { status: 403 }),
		};
	}

	return { ok: true, widget, workspaceId, origin };
};
