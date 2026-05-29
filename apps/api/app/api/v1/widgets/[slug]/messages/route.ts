import {
	appendWebsiteWidgetVisitorMessageForWorkspace,
	listWebsiteWidgetMessagesForWorkspace,
	readWebsiteWidgetSessionByTokenForWorkspace,
} from "@repo/database";
import { captureException } from "@repo/observability/error";
import { z } from "zod";
import { loadPublicWidget, widgetJson } from "../shared";

const messageSchema = z.object({
	sessionId: z.string().trim().uuid(),
	text: z.string().trim().min(1).max(4000),
	clientMessageId: z.string().trim().min(1).max(128).optional(),
});

const readSessionToken = (request: Request) => {
	const auth = request.headers.get("authorization");
	if (auth?.toLowerCase().startsWith("bearer ")) {
		return auth.slice("bearer ".length).trim();
	}
	return request.headers.get("x-switchbord-session-token")?.trim() || null;
};

const verifyIdentityRequiredSession = async (input: {
	readonly workspaceId: string;
	readonly channelId: string;
	readonly sessionId: string;
	readonly sessionToken: string;
}) => {
	const session = await readWebsiteWidgetSessionByTokenForWorkspace(input);
	return session?.identity_state === "verified";
};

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

	const sessionToken = readSessionToken(request);
	if (!sessionToken) {
		return widgetJson({ error: "session_required" }, { status: 400 });
	}
	if (
		loaded.widget.websiteWidget?.identityRequired === true &&
		!(await verifyIdentityRequiredSession({
			workspaceId: loaded.workspaceId,
			channelId: loaded.widget.id,
			sessionId: parsed.data.sessionId,
			sessionToken,
		}))
	) {
		return widgetJson({ error: "identity_required" }, { status: 403 });
	}

	try {
		const message = await appendWebsiteWidgetVisitorMessageForWorkspace({
			workspaceId: loaded.workspaceId,
			channelId: loaded.widget.id,
			sessionId: parsed.data.sessionId,
			sessionToken,
			text: parsed.data.text,
			clientMessageId: parsed.data.clientMessageId,
		});
		if (!message) {
			return widgetJson({ error: "session_not_found" }, { status: 404 });
		}
		return widgetJson({ data: message }, { status: 201 });
	} catch (error) {
		captureException(error);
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
	const sessionToken = readSessionToken(request);
	if (!sessionId || !sessionToken) {
		return widgetJson({ error: "session_required" }, { status: 400 });
	}
	if (
		loaded.widget.websiteWidget?.identityRequired === true &&
		!(await verifyIdentityRequiredSession({
			workspaceId: loaded.workspaceId,
			channelId: loaded.widget.id,
			sessionId,
			sessionToken,
		}))
	) {
		return widgetJson({ error: "identity_required" }, { status: 403 });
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
	} catch (error) {
		captureException(error);
		return widgetJson({ error: "messages_failed" }, { status: 500 });
	}
};
