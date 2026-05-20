import { GbAgentSettingsPanel } from "@/components/gb-agent-settings-panel";
import { requireDeveloperConfigAccess } from "@/lib/settings-auth";

export default async function GbAgentSettingsPage() {
	await requireDeveloperConfigAccess();

	return <GbAgentSettingsPanel />;
}
