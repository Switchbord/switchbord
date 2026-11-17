import {
	handleMetaWebhookPost,
	verifyMetaWebhookChallenge,
} from "@/lib/meta-webhook";

// ---------------------------------------------------------------------------
// BORD-297: /webhooks/whatsapp now delegates entirely to the shared pipeline.
//
// Previously (BORD-289) this route pre-processed `message_template_status_update`
// changes inline, diverging from /webhooks/meta.  The template lifecycle
// handling has moved into `processStoredWebhookEventInSupabase` (see
// packages/database/src/adapters/webhook-templates.ts) so both endpoints
// produce identical DB side effects regardless of ingress.
// ---------------------------------------------------------------------------

export const GET = async (request: Request) =>
	verifyMetaWebhookChallenge(request);

// BORD-587 / BORD-1093: the body is read once inside handleMetaWebhookPost and
// shared by Arcjet (sensitiveInfo) and HMAC verification. Signed deliveries
// may skip Arcjet behind META_WEBHOOK_ARCJET_EXEMPT_SIGNED; HMAC is always
// verified.
export const POST = async (request: Request) =>
	handleMetaWebhookPost(request, "whatsapp");
