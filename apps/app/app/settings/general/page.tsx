import { SettingsGeneralSection } from "@/components/settings-general";
import { requireWorkspaceSettingsAccess } from "@/lib/settings-auth";

export default async function SettingsGeneralPage() {
	await requireWorkspaceSettingsAccess();

	return <SettingsGeneralSection />;
}
