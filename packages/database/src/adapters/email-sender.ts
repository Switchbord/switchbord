// ─── Placeholder email sender (BORD-275) ───
// Will be replaced when BORD-293 (transactional email ADR) is resolved.

/**
 * Sends an invite email to the given address.
 * Currently logs to console as a placeholder.
 */
export const sendInviteEmail = async (
	to: string,
	workspaceName: string,
	inviteUrl: string,
): Promise<void> => {
	// eslint-disable-next-line no-console
	console.log(
		`[email-sender] INVITE EMAIL → ${to}\n` +
			`  Workspace: ${workspaceName}\n` +
			`  Invite URL: ${inviteUrl}`,
	);
};
