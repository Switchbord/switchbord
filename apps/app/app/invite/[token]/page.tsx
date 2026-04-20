import { getWorkspaceInviteByTokenRaw } from "@repo/database";
import { auth } from "@repo/auth/server";
import { redirect } from "next/navigation";
import { InviteAcceptancePage } from "./invite-acceptance-page";

export default async function InvitePage({
	params,
}: {
	params: Promise<{ token: string }>;
}) {
	const { token } = await params;

	// Try to load the invite by token
	const invite = await getWorkspaceInviteByTokenRaw(token);

	if (!invite) {
		return (
			<div className="flex min-h-screen items-center justify-center bg-background">
				<div className="max-w-md space-y-4 text-center">
					<h1 className="text-2xl font-bold tracking-tight">
						Invite not found
					</h1>
					<p className="text-muted-foreground">
						This invite link is invalid, has expired, or has already been
						used. Please request a new invite from your workspace admin.
					</p>
				</div>
			</div>
		);
	}

	// Check if user is authenticated
	const authState = await auth();
	const isAuthenticated = Boolean(authState.userId);
	const userEmail = authState.user?.email ?? null;

	// Check if the user's email matches the invite email
	const isEmailMatch = userEmail
		? userEmail.toLowerCase().trim() === invite.email.toLowerCase().trim()
		: false;

	return (
		<InviteAcceptancePage
			invite={{
				id: invite.id,
				email: invite.email,
				role: invite.role,
				workspaceName: invite.workspaceName,
				expiresAt: invite.expiresAt,
			}}
			isAuthenticated={isAuthenticated}
			isEmailMatch={isEmailMatch}
			token={token}
		/>
	);
}
