import {
	appendWebsiteWidgetVisitorMessageForWorkspace,
	listWebsiteWidgetMessagesForWorkspace,
} from "@repo/database";
import { z } from "zod";
import { loadPublicWidget, widgetJson } from "../shared";

const messageSchema = z.object({
	sessionId: z.string().trim().uuid(),
	sessionToken: z.string().trim().min(20).max(256),
	text: z.string().trim().min(1).max(4000),
	clientMessageId: z.string().trim().min(1).max(128).optional(),
});

export const POST = async (
	request: Request,
	{ params }: { params: Promise<{ slug: string }> },
) => {
	const { slug } = await params;
	const loaded = await loadPublicWidget(request, slug);
	if (!loaded.ok) return loaded.response;

	const body = await request.json().catch(() => ({}));
	const parsed = messageSchema.safeParse(body);
	if (!parsed.success) {
		return widgetJson({ error: "invalid_body" }, { status: 400 });
	}

	try {
		const message = await appendWebsiteWidgetVisitorMessageForWorkspace({
			workspaceId: loaded.workspaceId,
			channelId: loaded.widget.id,
			sessionId: parsed.data.sessionId,
			sessionToken: parsed.data.sessionToken,
			text: parsed.data.text,
			clientMessageId: parsed.data.clientMessageId,
		});
		if (!message) {
			return widgetJson({ error: "session_not_found" }, { status: 404 });
		}
		return widgetJson({ data: message }, { status: 201 });
	} catch {
		return widgetJson({ error: "message_failed" }, { status: 500 });
	}
};

export const GET = async (
	request: Request,
	{ params }: { params: Promise<{ slug: string }> },
) => {
	const { slug } = await params;
	const loaded = await loadPublicWidget(request, slug);
	if (!loaded.ok) return loaded.response;

	const searchParams = new URL(request.url).searchParams;
	const sessionId = searchParams.get("sessionId");
	const sessionToken = searchParams.get("sessionToken");
	if (!sessionId || !sessionToken) {
		return widgetJson({ error: "session_required" }, { status: 400 });
	}

	try {
		const messages = await listWebsiteWidgetMessagesForWorkspace({
			workspaceId: loaded.workspaceId,
			channelId: loaded.widget.id,
			sessionId,
			sessionToken,
			limit: Number(searchParams.get("limit") ?? 50),
			after: searchParams.get("after") ?? undefined,
		});
		if (!messages) {
			return widgetJson({ error: "session_not_found" }, { status: 404 });
		}
		return widgetJson({
			data: messages,
			pagination: {
				limit: Math.min(
					Math.max(Number(searchParams.get("limit") ?? 50), 1),
					100,
				),
			},
		});
	} catch {
		return widgetJson({ error: "messages_failed" }, { status: 500 });
	}
};
