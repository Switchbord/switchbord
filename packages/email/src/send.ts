import { getResendClient, getResendFrom } from "./client.js";
import { InviteEmail } from "./templates/invite-email.js";

export type SendResult = { id: string } | { error: string };

export interface SendInviteEmailInput {
	to: string;
	workspaceName: string;
	inviterName: string;
	inviteUrl: string;
}

/**
 * Send a workspace-invite email.
 *
 * Never throws — on any transport / SDK / missing-key error the function
 * resolves to `{ error: string }`. Callers should branch on the discriminant.
 *
 * See BORD-275 for the full team-invite flow that wires this helper into
 * the workspace member management endpoints.
 */
export async function sendInviteEmail(
	input: SendInviteEmailInput,
): Promise<SendResult> {
	const { to, workspaceName, inviterName, inviteUrl } = input;

	try {
		const client = getResendClient();
		const { data, error } = await client.emails.send({
			from: getResendFrom(),
			to,
			subject: `${inviterName} invited you to ${workspaceName} on Switchbord`,
			react: InviteEmail({ workspaceName, inviterName, inviteUrl }),
		});

		if (error) {
			return { error: error.message ?? "resend_send_failed" };
		}
		if (!data?.id) {
			return { error: "resend_no_id" };
		}
		return { id: data.id };
	} catch (err) {
		return {
			error: err instanceof Error ? err.message : "unknown_send_error",
		};
	}
}
