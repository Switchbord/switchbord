export async function sendInviteEmail(
	to: string,
	workspaceName: string,
	inviteUrl: string,
): Promise<void> {
	console.log(
		`[EMAIL PLACEHOLDER] Sending invite to ${to} for workspace ${workspaceName}: ${inviteUrl}`,
	);
	// TODO: Replace with real email provider once BORD-293 is resolved
}
