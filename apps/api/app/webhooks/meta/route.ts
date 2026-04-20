import { secureWebhook } from "@repo/security";
import { NextResponse } from "next/server";
import {
	ingestMetaWebhook,
	verifyMetaWebhookChallenge,
} from "@/lib/meta-webhook";

export const GET = async (request: Request) =>
	verifyMetaWebhookChallenge(request);

export const POST = async (request: Request) => {
	try {
		await secureWebhook(request);
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "Webhook access denied";
		return NextResponse.json({ error: message }, { status: 429 });
	}
	const workspaceId = new URL(request.url).searchParams.get("w") ?? undefined;
	return ingestMetaWebhook(request, "meta", workspaceId);
};
