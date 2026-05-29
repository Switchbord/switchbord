import { createWebsiteWidgetSessionForWorkspace } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { z } from "zod";
import { loadPublicWidget, widgetJson } from "../shared";

const sessionSchema = z.object({
	visitorId: z.string().trim().min(1).max(128).optional(),
	anonymousId: z.string().trim().min(1).max(160).optional(),
	name: z.string().trim().min(1).max(160).optional(),
	email: z.string().trim().email().max(320).optional(),
	pageUrl: z.string().url().max(2048).optional(),
	referrer: z.string().url().max(2048).optional(),
	metadata: z.record(z.string(), z.unknown()).optional(),
});

export const POST = async (
	request: Request,
	{ params }: { params: Promise<{ slug: string }> },
) => {
	const { slug } = await params;
	const loaded = await loadPublicWidget(request, slug);
	if (!loaded.ok) return loaded.response;

	const body = await request.json().catch(() => ({}));
	const parsed = sessionSchema.safeParse(body);
	if (!parsed.success) {
		return widgetJson({ error: "invalid_body" }, { status: 400 });
	}

	try {
		const session = await createWebsiteWidgetSessionForWorkspace({
			workspaceId: loaded.workspaceId,
			channelId: loaded.widget.id,
			externalVisitorId: parsed.data.visitorId,
			anonymousId: parsed.data.anonymousId,
			displayName: parsed.data.name,
			email: parsed.data.email,
			pageUrl: parsed.data.pageUrl,
			referrer: parsed.data.referrer,
			origin: loaded.origin,
			userAgent: request.headers.get("user-agent"),
			metadata: parsed.data.metadata,
		});

		return widgetJson({
			data: {
				...session,
				slug: loaded.widget.websiteWidget?.slug,
			},
		});
	} catch (error) {
		captureException(error);
		return widgetJson({ error: "session_failed" }, { status: 500 });
	}
};
