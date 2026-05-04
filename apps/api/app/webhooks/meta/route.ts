import { secureWebhook } from "@repo/security";
import { NextResponse } from "next/server";
import {
	ingestMetaWebhook,
	verifyMetaWebhookChallenge,
} from "@/lib/meta-webhook";

export const GET = async (request: Request) =>
	verifyMetaWebhookChallenge(request);

export const POST = async (request: Request) => {
	// BORD-587: The sensitiveInfo Arcjet rule now reads the request body during
	// secureWebhook(). Since Next.js request bodies can only be consumed once,
	// we read the body up front, pass it to secureWebhook via `body`, and hand
	// it down to ingestMetaWebhook via `rawBody` to avoid a "Body already read"
	// error.
	const rawBody = await request.text();
	try {
		await secureWebhook(request, { body: rawBody });
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "Webhook access denied";
		return NextResponse.json({ error: message }, { status: 429 });
	}
	const workspaceId = new URL(request.url).searchParams.get("w") ?? undefined;
	return ingestMetaWebhook(request, "meta", workspaceId, { rawBody });
};
