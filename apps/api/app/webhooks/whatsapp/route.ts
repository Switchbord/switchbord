import { secureWebhook } from "@repo/security";
import { NextResponse } from "next/server";
import {
	ingestMetaWebhook,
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

export const POST = async (request: Request) => {
	// BORD-587: read body once and pass it through secureWebhook (for Arcjet's
	// sensitiveInfo rule) and ingestMetaWebhook (for signature verification)
	// to avoid "Body already read" errors.
	const rawBody = await request.text();
	try {
		await secureWebhook(request, { body: rawBody });
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "Webhook access denied";
		return NextResponse.json({ error: message }, { status: 429 });
	}
	const workspaceId = new URL(request.url).searchParams.get("w") ?? undefined;
	return ingestMetaWebhook(request, "whatsapp", workspaceId, { rawBody });
};
