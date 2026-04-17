import { auth } from "@repo/auth/server";
import {
	getRuntimeStatus,
	getSettingsOverview,
	listConversations,
	listTemplates,
	resolveOperatorWorkspaceAccess,
} from "@repo/database";
import { Button } from "@repo/design-system/components/ui/button";
import type { Metadata, Route } from "next";
import { redirect } from "next/navigation";
import { AppShell } from "@/components/app-shell";
import { InboxWorkspace } from "@/components/inbox-workspace";

export const metadata: Metadata = { title: "Inbox" };

const InboxPage = async () => {
	const authState = await auth();

	if (!authState.userId) {
		redirect("/sign-in" as Route);
	}

	const access = await resolveOperatorWorkspaceAccess({
		userId: authState.userId,
		email: authState.user?.email,
		emailConfirmed: Boolean(authState.user?.email_confirmed_at),
	});

	if (access.status === "no_workspace") {
		redirect("/create-workspace" as Route);
	}

	if (access.status !== "active" || !access.workspace) {
		redirect("/pending-access?reason=pending" as Route);
	}

	const [conversations, templates, runtimeStatus, settingsOverview] =
		await Promise.all([
			listConversations(),
			listTemplates(),
			getRuntimeStatus(),
			// SECURITY (BORD-152): pass the resolved caller workspace id —
			// never call getSettingsOverview with no argument. The adapter
			// no longer has an env-based fallback.
			getSettingsOverview(access.workspace.id),
		]);

	if (!settingsOverview.onboarding.complete) {
		redirect("/setup" as Route);
	}

	return (
		<AppShell
			actions={
				<Button asChild size="sm">
					<a href="/runtime">Runtime</a>
				</Button>
			}
			description="Operator console for conversations, quick actions, template sends, notes, and customer context."
			runtimeStatus={runtimeStatus}
			title="Inbox"
			noPadding
		>
			<InboxWorkspace
				initialConversations={conversations}
				runtimeStatus={runtimeStatus}
				templates={templates}
				workspaceId={access.workspace.id}
			/>
		</AppShell>
	);
};

export default InboxPage;
