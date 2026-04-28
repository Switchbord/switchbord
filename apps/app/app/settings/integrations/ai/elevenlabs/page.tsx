import { ElevenLabsPanel } from "@/components/elevenlabs-panel";
import { requireAiProviderConfigAccess } from "@/lib/settings-auth";

export default async function SettingsElevenlabsPage() {
	await requireAiProviderConfigAccess();

	return <ElevenLabsPanel />;
}
