import { AssignmentRulesSettings } from "@/components/assignment-rules-settings";
import { requireWorkspaceSettingsAccess } from "@/lib/settings-auth";

export default async function SettingsInboxPage() {
	await requireWorkspaceSettingsAccess();

	return <AssignmentRulesSettings />;
}
