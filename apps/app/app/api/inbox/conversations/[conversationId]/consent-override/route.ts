// Operator opt-out override.
//
// POST /api/inbox/conversations/[conversationId]/consent-override
//   body: { reason?: string }
//
// Lets an operator override a contact's opted_out state directly from the
// /inbox conversation actions menu. Records a first-class consent_event
// (source 'override') capturing WHO overrode and an optional reason, then the
// apply_consent_event() trigger flips contacts.consent_state back to
// 'opted_in' and the adapter re-syncs the legacy subscriber_status.
//
// Workspace-scoped: we load the conversation first and reject if the workspace
// doesn't match the operator's active workspace.

import { auth } from "@repo/auth/server";
import { createAdminClient, recordConsentOverride } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

const overrideSchema = z.object({
	reason: z.string().max(1000).optional(),
});

interface RouteContext {
	readonly params: Promise<{ readonly conversationId: string }>;
}

const operatorDisplayName = (
	user:
		| {
				email?: string;
				user_metadata?: Record<string, unknown>;
		  }
		| null
		| undefined,
): string | null => {
	const metadata = user?.user_metadata ?? {};
	const first =
		typeof metadata.first_name === "string" ? metadata.first_name.trim() : "";
	const last =
		typeof metadata.last_name === "string" ? metadata.last_name.trim() : "";
	const full = `${first} ${last}`.trim();
	if (full) return full.slice(0, 200);
	if (typeof user?.email === "string" && user.email.trim()) {
		return user.email.trim().slice(0, 200);
	}
	return null;
};

export const POST = async (request: Request, context: RouteContext) => {
	try {
		const authState = await auth();
		if (!authState.userId) {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		const access = await resolveOperatorWorkspaceAccessForRequest({
			userId: authState.userId,
			email: authState.user?.email,
			emailConfirmed: Boolean(authState.user?.email_confirmed_at),
		});
		if (access.status !== "active" || !access.workspace) {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		const workspaceId = access.workspace.id;
		const { conversationId } = await context.params;
		const normalizedId = conversationId.trim();
		if (!normalizedId || normalizedId.length > 128) {
			return NextResponse.json(
				{ error: "invalid_conversation_id" },
				{ status: 400 },
			);
		}

		const parsed = overrideSchema.safeParse(await request.json());
		if (!parsed.success) {
			return NextResponse.json(
				{ error: "invalid_payload", issues: parsed.error.flatten() },
				{ status: 400 },
			);
		}

		const admin = createAdminClient();

		// Resolve the contact from the conversation, enforcing workspace ownership.
		const conv = await admin
			.from("conversations")
			.select("id, workspace_id, contact_id, channel_id")
			.eq("id", normalizedId)
			.eq("workspace_id", workspaceId)
			.maybeSingle();
		if (conv.error) {
			console.error("[consent-override] load error", conv.error);
			captureException(conv.error);
			return NextResponse.json({ error: "load_failed" }, { status: 500 });
		}
		if (!conv.data?.contact_id) {
			return NextResponse.json({ error: "not_found" }, { status: 404 });
		}

		const result = await recordConsentOverride({
			workspaceId,
			contactId: conv.data.contact_id,
			channelId: conv.data.channel_id ?? null,
			overriddenBy: authState.userId,
			overriddenByName: operatorDisplayName(authState.user),
			reason: parsed.data.reason ?? null,
		});

		if (result.status === "contact_not_found") {
			return NextResponse.json({ error: "not_found" }, { status: 404 });
		}
		if (result.status === "blocked") {
			// A hard-blocked contact (abuse / hard opt-out) is not clearable via the
			// inbox override. Surface a distinct, user-readable conflict.
			return NextResponse.json(
				{
					error: "contact_blocked",
					hint: "This contact is hard-blocked and cannot be re-enabled from the inbox override.",
					previousConsentState: result.previousConsentState,
				},
				{ status: 409 },
			);
		}

		return NextResponse.json({
			ok: true,
			consentState: "opted_in" as const,
			previousConsentState: result.previousConsentState,
			eventId: result.event?.id ?? null,
		});
	} catch (error) {
		console.error("[consent-override] unhandled", error);
		captureException(error);
		return NextResponse.json({ error: "unhandled" }, { status: 500 });
	}
};
