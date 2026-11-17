import {
	handleMetaWebhookPost,
	verifyMetaWebhookChallenge,
} from "@/lib/meta-webhook";

export const GET = async (request: Request) =>
	verifyMetaWebhookChallenge(request);

// BORD-587 / BORD-1093: the body is read once inside handleMetaWebhookPost and
// shared by Arcjet (sensitiveInfo) and HMAC verification. Signed deliveries
// may skip Arcjet behind META_WEBHOOK_ARCJET_EXEMPT_SIGNED; HMAC is always
// verified.
export const POST = async (request: Request) =>
	handleMetaWebhookPost(request, "meta");
