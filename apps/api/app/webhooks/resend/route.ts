import { createAdminClient } from "@repo/database";
import { Webhook } from "svix";
import { env } from "@/env";

/**
 * POST /webhooks/resend
 *
 * Receives Resend email delivery status events (email.sent, email.delivered,
 * email.delivery_delayed, email.bounced, email.complained) and updates the
 * corresponding workspace_invites row with the latest delivery status.
 *
 * Resend uses Svix to sign payloads. Signature is verified using
 * RESEND_WEBHOOK_SECRET (whsec_... from the Resend dashboard).
 *
 * Reference: https://resend.com/docs/dashboard/webhooks/introduction
 */

// Map Resend event types to our InviteEmailStatus values.
const EVENT_TO_STATUS: Record<string, string> = {
	"email.sent": "sent",
	"email.delivered": "delivered",
	"email.delivery_delayed": "delivery_delayed",
	"email.bounced": "bounced",
	"email.complained": "complained",
};

interface ResendWebhookPayload {
	type: string;
	data: {
		email_id: string;
		from?: string;
		to?: string[];
		bounce?: {
			message?: string;
		};
	};
}

export const POST = async (request: Request) => {
	const secret = env.RESEND_WEBHOOK_SECRET;

	if (!secret) {
		// No secret configured — accept but skip verification (should not happen in prod)
		console.warn(
			"[resend-webhook] RESEND_WEBHOOK_SECRET not set; skipping signature verification",
		);
	}

	// Read raw body for Svix signature verification.
	const rawBody = await request.text();

	if (secret) {
		const svixId = request.headers.get("svix-id") ?? "";
		const svixTimestamp = request.headers.get("svix-timestamp") ?? "";
		const svixSignature = request.headers.get("svix-signature") ?? "";

		if (!svixId || !svixTimestamp || !svixSignature) {
			return new Response(JSON.stringify({ error: "missing_svix_headers" }), {
				status: 400,
				headers: { "Content-Type": "application/json" },
			});
		}

		try {
			const wh = new Webhook(secret);
			wh.verify(rawBody, {
				"svix-id": svixId,
				"svix-timestamp": svixTimestamp,
				"svix-signature": svixSignature,
			});
		} catch {
			return new Response(JSON.stringify({ error: "invalid_signature" }), {
				status: 401,
				headers: { "Content-Type": "application/json" },
			});
		}
	}

	let payload: ResendWebhookPayload;
	try {
		payload = JSON.parse(rawBody) as ResendWebhookPayload;
	} catch {
		return new Response(JSON.stringify({ error: "invalid_json" }), {
			status: 400,
			headers: { "Content-Type": "application/json" },
		});
	}

	const newStatus = EVENT_TO_STATUS[payload.type];
	if (!newStatus) {
		// Unknown event type — acknowledge so Resend doesn't retry.
		return new Response(JSON.stringify({ acknowledged: true }), {
			status: 200,
			headers: { "Content-Type": "application/json" },
		});
	}

	const emailId = payload.data?.email_id;
	if (!emailId) {
		return new Response(JSON.stringify({ error: "missing_email_id" }), {
			status: 400,
			headers: { "Content-Type": "application/json" },
		});
	}

	const admin = createAdminClient();

	// Lookup invite by Resend email ID.
	// biome-ignore lint/suspicious/noExplicitAny: column added by migration, types not yet regenerated
	const inviteResult = await (admin as any)
		.from("workspace_invites")
		.select("id, email_status")
		.eq("email_provider_id", emailId)
		.maybeSingle();

	if (inviteResult.error) {
		console.error(
			"[resend-webhook] DB lookup error:",
			inviteResult.error.message,
		);
		// Return 200 so Resend doesn't retry — this is a transient DB error.
		return new Response(JSON.stringify({ error: "db_error" }), {
			status: 200,
			headers: { "Content-Type": "application/json" },
		});
	}

	if (!inviteResult.data) {
		// Email ID not associated with any invite — could be a different email type in future.
		return new Response(
			JSON.stringify({ acknowledged: true, matched: false }),
			{
				status: 200,
				headers: { "Content-Type": "application/json" },
			},
		);
	}

	// Build the update payload.
	const errorMessage =
		payload.type === "email.bounced"
			? (payload.data.bounce?.message ?? "bounced")
			: null;

	const updatePayload: Record<string, unknown> = {
		email_status: newStatus,
	};
	if (errorMessage) {
		updatePayload.email_last_error = errorMessage;
	}

	// biome-ignore lint/suspicious/noExplicitAny: new columns added by migration, types not yet regenerated
	const updateResult = await (admin as any)
		.from("workspace_invites")
		.update(updatePayload)
		.eq("id", inviteResult.data.id);

	if (updateResult.error) {
		console.error("[resend-webhook] update error:", updateResult.error.message);
	} else {
		console.log(
			`[resend-webhook] ${payload.type} → invite ${inviteResult.data.id} status=${newStatus}`,
		);
	}

	return new Response(JSON.stringify({ acknowledged: true }), {
		status: 200,
		headers: { "Content-Type": "application/json" },
	});
};
