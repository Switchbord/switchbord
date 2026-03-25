import {
	getRuntimeStatus,
	listConversations,
	listTemplates,
} from "@repo/database";
import { Button } from "@repo/design-system/components/ui/button";
import { AppShell } from "@/components/app-shell";
import { InboxWorkspace } from "@/components/inbox-workspace";

const InboxPage = async () => {
	const [conversations, templates, runtimeStatus] = await Promise.all([
		listConversations(),
		listTemplates(),
		getRuntimeStatus(),
	]);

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
		>
			<InboxWorkspace
				initialConversations={conversations}
				runtimeStatus={runtimeStatus}
				templates={templates}
			/>
		</AppShell>
	);
};

export default InboxPage;
