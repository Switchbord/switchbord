import { appendOutboundMessage, getConversationById } from "@repo/database";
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
});

interface RouteContext {
	readonly params: Promise<{
		readonly conversationId: string;
	}>;
}

export const GET = async (_request: Request, context: RouteContext) => {
	const { conversationId } = await context.params;
	const conversation = await getConversationById(conversationId);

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

	const message = await appendOutboundMessage(conversationId, payload.data);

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
