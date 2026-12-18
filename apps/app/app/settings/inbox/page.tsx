import { AssignmentRulesSettings } from "@/components/assignment-rules-settings";
import { InboxFlagsSettings } from "@/components/inbox-flags-settings";
import { ReplyTriageSettings } from "@/components/reply-triage-settings";
import { requireWorkspaceSettingsAccess } from "@/lib/settings-auth";

export default async function SettingsInboxPage() {
	await requireWorkspaceSettingsAccess();

	return (
		<div className="space-y-6">
			<AssignmentRulesSettings />
			<InboxFlagsSettings />
			<ReplyTriageSettings />
		</div>
	);
}
