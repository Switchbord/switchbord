import {
	appendOutboundMessage,
	createAdminClient,
	getConversationById,
	resolveCallerWorkspace,
} from "@repo/database";
import { z } from "zod";

const sendMessageSchema = z.object({
	body: z.string().min(1),
	sendMode: z
		.enum(["freeform", "template", "interactive", "media"])
		.default("freeform"),
	templateName: z.string().optional(),
	mediaUrl: z.string().url().optional(),
	mediaType: z.enum(["image", "video", "document", "audio"]).optional(),
	mediaCaption: z.string().trim().max(1024).optional(),
	mediaFilename: z.string().trim().max(256).optional(),
	// Interactive message fields
	interactiveType: z.enum(["button", "list"]).optional(),
	interactiveBody: z.string().trim().max(1024).optional(),
	interactiveButtons: z
		.array(
			z.object({ id: z.string().min(1), title: z.string().min(1).max(20) }),
		)
		.max(3)
		.optional(),
	interactiveListSections: z
		.array(
			z.object({
				title: z.string().max(24).optional(),
				rows: z
					.array(
						z.object({
							id: z.string().min(1),
							title: z.string().min(1).max(24),
							description: z.string().max(72).optional(),
						}),
					)
					.min(1)
					.max(10),
			}),
		)
		.min(1)
		.optional(),
	interactiveListButtonLabel: z.string().trim().max(20).optional(),
});

interface RouteContext {
	readonly params: Promise<{
		readonly conversationId: string;
	}>;
}

const resolveWorkspaceIdFromRequest = async (request: Request) => {
	const workspaceHeader = request.headers.get("x-workspace-id")?.trim();
	if (workspaceHeader) {
		return workspaceHeader;
	}

	const userId = request.headers.get("x-user-id")?.trim();
	if (!userId) {
		return null;
	}
	const workspace = await resolveCallerWorkspace(userId).catch(() => null);
	return workspace?.id ?? null;
};

/** Resolves the operator's display name from Supabase Auth user metadata. */
const resolveCallerName = async (
	userId: string,
): Promise<string | undefined> => {
	const admin = createAdminClient();
	const { data, error } = await admin.auth.admin.getUserById(userId);
	if (error || !data.user) return undefined;
	const meta = data.user.user_metadata as Record<string, unknown>;
	const name =
		(meta.full_name as string | undefined) ??
		(meta.name as string | undefined) ??
		(meta.display_name as string | undefined);
	if (name) return name;
	// Fall back to email local-part (e.g. "alice" from alice@example.com)
	const email = data.user.email;
	return email ? email.split("@")[0] : undefined;
};

export const GET = async (request: Request, context: RouteContext) => {
	const workspaceId = await resolveWorkspaceIdFromRequest(request);
	if (!workspaceId) {
		return Response.json({ error: "workspace_id_required" }, { status: 400 });
	}
	const { conversationId } = await context.params;
	const conversation = await getConversationById(conversationId, workspaceId);

	if (!conversation) {
		return Response.json(
			{
				error: "conversation_not_found",
			},
			{ status: 404 },
		);
	}

	return Response.json({
		messages: conversation.messages,
	});
};

export const POST = async (request: Request, context: RouteContext) => {
	const workspaceId = await resolveWorkspaceIdFromRequest(request);
	if (!workspaceId) {
		return Response.json({ error: "workspace_id_required" }, { status: 400 });
	}
	const { conversationId } = await context.params;
	const payload = sendMessageSchema.safeParse(await request.json());

	if (!payload.success) {
		return Response.json(
			{
				error: "invalid_outbound_message",
				issues: payload.error.flatten(),
			},
			{ status: 400 },
		);
	}

	// Resolve operator name for author attribution.
	const userId = request.headers.get("x-user-id")?.trim();
	const authorLabel = userId
		? await resolveCallerName(userId).catch(() => undefined)
		: undefined;

	const message = await appendOutboundMessage(
		conversationId,
		{ ...payload.data, authorLabel, createdBy: userId ?? undefined },
		workspaceId,
	);

	if (!message) {
		return Response.json(
			{
				error: "conversation_not_found",
			},
			{ status: 404 },
		);
	}

	return Response.json(
		{
			accepted: true,
			message,
		},
		{ status: 201 },
	);
};
