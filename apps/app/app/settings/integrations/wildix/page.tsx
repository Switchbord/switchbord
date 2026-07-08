import { WildixSettingsPanel } from "@/components/wildix-settings-panel";
import { requireDeveloperConfigAccess } from "@/lib/settings-auth";

export default async function WildixIntegrationSettingsPage() {
	await requireDeveloperConfigAccess();

	return <WildixSettingsPanel />;
}
