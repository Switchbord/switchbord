import { NextResponse } from "next/server";
import {
	readWebhookSubscription,
	resolveWebhookSubscriptionContext,
	subscribeWebhook,
} from "@/lib/meta-webhook-subscription";
import { requireChannelConfigAccess } from "@/lib/settings-auth";
import { settingsAuthErrorResponse } from "@/lib/settings-auth-errors";

// Webhook delivery prerequisites on Meta's side for one channel.
// GET  = is the WABA subscribed to the token's app, and which callback URL
//        does Meta use for the number (zero writes).
// POST = subscribe the WABA to the token's app (POST /{waba}/subscribed_apps)
//        only when a fresh read says it is not subscribed, then re-read.
// The access token and App Secret never appear in a response or log.

type RouteContext = {
	readonly params: Promise<{ readonly channelId: string }>;
};

const noStore = { "Cache-Control": "private, no-store" };

export const GET = async (_request: Request, context: RouteContext) => {
	try {
		const { workspaceId } = await requireChannelConfigAccess();
		const { channelId } = await context.params;
		const resolved = await resolveWebhookSubscriptionContext(
			workspaceId,
			channelId,
		);
		if (!resolved.ok) {
			return NextResponse.json(
				{ error: resolved.error },
				{ status: resolved.status, headers: noStore },
			);
		}
		const state = await readWebhookSubscription(resolved.context);
		return NextResponse.json(state, { headers: noStore });
	} catch (error) {
		const authResponse = settingsAuthErrorResponse(error);
		if (authResponse) return authResponse;
		return NextResponse.json(
			{ error: "webhook_subscription_status_failed" },
			{ status: 500, headers: noStore },
		);
	}
};

export const POST = async (_request: Request, context: RouteContext) => {
	try {
		const { workspaceId } = await requireChannelConfigAccess();
		const { channelId } = await context.params;
		const resolved = await resolveWebhookSubscriptionContext(
			workspaceId,
			channelId,
		);
		if (!resolved.ok) {
			return NextResponse.json(
				{ error: resolved.error },
				{ status: resolved.status, headers: noStore },
			);
		}
		// Read first and write only when Meta says the token's app is not
		// subscribed: a POST without override_callback_uri must never replace an
		// existing subscription (e.g. an Embedded Signup callback override).
		const before = await readWebhookSubscription(resolved.context);
		if (before.subscribed === true) {
			return NextResponse.json(before, { headers: noStore });
		}
		if (before.subscribed === null) {
			return NextResponse.json(
				{ error: "subscription_state_unknown", state: before },
				{ status: 409, headers: noStore },
			);
		}
		const result = await subscribeWebhook(resolved.context);
		if (!result.ok || result.data.success !== true) {
			return NextResponse.json(
				{
					error: "meta_subscribe_failed",
					meta: result.ok ? undefined : result.error,
				},
				{ status: 502, headers: noStore },
			);
		}
		console.log(
			JSON.stringify({
				event: "whatsapp.waba_subscribed",
				workspaceId,
				channelId,
				wabaId: resolved.context.wabaId,
			}),
		);
		const state = await readWebhookSubscription(resolved.context);
		return NextResponse.json(state, { headers: noStore });
	} catch (error) {
		const authResponse = settingsAuthErrorResponse(error);
		if (authResponse) return authResponse;
		return NextResponse.json(
			{ error: "webhook_subscription_failed" },
			{ status: 500, headers: noStore },
		);
	}
};
