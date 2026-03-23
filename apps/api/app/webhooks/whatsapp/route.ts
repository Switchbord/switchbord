import {
	ingestMetaWebhook,
	verifyMetaWebhookChallenge,
} from "@/lib/meta-webhook";

export const GET = async (request: Request) =>
	verifyMetaWebhookChallenge(request);

export const POST = async (request: Request) =>
	ingestMetaWebhook(request, "whatsapp");
